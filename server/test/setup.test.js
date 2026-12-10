import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/index.js';

async function start(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-setup-'));
  const cfg = loadConfig({
    DATABASE_URL: '', JWT_SECRET: '', SQLITE_FILE: path.join(dir, 'db.sqlite'), UPLOAD_DIR: path.join(dir, 'up'),
    WEB_DIST: path.join(dir, 'none'), ADMIN_PASSWORD: '', QUIET: '1', SETUP_CODE: '', ...env,
  });
  cfg.setupCode = 'AAAA-BBBB-CCCC';
  const app = await createApp(cfg, { deferMaintenance: true });
  const server = await new Promise((resolve) => { const s = app.app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, token) => {
    const res = await fetch(base + url, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    return { status: res.status, data: await res.json() };
  };
  return { dir, cfg, call, stop: async () => { server.close(); await app.close(); } };
}

test('JWT_SECRET без значения генерируется и сохраняется между запусками', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-secret-'));
  const env = { JWT_SECRET: '', UPLOAD_DIR: path.join(dir, 'up') };
  const a = loadConfig(env);
  const b = loadConfig(env);
  assert.ok(a.jwtSecret.length >= 32);
  assert.notEqual(a.jwtSecret, 'dev-only-secret-change-me');
  assert.equal(a.jwtSecret, b.jwtSecret);
  assert.equal(a.jwtSecretCreated, true);
  assert.equal(b.jwtSecretCreated, false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(a.jwtSecretFile).mode & 0o777, 0o600);
  assert.equal(loadConfig({ ...env, JWT_SECRET: 'from-env' }).jwtSecret, 'from-env');
});

test('мастер первоначальной настройки создаёт администратора один раз и только по коду', async () => {
  const s = await start();
  try {
    assert.equal((await s.call('GET', '/api/setup')).data.needed, true);
    assert.equal((await s.call('POST', '/api/auth/login', { login: 'admin@local', password: 'x' })).status, 401);

    const form = { email: 'Chief@Org.kz', name: 'Главный администратор', password: 'very-strong-1', department: 'Управление цифровизации' };
    assert.equal((await s.call('POST', '/api/setup', { ...form, code: 'WRONG' })).status, 403);
    assert.equal((await s.call('POST', '/api/setup', { ...form, password: 'short', code: 'aaaa-bbbb-cccc' })).status, 400);

    const ok = await s.call('POST', '/api/setup', { ...form, code: 'aaaa-bbbb-cccc' });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.user.role, 'admin');
    assert.equal(ok.data.user.email, 'chief@org.kz');
    assert.equal(ok.data.user.department, 'Управление цифровизации');
    assert.equal((await s.call('GET', '/api/auth/me', null, ok.data.token)).data.user.email, 'chief@org.kz');

    assert.equal((await s.call('GET', '/api/setup')).data.needed, false);
    assert.equal((await s.call('POST', '/api/setup', { ...form, email: 'other@org.kz', code: 'AAAA-BBBB-CCCC' })).status, 409);
    const login = await s.call('POST', '/api/auth/login', { login: 'chief@org.kz', password: 'very-strong-1' });
    assert.equal(login.status, 200);
  } finally {
    await s.stop();
  }
});

test('с ADMIN_PASSWORD администратор создаётся сразу, мастер не нужен', async () => {
  const s = await start({ ADMIN_EMAIL: 'root@org.kz', ADMIN_PASSWORD: 'preset-pass-1' });
  try {
    assert.equal((await s.call('GET', '/api/setup')).data.needed, false);
    assert.equal((await s.call('POST', '/api/auth/login', { login: 'root@org.kz', password: 'preset-pass-1' })).status, 200);
  } finally {
    await s.stop();
  }
});
