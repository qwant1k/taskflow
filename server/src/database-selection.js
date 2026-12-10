import { createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createDb } from './db.js';
import { decrypt, encrypt } from './services/settings.js';
import { bad, HttpError } from './util.js';

const NAMES = { 'better-sqlite3': 'SQLite', pg: 'PostgreSQL', mssql: 'SQL Server' };
const LOCAL = 'better-sqlite3';

export function publicDatabase(cfg) {
  if (cfg.databaseClient === LOCAL) return { engine: LOCAL, label: NAMES[LOCAL], name: path.basename(cfg.sqliteFile) };
  const url = new URL(cfg.databaseUrl);
  return {
    engine: cfg.databaseClient, label: NAMES[cfg.databaseClient], name: decodeURIComponent(url.pathname.slice(1)),
    host: url.hostname, port: Number(url.port) || (cfg.databaseClient === 'pg' ? 5432 : 1433),
    user: decodeURIComponent(url.username),
  };
}

export function databaseSelection(base, input) {
  const engine = input?.engine;
  if (!Object.hasOwn(NAMES, engine)) throw bad('Выберите тип базы данных');
  let name = typeof input.name === 'string' ? input.name.trim() : '';
  if (engine === LOCAL) name = name.replace(/\.sqlite$/i, '');
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,62}$/u.test(name)) {
    throw bad('Имя базы должно содержать от 1 до 63 букв, цифр, дефисов или подчёркиваний');
  }
  if (engine === 'pg' && Buffer.byteLength(name, 'utf8') > 63) throw bad('Имя базы PostgreSQL слишком длинное');
  if (engine === LOCAL) {
    return { databaseClient: engine, databaseUrl: '', sqliteFile: path.resolve(base.sqliteManagedDir, `${name}.sqlite`) };
  }

  const host = typeof input.host === 'string' ? input.host.trim() : '';
  const port = Number(input.port);
  const user = typeof input.user === 'string' ? input.user.trim() : '';
  const password = input.password;
  if (!/^(?:[a-z0-9._-]+|\[[0-9a-f:]+\])$/i.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw bad('Проверьте адрес сервера и порт');
  }
  if (!user || user.length > 128 || typeof password !== 'string' || !password || password.length > 512) {
    throw bad('Укажите логин и пароль базы данных');
  }
  const url = new URL(`${engine === 'pg' ? 'postgresql' : 'mssql'}://${host}:${port}/`);
  url.username = encodeURIComponent(user);
  url.password = encodeURIComponent(password);
  url.pathname = `/${encodeURIComponent(name)}`;
  if (engine === 'pg' && input.requireTls !== false) url.searchParams.set('sslmode', 'verify-full');
  if (engine === 'mssql' && input.trustServerCertificate === true) url.searchParams.set('trustServerCertificate', 'true');
  return { databaseClient: engine, databaseUrl: url.href };
}

export function sameDatabase(a, b) {
  return a.databaseClient === b.databaseClient && (a.databaseClient === LOCAL
    ? path.resolve(a.sqliteFile) === path.resolve(b.sqliteFile) : a.databaseUrl === b.databaseUrl);
}

export async function provisionDatabase(cfg) {
  try {
    if (cfg.databaseClient === LOCAL) {
      await fs.mkdir(path.dirname(cfg.sqliteFile), { recursive: true });
      const file = await fs.open(cfg.sqliteFile, 'wx', 0o600);
      await file.close();
      return;
    }
    const url = new URL(cfg.databaseUrl);
    const name = decodeURIComponent(url.pathname.slice(1));
    url.pathname = cfg.databaseClient === 'pg' ? '/postgres' : '/master';
    const db = createDb({ ...cfg, databaseUrl: url.href });
    try {
      const statement = cfg.databaseClient === 'pg' ? 'CREATE DATABASE ?? TEMPLATE template0' : 'CREATE DATABASE ??';
      await db.raw(statement, [name]);
    }
    finally { await db.destroy(); }
  } catch (error) {
    if (['EEXIST', '42P04'].includes(error.code) || error.number === 1801) {
      throw new HttpError(409, 'База с таким именем уже существует. Выберите подключение к существующей базе или задайте другое имя.');
    }
    throw new HttpError(400, 'Создать базу не удалось. Проверьте подключение и права учётной записи на создание базы.');
  }
}

export async function getDatabaseState(base) {
  let content;
  try { content = await fs.readFile(base.databaseStateFile, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  try {
    const state = JSON.parse(decrypt(base, content.trim()));
    if (state && typeof state.activation === 'string') return state;
  } catch { /* Неверный файл состояния или изменился ключ */ }
  throw new Error(`Не удалось прочитать ${base.databaseStateFile}. Проверьте SETTINGS_KEY и JWT_SECRET.`);
}

export async function saveDatabaseState(base, state) {
  const file = base.databaseStateFile;
  const temporary = `${file}.${randomUUID()}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.writeFile(temporary, encrypt(base, JSON.stringify(state)), { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
}

export function selectedConfig(base, state) {
  if (!state) return base;
  const sessionSecret = createHmac('sha256', base.jwtSecret).update(`database:${state.activation}`).digest('hex');
  return { ...base, ...state.selection, sessionSecret };
}
