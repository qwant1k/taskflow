import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { createDatabaseRuntime } from '../src/database-runtime.js';
import { createApp } from '../src/index.js';

const settings = '/api/admin/database';
const initialAdmin = { email: 'startup@local', password: 'startup-password' };
const nextAdmin = { email: 'selected@local', password: 'selected-password' };

async function withRuntime(cfg, run) {
  const runtime = await createDatabaseRuntime(cfg, createApp);
  const httpServer = http.createServer(runtime.handle);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${httpServer.address().port}`;
  const api = async (url, token, body) => {
    const res = await fetch(address + url, {
      method: body ? 'POST' : 'GET',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: await res.json() };
  };
  const login = async (credentials) => {
    const result = await api('/api/auth/login', null, credentials);
    assert.equal(result.status, 200);
    return result.data.token;
  };
  try { await run(api, login); }
  finally {
    await new Promise((resolve) => httpServer.close(resolve));
    await runtime.close();
  }
}

async function temporaryConfig() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'taskflow-database-test-'));
  return { dir, cfg: loadConfig({
    DATABASE_URL: '', JWT_SECRET: 'runtime-test-session-key', QUIET: '1',
    SQLITE_FILE: path.join(dir, 'initial.sqlite'), UPLOAD_DIR: path.join(dir, 'uploads'), WEB_DIST: path.join(dir, 'none'),
    ADMIN_EMAIL: initialAdmin.email, ADMIN_PASSWORD: initialAdmin.password,
  }) };
}

test('администратор создаёт SQLite, переключается и возвращается к прежним задачам', async () => {
  const { dir, cfg } = await temporaryConfig();
  const selection = { mode: 'create', engine: 'better-sqlite3', name: 'Проекты',
    adminEmail: nextAdmin.email, adminPassword: nextAdmin.password };
  let oldToken;
  try {
    await withRuntime(cfg, async (api, login) => {
      assert.equal((await api(settings)).status, 401);
      oldToken = await login(initialAdmin);
      assert.equal((await api(settings, oldToken)).data.usingStartup, true);
      const employee = { email: 'employee@local', name: 'Сотрудник', password: 'staff-password', role: 'employee' };
      assert.equal((await api('/api/users', oldToken, employee)).status, 201);
      assert.equal((await api(settings, await login(employee), selection)).status, 403);
      assert.equal((await api('/api/tasks', oldToken, { title: 'Старая задача' })).status, 201);
      assert.equal((await api(settings, oldToken, { ...selection, mode: 'connect' })).status, 400);
      assert.equal((await api(settings, oldToken, { ...selection, name: '../danger' })).status, 400);
      assert.equal((await api('/api/tasks', oldToken)).data.length, 1);
      assert.deepEqual(await api(settings, oldToken, selection), { status: 200, data: { changed: true } });
      assert.equal((await api(settings, oldToken)).status, 401);
      const token = await login(nextAdmin);
      const state = await api(settings, token);
      assert.equal(state.data.current.name, 'Проекты.sqlite');
      assert.equal(state.data.usingStartup, false);
      assert.equal((await api('/api/tasks', token)).data.length, 0);
      assert.equal((await api(settings, token, selection)).status, 409);
      assert.equal((await api('/api/tasks', token, { title: 'Новая задача' })).status, 201);
    });
    assert.ok((await fs.readFile(cfg.databaseStateFile, 'utf8')).startsWith('enc:v1:'));
    await withRuntime(cfg, async (api, login) => {
      const token = await login(nextAdmin);
      assert.equal((await api('/api/tasks', token)).data[0].title, 'Новая задача');
      assert.equal((await api(settings, token, { mode: 'startup' })).data.changed, true);
      assert.equal((await api(settings, token)).status, 401);
      assert.equal((await api(settings, oldToken)).status, 401);
      const original = await login(initialAdmin);
      assert.equal((await api('/api/tasks', original)).data[0].title, 'Старая задача');
      assert.equal((await api(settings, original, { ...selection, mode: 'connect' })).data.changed, true);
      const restored = await login(nextAdmin);
      assert.equal((await api('/api/tasks', restored)).data[0].title, 'Новая задача');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

for (const [engine, variable] of [['pg', 'TEST_SWITCH_PG_URL'], ['mssql', 'TEST_SWITCH_MSSQL_URL']]) {
  test(`создание базы и подключение через администрирование (${engine})`, { skip: !process.env[variable] }, async () => {
    const url = new URL(process.env[variable]);
    const { dir, cfg } = await temporaryConfig();
    const selection = {
      mode: 'create', engine, name: `tf_switch_${randomUUID().replaceAll('-', '')}`, host: url.hostname,
      port: url.port || (engine === 'pg' ? 5432 : 1433), user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password), requireTls: url.searchParams.get('sslmode') !== 'disable',
      trustServerCertificate: url.searchParams.get('trustServerCertificate') === 'true',
      adminEmail: nextAdmin.email, adminPassword: nextAdmin.password,
    };
    try {
      await withRuntime(cfg, async (api, login) => {
        const token = await login(initialAdmin);
        assert.deepEqual(await api(settings, token, selection), { status: 200, data: { changed: true } });
        const selected = await login(nextAdmin);
        const active = await api(settings, selected);
        assert.equal(active.data.current.engine, engine);
        assert.equal(Object.hasOwn(active.data.current, 'password'), false);
        assert.equal((await api('/api/tasks', selected, { title: 'Задача после переключения' })).status, 201);
        assert.equal((await api(settings, selected, selection)).status, 409);
        assert.equal((await api(settings, selected, { mode: 'startup' })).data.changed, true);
        const original = await login(initialAdmin);
        assert.equal((await api(settings, original, { ...selection, mode: 'connect' })).data.changed, true);
        const restored = await login(nextAdmin);
        assert.equal((await api('/api/tasks', restored)).data[0].title, 'Задача после переключения');
      });
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
}
