import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createDb } from './db.js';
import {
  databaseSelection, getDatabaseState, provisionDatabase, publicDatabase, sameDatabase, saveDatabaseState, selectedConfig,
} from './database-selection.js';
import { bad, HttpError } from './util.js';

function bootstrapAdmin(input) {
  const email = typeof input.adminEmail === 'string' ? input.adminEmail.trim().toLowerCase() : '';
  const password = input.adminPassword;
  if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 200) throw bad('Укажите email администратора новой базы');
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    throw bad('Пароль администратора должен содержать не менее 8 символов и не более 72 байт');
  }
  return { adminEmail: email, adminPassword: password };
}

async function checkExisting(db) {
  if (!await db.schema.hasTable('schema_version') || !await db.schema.hasTable('users')) {
    throw bad('В выбранной базе нет схемы TaskFlow. Для новой базы используйте «Создать и подключиться».');
  }
  if (!await db('users').where({ role: 'admin', active: true }).first('id')) {
    throw bad('В выбранной базе нет активного администратора TaskFlow.');
  }
}

export async function createDatabaseRuntime(base, createApp) {
  let active;
  let switching = false;
  const retiring = new Set();

  function release(entry) {
    if (entry.retired && entry.requests === 0) {
      const closing = entry.instance.close().catch((error) => console.error('[database] Закрытие пула:', error.code || 'error'));
      retiring.add(closing);
      closing.finally(() => retiring.delete(closing));
      return closing;
    }
  }

  async function open(cfg, mode = null) {
    const entry = { cfg, requests: 0, retired: false };
    if (cfg.databaseClient === 'better-sqlite3' && mode === 'connect') await fs.access(cfg.sqliteFile);
    const db = createDb(cfg);
    try {
      if (mode === 'connect') await checkExisting(db);
      if (mode === 'create' && (await db.schema.hasTable('schema_version') || await db.schema.hasTable('users'))) {
        throw bad('Новая база унаследовала таблицы из шаблона сервера. Создание схемы TaskFlow отменено.');
      }
    } catch (error) {
      await db.destroy().catch(() => {});
      throw error;
    }
    entry.instance = await createApp(cfg, {
      db, deferMaintenance: true,
      databaseAdmin: {
        describe: () => ({ current: publicDatabase(cfg), startup: publicDatabase(base), usingStartup: sameDatabase(cfg, base) }),
        switchTo: (input) => change(entry, input),
      },
    });
    if (mode) {
      try { await db('settings').whereRaw('1 = 0').update({ value: '' }); }
      catch (error) {
        await entry.instance.close().catch(() => {});
        throw error;
      }
    }
    return entry;
  }

  async function change(source, input) {
    if (source !== active || switching) throw new HttpError(409, 'Подключение уже меняется. Обновите страницу.');
    const mode = input?.mode;
    if (!['create', 'connect', 'startup'].includes(mode)) throw bad('Выберите действие с базой данных');
    const selection = mode === 'startup' ? null : databaseSelection(base, input);
    const nextState = { selection, activation: randomUUID() };
    const nextCfg = selectedConfig(base, nextState);
    if (mode !== 'create' && sameDatabase(source.cfg, nextCfg)) return { changed: false };
    if (mode === 'create') Object.assign(nextCfg, bootstrapAdmin(input));
    switching = true;
    let candidate;
    let created = false;
    try {
      if (mode === 'create') {
        await provisionDatabase(nextCfg);
        created = true;
      }
      candidate = await open(nextCfg, mode === 'create' ? 'create' : 'connect');
      await saveDatabaseState(base, nextState);
      active = candidate;
      candidate.instance.start();
      source.instance.pause();
      source.retired = true;
      release(source);
      return { changed: true };
    } catch (error) {
      if (candidate) await candidate.instance.close().catch(() => {});
      if (error.code === 'ENOENT') throw bad('Файл выбранной базы SQLite не найден.');
      if (error instanceof HttpError) throw error;
      console.error('[database] Смена подключения:', error.code || error.number || 'error');
      throw new HttpError(400, created
        ? 'База создана, но настройка не завершилась. Текущее подключение сохранено. Проверьте права и журнал сервера.'
        : 'Не удалось подключиться к выбранной базе. Проверьте реквизиты, доступность сервера и сертификат.');
    } finally {
      switching = false;
    }
  }

  const saved = await getDatabaseState(base);
  active = await open(selectedConfig(base, saved), saved ? 'connect' : null);
  active.instance.start();
  return {
    handle(req, res) {
      const entry = active;
      entry.requests += 1;
      res.once('close', () => { entry.requests -= 1; release(entry); });
      entry.instance.app(req, res);
    },
    async close() {
      await active.instance.close();
      await Promise.allSettled(retiring);
    },
  };
}
