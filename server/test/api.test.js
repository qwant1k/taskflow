import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/index.js';
import { sweepStale } from '../src/services/time.js';
import { deadlineToday } from '../src/services/deadlines.js';
import { createDb } from '../src/db.js';
import { idList } from '../src/db-ids.js';

let server, base, close, ctx;
const tokens = {};
const year = new Date().getUTCFullYear();

async function api(method, url, body, token) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-'));
  const cfg = loadConfig({
    AD_PAGED: 'false',
    DATABASE_URL: process.env.TEST_DATABASE_URL || '',
    SQLITE_FILE: path.join(dir, 'db.sqlite'), UPLOAD_DIR: path.join(dir, 'up'), WEB_DIST: path.join(dir, 'none'),
    ADMIN_EMAIL: 'admin@test.kz', ADMIN_PASSWORD: 'adminpass1', QUIET: '1', MAX_TIMER_HOURS: '12',
  });
  if (process.env.TEST_DATABASE_URL) {
    const tmp = createDb(cfg);
    try {
      if (cfg.databaseClient === 'mssql') {
        const rows = await tmp('sys.tables').select('name').where('is_ms_shipped', false);
        assert.equal(rows.length, 0, 'Для тестов SQL Server требуется отдельная пустая база');
      } else {
        await tmp.raw('drop schema public cascade; create schema public;');
      }
    } finally {
      await tmp.destroy();
    }
  }
  const app = await createApp(cfg);
  ctx = app.ctx;
  close = app.close;
  await new Promise((r) => { server = app.app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;

  const login = async (email, password) => (await api('POST', '/api/auth/login', { email, password })).data.token;
  tokens.admin = await login('admin@test.kz', 'adminpass1');
  for (const [email, name, role, department] of [
    ['boss@test.kz', 'Руководитель', 'manager', 'Управление цифровизации'],
    ['dev@test.kz', 'Разработчик', 'employee', 'Управление цифровизации'],
    ['dev2@test.kz', 'Разработчик 2', 'employee', 'Управление цифровизации'],
    ['hr@test.kz', 'Заказчик', 'requester', 'Департамент HR'],
  ]) {
    const r = await api('POST', '/api/users', { email, name, role, department, password: 'password123' }, tokens.admin);
    assert.equal(r.status, 201, JSON.stringify(r.data));
  }
  tokens.boss = await login('boss@test.kz', 'password123');
  tokens.dev = await login('dev@test.kz', 'password123');
  tokens.dev2 = await login('dev2@test.kz', 'password123');
  tokens.hr = await login('hr@test.kz', 'password123');
});

after(async () => {
  server?.close();
  await close?.();
});

test('аутентификация и роли', async () => {
  assert.equal((await api('GET', '/api/tasks')).status, 401);
  assert.equal((await api('POST', '/api/auth/login', { email: 'x@y.kz', password: 'bad' })).status, 401);
  assert.equal((await api('GET', '/api/plan', null, tokens.hr)).status, 403, 'заказчик не видит план');
  assert.equal((await api('POST', '/api/users', { email: 'a@b.kz' }, tokens.dev)).status, 403);
  const users = await api('GET', '/api/users', null, tokens.hr);
  assert.deepEqual(Object.keys(users.data[0]).sort(), ['id', 'name'], 'заказчику — только id и имя');
});

test('заявка от смежного подразделения и видимость', async () => {
  const r = await api('POST', '/api/tasks', { title: 'Изменить данные на сайте', description: 'Обновить контакты', type: 'bug', assignee_id: 2 }, tokens.hr);
  assert.equal(r.status, 201);
  assert.equal(r.data.type, 'request');
  assert.equal(r.data.status, 'new');
  assert.equal(r.data.assignee_id, null, 'заказчик не может назначать исполнителя');
  assert.equal(r.data.requester_department, 'Департамент HR');
  const other = await api('POST', '/api/tasks', { title: 'Чужая задача' }, tokens.boss);
  assert.equal((await api('GET', `/api/tasks/${other.data.id}`, null, tokens.hr)).status, 403);
  const list = await api('GET', '/api/tasks', null, tokens.hr);
  assert.equal(list.data.length, 1);
  // после принятия в работу заказчик не может править
  await api('PATCH', `/api/tasks/${r.data.id}`, { status: 'todo' }, tokens.admin);
  assert.equal((await api('PATCH', `/api/tasks/${r.data.id}`, { title: 'x' }, tokens.hr)).status, 403);
});

test('доска руководителя ограничена личными задачами и подразделением, список сохраняет общий доступ', async () => {
  const { data: { user: manager } } = await api('GET', '/api/auth/me', null, tokens.boss);
  const create = async (title, token, fields = {}) => {
    const result = await api('POST', '/api/tasks', { title: `Область доски ${title}`, ...fields }, token);
    assert.equal(result.status, 201);
    return result.data.id;
  };
  const own = await create('своя', tokens.boss);
  const assigned = await create('назначенная', tokens.admin, { assignee_ids: [manager.id] });
  const team = await create('подразделения', tokens.dev);
  const other = await create('чужого подразделения', tokens.hr);
  const ids = async (query, token = tokens.boss) => {
    const result = await api('GET', `/api/tasks?q=${encodeURIComponent('Область доски')}${query}`, null, token);
    assert.equal(result.status, 200);
    return result.data.map((task) => task.id).sort((a, b) => a - b);
  };
  assert.deepEqual(await ids(''), [own, assigned, team, other]);
  assert.deepEqual(await ids('&board=1'), [own, assigned, team]);
  assert.deepEqual(await ids('&board=1&mine=1'), [own, assigned]);
  assert.deepEqual(await ids('&board=1&team=1'), [own, assigned, team]);
  assert.deepEqual(await ids('&board=1&colleagues=1'), [team]);
  assert.deepEqual(await ids('&board=1', tokens.admin), [assigned]);
});

test('поиск обрабатывает кириллицу и спецсимволы SQL LIKE буквально', async () => {
  const first = (await api('POST', '/api/tasks', { title: 'Сверка [Отчёт]_100%' }, tokens.dev)).data;
  await api('POST', '/api/tasks', { title: 'Сверка Отчет X100A' }, tokens.dev);
  const results = await api('GET', `/api/tasks?q=${encodeURIComponent('[ОТЧЕТ]_100%')}`, null, tokens.dev);
  assert.equal(results.status, 200);
  assert.deepEqual(results.data.map((task) => task.id), [first.id]);
});

test('SQL Server обрабатывает списки идентификаторов сверх лимита параметров',
  { skip: !/^mssql:\/\//i.test(process.env.TEST_DATABASE_URL || '') }, async () => {
    const ids = Array.from({ length: 5000 }, (_, i) => i + 1);
    const rows = await ctx.db('tasks').whereIn('id', idList(ctx.db, ids)).select('id').orderBy('id');
    assert.deepEqual(rows, await ctx.db('tasks').select('id').orderBy('id'));
  });

test('план на год: % выполнения считается относительно плана', async () => {
  const p = await api('POST', '/api/plan', { year, title: 'Портал', planned_hours: 40, kind: 'project' }, tokens.boss);
  assert.equal(p.status, 201);
  const mk = async (title, est) => (await api('POST', '/api/tasks', { title, plan_item_id: p.data.id, estimate_hours: est }, tokens.boss)).data;
  const a = await mk('Задача A', 10);
  await mk('Задача B', 10);
  await api('PATCH', `/api/tasks/${a.id}`, { status: 'done', assignee_id: 3 }, tokens.admin);
  let plan = await api('GET', `/api/plan?year=${year}`, null, tokens.dev);
  let item = plan.data.items.find((i) => i.id === p.data.id);
  assert.equal(item.progress, 25, '10 из 40 плановых часов');
  assert.equal(item.tasks_total, 2);
  assert.equal(item.tasks_done, 1);

  // режим count
  await api('PATCH', `/api/plan/${p.data.id}`, { progress_mode: 'count' }, tokens.boss);
  plan = await api('GET', `/api/plan?year=${year}`, null, tokens.dev);
  assert.equal(plan.data.items.find((i) => i.id === p.data.id).progress, 50);

  // вложенный пункт и подзадачи наследуют план
  const sub = await api('POST', '/api/plan', { year, title: 'Подпроект', parent_id: p.data.id, progress_mode: 'manual', manual_progress: 100, planned_hours: 10 }, tokens.boss);
  assert.equal(sub.status, 201);
  assert.equal((await api('PATCH', `/api/plan/${p.data.id}`, { parent_id: sub.data.id }, tokens.boss)).status, 400, 'цикл запрещён');
  assert.equal((await api('POST', '/api/plan', { year, title: 'X' }, tokens.dev)).status, 403, 'сотрудник не создаёт пункты плана');

  const parentTask = await mk('Родитель', 8);
  const child = (await api('POST', '/api/tasks', { title: 'Подзадача', parent_id: parentTask.id, estimate_hours: 2 }, tokens.boss)).data;
  assert.equal(child.plan_item_id, p.data.id, 'подзадача наследует пункт плана');
  const closeParent = await api('PATCH', `/api/tasks/${parentTask.id}`, { status: 'done' }, tokens.admin);
  assert.equal(closeParent.status, 409, 'нельзя закрыть при открытых подзадачах');
});

test('таймер, ручной учёт и ограничения', async () => {
  const t = (await api('POST', '/api/tasks', { title: 'Таймер-задача', assignee_id: 3 }, tokens.dev)).data;
  const s = await api('POST', '/api/time/start', { task_id: t.id }, tokens.dev);
  assert.equal(s.status, 200);
  let d = (await api('GET', `/api/tasks/${t.id}`, null, tokens.dev)).data;
  assert.equal(d.status, 'in_progress');
  assert.ok(d.started_at);
  assert.equal(d.assignee_id, 3);

  // второй старт на другой задаче останавливает первый
  const t2 = (await api('POST', '/api/tasks', { title: 'Вторая' }, tokens.dev)).data;
  await api('POST', '/api/time/start', { task_id: t2.id }, tokens.dev);
  const active = await api('GET', '/api/time/active', null, tokens.dev);
  assert.equal(active.data.task_id, t2.id);
  assert.equal((await api('POST', '/api/time/stop', {}, tokens.dev)).status, 200);
  assert.equal((await api('POST', '/api/time/stop', {}, tokens.dev)).status, 400);

  const m = await api('POST', '/api/time/manual', { task_id: t.id, minutes: 90, note: 'ручной ввод' }, tokens.dev);
  assert.equal(m.status, 201);
  d = (await api('GET', `/api/tasks/${t.id}`, null, tokens.dev)).data;
  assert.ok(d.logged_seconds >= 5400);
  const future = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  assert.equal((await api('POST', '/api/time/manual', { task_id: t.id, minutes: 10, date: future }, tokens.dev)).status, 400);
  assert.equal((await api('POST', '/api/time/start', { task_id: t.id }, tokens.hr)).status, 403, 'заказчик не ведёт время');

  // закрытие задачи останавливает таймер и закрытую задачу запустить нельзя
  await api('POST', '/api/time/start', { task_id: t.id }, tokens.dev);
  await api('PATCH', `/api/tasks/${t.id}`, { status: 'done' }, tokens.dev);
  assert.equal((await api('GET', '/api/time/active', null, tokens.dev)).data, null);
  assert.equal((await api('POST', '/api/time/start', { task_id: t.id }, tokens.dev)).status, 409);
});

test('импорт плана сохраняет подпункты и рабочие задачи на разных годах', async () => {
  const firstYear = year + 2;
  const secondYear = firstYear + 1;
  const root = { id: 'root', title: 'Инициатива из файла', kind: 'initiative', start_date: `${firstYear}-01-01`, end_date: `${secondYear}-06-30`, create_task: true };
  const child = { id: 'child', parent: 'root', title: 'Подпункт из файла', start_date: `${secondYear}-04-01`, end_date: `${secondYear}-06-30`, create_task: true, due_known: true };
  const invalid = await api('POST', '/api/plan/import/commit', { fingerprint: 'a'.repeat(64), items: [root, { ...child, parent: 'child' }] }, tokens.boss);
  assert.equal(invalid.status, 400);
  assert.ok(!(await ctx.db('plan_items').where({ title: root.title }).first()));
  const body = { fingerprint: 'a'.repeat(64), items: [child, root] };
  assert.equal((await api('POST', '/api/plan/import/commit', body, tokens.dev)).status, 403);
  const imported = await api('POST', '/api/plan/import/commit', body, tokens.boss);
  assert.equal(imported.status, 201);
  assert.deepEqual(imported.data, { items: 2, tasks: 2, years: [firstYear, secondYear] });
  assert.equal((await api('POST', '/api/plan/import/commit', body, tokens.boss)).data.duplicate, true);
  const loaded = (await api('GET', `/api/plan?year=${secondYear}`, null, tokens.boss)).data.items;
  const parent = loaded.find((item) => item.title === root.title);
  const nested = loaded.find((item) => item.title === child.title);
  assert.equal(nested.parent_id, parent.id);
  const subtask = (await api('GET', `/api/tasks/${nested.root_task_id}`, null, tokens.boss)).data;
  assert.equal(subtask.parent_id, parent.root_task_id);
  assert.equal(subtask.due_date, child.end_date);
  const extra = (await api('POST', '/api/tasks', { title: 'Привязать к большой задаче' }, tokens.boss)).data;
  assert.equal((await api('POST', `/api/plan/${parent.id}/root-task`, {}, tokens.boss)).data.id, parent.root_task_id);
  assert.equal((await api('POST', `/api/plan/${parent.id}/attach`, { task_id: extra.id, as_subtask: true }, tokens.boss)).status, 200);
  assert.equal((await api('GET', `/api/tasks/${extra.id}`, null, tokens.boss)).data.parent_id, parent.root_task_id);
});

test('забытый таймер обрезается', async () => {
  const t = (await api('POST', '/api/tasks', { title: 'Забытый таймер' }, tokens.dev2)).data;
  await ctx.db('time_entries').insert({
    task_id: t.id, user_id: 4, started_at: new Date(Date.now() - 30 * 3600000).toISOString(), source: 'timer', note: '', created_at: new Date().toISOString(),
  });
  assert.equal(await sweepStale(ctx), 1);
  const e = await ctx.db('time_entries').where({ task_id: t.id }).first();
  assert.equal(e.seconds, 12 * 3600);
  assert.match(e.note, /обрезан/);
});

test('слияние дубликатов переносит время, комментарии и связи', async () => {
  const a = (await api('POST', '/api/tasks', { title: 'Обновить сайт', description: 'Контакты', assignee_id: 3 }, tokens.boss)).data;
  const b = (await api('POST', '/api/tasks', { title: 'Поправить сайт' }, tokens.boss)).data;
  const c = (await api('POST', '/api/tasks', { title: 'Связанная' }, tokens.boss)).data;
  await api('POST', `/api/tasks/${a.id}/comments`, { body: 'коммент в A' }, tokens.dev);
  await api('POST', '/api/time/manual', { task_id: a.id, minutes: 30 }, tokens.dev);
  await api('POST', `/api/tasks/${a.id}/links`, { to_id: c.id, type: 'relates' }, tokens.boss);
  assert.equal((await api('POST', `/api/tasks/${a.id}/links`, { to_id: c.id, type: 'blocks' }, tokens.boss)).status, 409);

  const merged = await api('POST', `/api/tasks/${a.id}/merge`, { target_id: b.id }, tokens.admin);
  assert.equal(merged.status, 200, JSON.stringify(merged.data));
  assert.equal(merged.data.id, b.id);
  assert.ok(merged.data.comments.some((x) => x.body.includes('коммент в A')));
  assert.ok(merged.data.comments.some((x) => x.body.includes('Объединено')));
  assert.ok(merged.data.logged_seconds >= 1800);
  assert.equal(merged.data.links.length, 1);
  const src = (await api('GET', `/api/tasks/${a.id}`, null, tokens.boss)).data;
  assert.equal(src.status, 'cancelled');
  assert.equal(src.merged_into_id, b.id);
  assert.equal((await api('POST', `/api/tasks/${b.id}/merge`, { target_id: b.id }, tokens.boss)).status, 400);
});

test('вложения: загрузка, скачивание по токену, безопасные заголовки', async () => {
  const t = (await api('POST', '/api/tasks', { title: 'Со скриншотом' }, tokens.dev)).data;
  const form = new FormData();
  form.append('files', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), 'скрин.html');
  form.append('files', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'shot.png');
  const up = await fetch(`${base}/api/tasks/${t.id}/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${tokens.dev}` }, body: form });
  assert.equal(up.status, 201);
  const detail = await up.json();
  assert.equal(detail.attachments.length, 2);
  assert.equal(detail.attachments[0].filename, 'скрин.html');
  const html = await fetch(`${base}/api/attachments/${detail.attachments[0].id}/download?token=${tokens.dev}`);
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-disposition'), /^attachment/);
  assert.equal(html.headers.get('content-type'), 'application/octet-stream', 'HTML не отдаётся как HTML');
  const png = await fetch(`${base}/api/attachments/${detail.attachments[1].id}/download?token=${tokens.dev}`);
  assert.match(png.headers.get('content-disposition'), /^inline/);
  assert.equal((await fetch(`${base}/api/attachments/${detail.attachments[0].id}/download`)).status, 401);
});

test('ИИ-оценка: эвристика по аналогам и вердикт по диапазону', async () => {
  // база аналогов: три закрытые задачи про отчёты по вкладам с ~4 часами
  for (let i = 0; i < 3; i++) {
    const s = (await api('POST', '/api/tasks', { title: `Подготовить отчёт по вкладам ${i}`, description: 'выгрузка отчёта по вкладам из системы', assignee_id: 3 }, tokens.dev)).data;
    await api('POST', '/api/time/manual', { task_id: s.id, minutes: 240 }, tokens.dev);
    await api('PATCH', `/api/tasks/${s.id}`, { status: 'done' }, tokens.dev);
  }
  const t = (await api('POST', '/api/tasks', { title: 'Подготовить отчёт по вкладам 9', description: 'выгрузка отчёта по вкладам из системы' }, tokens.dev)).data;
  const before = await api('POST', `/api/tasks/${t.id}/ai-review`, {}, tokens.dev);
  assert.equal(before.status, 200);
  assert.equal(before.data.review.source, 'heuristic');
  assert.equal(before.data.review.verdict, 'estimate_only');
  assert.ok(before.data.review.similar.length >= 2);

  await api('POST', '/api/time/manual', { task_id: t.id, minutes: 40 * 60 > 1440 ? 1440 : 40 * 60 }, tokens.dev);
  await api('POST', '/api/time/manual', { task_id: t.id, minutes: 600, date: new Date(Date.now() - 86400000).toISOString().slice(0, 10) }, tokens.dev);
  const after = await api('POST', `/api/tasks/${t.id}/ai-review`, {}, tokens.dev);
  assert.equal(after.data.review.verdict, 'higher_than_expected', 'списано сильно больше диапазона аналогов');
  const applied = await api('POST', `/api/tasks/${t.id}/ai-review/apply`, { apply_estimate: true }, tokens.boss);
  assert.equal(applied.status, 200);
  assert.ok(applied.data.complexity >= 1);
  assert.ok(applied.data.estimate_hours > 0);
});

test('отчёты: закрытые задачи, учёт времени, CSV', async () => {
  const from = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const to = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const rep = await api('GET', `/api/reports/closed?from=${from}&to=${to}`, null, tokens.boss);
  assert.equal(rep.status, 200);
  assert.ok(rep.data.totals.closed >= 4);
  assert.ok(rep.data.by_assignee.length >= 1);
  assert.ok(rep.data.throughput.length >= 1);

  // сотрудник видит только своё
  const mine = await api('GET', `/api/reports/closed?from=${from}&to=${to}`, null, tokens.dev);
  assert.ok(mine.data.rows.every((r) => r.assignee_ids.includes(3)));

  const tr = await api('GET', `/api/reports/time?from=${from}&to=${to}`, null, tokens.boss);
  assert.ok(tr.data.users.length >= 1);

  const csv = await fetch(`${base}/api/reports/closed.csv?from=${from}&to=${to}&token=${tokens.boss}`);
  const buf = Buffer.from(await csv.arrayBuffer());
  assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM для Excel');
  assert.ok(buf.toString('utf8').replace(/^\uFEFF/, '').startsWith('№;Задача'));
  assert.equal((await api('GET', '/api/reports/closed', null, tokens.hr)).status, 403);

  const dash = await api('GET', '/api/reports/dashboard', null, tokens.boss);
  assert.equal(dash.status, 200);
  assert.ok(Array.isArray(dash.data.unassigned));
  const meta = await api('GET', '/api/meta', null, tokens.hr);
  assert.ok(meta.data.departments.includes('Департамент HR'));
});

test('принятие оценки сохраняет все параметры выбранного заключения', async () => {
  const task = (await api('POST', '/api/tasks', { title: 'Задача с ручной оценкой', estimate_hours: 8, complexity: 5 }, tokens.dev)).data;
  const url = `/api/tasks/${task.id}`;
  const review = {
    task_id: task.id, source: 'llm', model: 'test-model', created_at: new Date().toISOString(),
    complexity: 2, hours_low: 2, hours_high: 4, logged_hours: 0, verdict: 'estimate_only',
  };
  const [chosen] = await ctx.db('ai_reviews').insert(review).returning('id');
  await ctx.db('ai_reviews').insert({ ...review, complexity: 4, hours_low: 10, hours_high: 20 });
  const applied = await api('POST', `${url}/ai-review/apply`, { review_id: chosen.id }, tokens.dev);
  assert.equal(applied.status, 200);
  assert.equal(applied.data.complexity, 2);
  assert.equal(applied.data.estimate_hours, 3);
  assert.deepEqual(applied.data.applied_ai_review, { id: chosen.id, task_id: review.task_id,
    created_at: review.created_at, complexity: 2, hours_low: 2, hours_high: 4, logged_hours: 0, verdict: 'estimate_only' });
  assert.equal((await api('GET', url, null, tokens.dev)).data.applied_ai_review.id, chosen.id);
  assert.equal((await api('POST', '/api/time/manual', { task_id: task.id, minutes: 60 }, tokens.dev)).status, 201);
  const after = (await api('GET', url, null, tokens.dev)).data;
  assert.equal(after.logged_seconds, 3600);
  assert.equal(after.applied_ai_review.logged_hours, 0);
  assert.equal((await api('PATCH', url, { estimate_hours: 6 }, tokens.dev)).data.applied_ai_review, null);
});

test('ИИ через OpenAI-совместимый endpoint (Ollama и т.п.) и откат на эвристику', async () => {
  const http = await import('node:http');
  let mode = 'good';
  const llm = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const payload = JSON.parse(body);
      assert.equal(payload.model, 'qwen-test');
      assert.match(payload.messages[1].content, /Задача #/);
      const content = mode === 'good'
        ? JSON.stringify({ complexity: 4, hours_low: 6, hours_high: 10, summary: 'Нужна интеграция и тесты.', risks: ['внешний сервис'] })
        : 'не json';
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  await new Promise((r) => llm.listen(0, r));
  ctx.cfg.llm.baseUrl = `http://127.0.0.1:${llm.address().port}`;
  ctx.cfg.llm.model = 'qwen-test';
  try {
    const t = (await api('POST', '/api/tasks', { title: 'Интеграция с внешним сервисом', description: 'Подключить сервис' }, tokens.dev)).data;
    const good = (await api('POST', `/api/tasks/${t.id}/ai-review`, {}, tokens.dev)).data.review;
    assert.equal(good.source, 'llm');
    assert.equal(good.complexity, 4);
    assert.equal(good.hours_high, 10);
    assert.deepEqual(good.risks, ['внешний сервис']);
    mode = 'bad';
    const bad = (await api('POST', `/api/tasks/${t.id}/ai-review`, {}, tokens.dev)).data.review;
    assert.equal(bad.source, 'heuristic');
    assert.match(bad.summary, /не JSON/);
    llm.close();
    const down = (await api('POST', `/api/tasks/${t.id}/ai-review`, {}, tokens.dev)).data.review;
    assert.equal(down.source, 'heuristic');
    assert.match(down.summary, /недоступна/);
  } finally {
    ctx.cfg.llm.baseUrl = '';
    ctx.cfg.llm.model = '';
    llm.close();
  }
});

test('несколько исполнителей: назначение, фильтры, таймер и отчёты', async () => {
  const { user: dev } = (await api('GET', '/api/auth/me', null, tokens.dev)).data;
  const { user: dev2 } = (await api('GET', '/api/auth/me', null, tokens.dev2)).data;
  const create = await api('POST', '/api/tasks', {
    title: 'Совместная задача', assignee_ids: [dev.id, dev2.id, dev.id],
  }, tokens.boss);
  assert.equal(create.status, 201);
  assert.deepEqual(create.data.assignee_ids, [dev.id, dev2.id]);
  const url = `/api/tasks/${create.data.id}`;

  const list = await api('GET', `/api/tasks?assignee=${dev2.id}&mine=1`, null, tokens.dev2);
  assert.ok(list.data.some((t) => t.id === create.data.id));
  const dashboard = await api('GET', '/api/reports/dashboard', null, tokens.dev2);
  assert.ok(dashboard.data.my_tasks.some((t) => t.id === create.data.id));

  assert.equal((await api('PATCH', url, { assignee_ids: [dev2.id] }, tokens.dev2)).status, 403);
  assert.equal((await api('PATCH', url, { assignee_ids: [dev.id, 2147483647] }, tokens.boss)).status, 400);
  const removeSelf = await api('PATCH', url, { assignee_ids: [dev.id] }, tokens.dev2);
  assert.deepEqual(removeSelf.data.assignee_ids, [dev.id]);
  const addSelf = await api('PATCH', url, { assignee_ids: [dev.id, dev2.id] }, tokens.boss);
  assert.deepEqual(addSelf.data.assignee_ids, [dev.id, dev2.id]);

  assert.equal((await api('POST', '/api/time/start', { task_id: create.data.id }, tokens.dev2)).status, 200);
  assert.equal((await api('POST', '/api/time/stop', {}, tokens.dev2)).status, 200);
  const close = await api('PATCH', url, { status: 'done' }, tokens.dev2);
  assert.equal(close.data.status, 'done');
  assert.deepEqual(close.data.assignee_ids, [dev.id, dev2.id]);
  const report = await api('GET', '/api/reports/closed', null, tokens.dev2);
  const row = report.data.rows.find((t) => t.id === create.data.id);
  assert.deepEqual(row.assignee_ids, [dev.id, dev2.id]);

  const clear = await api('PATCH', url, { assignee_ids: [] }, tokens.boss);
  assert.deepEqual(clear.data.assignee_ids, []);
  assert.equal(clear.data.assignee_id, null);
});

test('статус меняют администратор и назначенные исполнители', async () => {
  const users = await api('GET', '/api/users', null, tokens.admin);
  const id = (email) => users.data.find((u) => u.email === email).id;
  const boss = id('boss@test.kz');
  const dev = id('dev@test.kz');
  const dev2 = id('dev2@test.kz');
  const create = await api('POST', '/api/tasks', { title: 'Проверка доступа к статусу', assignee_ids: [dev, dev2] }, tokens.boss);
  const url = `/api/tasks/${create.data.id}`;
  assert.equal((await api('PATCH', url, { status: 'review' }, tokens.boss)).status, 403);
  assert.equal((await api('PATCH', url, { assignee_ids: [boss], status: 'review' }, tokens.boss)).status, 403);
  assert.deepEqual((await api('GET', url, null, tokens.boss)).data.assignee_ids, [dev, dev2]);

  const target = await api('POST', '/api/tasks', { title: 'Основная задача' }, tokens.boss);
  assert.equal((await api('POST', `${url}/merge`, { target_id: target.data.id }, tokens.boss)).status, 403);
  assert.equal((await api('POST', '/api/time/start', { task_id: create.data.id }, tokens.boss)).data.task.status, 'todo');
  assert.equal((await api('POST', '/api/time/start', { task_id: target.data.id }, tokens.boss)).data.task.status, 'todo');
  assert.deepEqual((await api('GET', `/api/tasks/${target.data.id}`, null, tokens.boss)).data.assignee_ids, []);
  await api('POST', '/api/time/stop', {}, tokens.boss);

  assert.equal((await api('PATCH', url, { status: 'in_progress' }, tokens.dev2)).data.status, 'in_progress');
  assert.equal((await api('PATCH', url, { status: 'review' }, tokens.dev)).data.status, 'review');
  assert.equal((await api('PATCH', url, { status: 'done' }, tokens.admin)).data.status, 'done');

  assert.equal((await api('PATCH', `/api/tasks/${target.data.id}`, { assignee_ids: [boss] }, tokens.boss)).status, 200);
  assert.equal((await api('PATCH', `/api/tasks/${target.data.id}`, { status: 'review' }, tokens.boss)).data.status, 'review');
  const request = await api('POST', '/api/tasks', { title: 'Заявка без прав на статус' }, tokens.hr);
  assert.equal((await api('PATCH', `/api/tasks/${request.data.id}`, { status: 'todo' }, tokens.hr)).status, 403);
});

test('справочники: доступ, проверка подразделений, переименование и архив', async () => {
  const root = '/api/directories';
  const meta = async () => (await api('GET', '/api/meta', null, tokens.dev)).data;
  const entries = async () => (await api('GET', root, null, tokens.admin)).data;
  assert.equal((await api('GET', root, null, tokens.boss)).status, 403);
  assert.equal((await api('POST', `${root}/department`, { name: 'Запись от сотрудника' }, tokens.dev)).status, 403);

  const task = await api('POST', '/api/tasks', { title: 'Новый заказчик', requester_department: 'Отдел интеграций' }, tokens.dev);
  assert.equal(task.status, 201);
  const pending = (await entries()).find((e) => e.name === 'Отдел интеграций');
  assert.equal(pending.state, 'pending');
  assert.ok(!(await meta()).departments.includes(pending.name));
  assert.equal((await api('POST', `${root}/department`, { name: ' отдел   Интеграций ' }, tokens.admin)).status, 409);
  const approved = await api('PATCH', `${root}/department/${pending.id}`, {
    state: 'active', name: 'Отдел интеграционных проектов',
  }, tokens.admin);
  assert.equal(approved.status, 200);
  const department = 'Отдел интеграционных проектов';
  assert.ok((await meta()).departments.includes(department));

  const { user: dev } = (await api('GET', '/api/auth/me', null, tokens.dev)).data;
  assert.equal((await api('PATCH', `/api/users/${dev.id}`, { department }, tokens.admin)).status, 200);
  const renamed = 'Управление интеграций';
  const entryUrl = `${root}/department/${pending.id}`;
  assert.equal((await api('PATCH', entryUrl, { name: renamed }, tokens.admin)).status, 200);
  assert.equal((await api('GET', '/api/auth/me', null, tokens.dev)).data.user.department, renamed);
  assert.equal((await meta()).own_department, renamed);
  assert.equal((await api('GET', `/api/tasks/${task.data.id}`, null, tokens.dev)).data.requester_department, renamed);
  const filtered = await api('GET', `/api/tasks?${new URLSearchParams({ department: renamed })}`, null, tokens.dev);
  assert.ok(filtered.data.some((t) => t.id === task.data.id));
  assert.equal((await api('PATCH', entryUrl, { state: 'archived' }, tokens.admin)).status, 200);
  assert.ok(!(await meta()).departments.includes(renamed));
  assert.equal((await api('GET', `/api/tasks/${task.data.id}`, null, tokens.dev)).data.requester_department, renamed);

  const created = await api('POST', `${root}/task_type`, { name: 'Консультация' }, tokens.admin);
  assert.equal(created.status, 201);
  const type = (await entries()).find((e) => e.id === created.data.id);
  assert.ok((await meta()).types.includes(type.code));
  const custom = await api('POST', '/api/tasks', { title: 'Согласовать требования', type: type.code, assignee_id: dev.id }, tokens.dev);
  assert.equal(custom.data.type, type.code);
  assert.equal((await api('PATCH', `${root}/task_type/${type.id}`, { state: 'archived' }, tokens.admin)).status, 200);
  const archived = await meta();
  assert.ok(!archived.types.includes(type.code));
  assert.equal(archived.labels.task_type[type.code], 'Консультация');
  assert.equal((await api('POST', '/api/tasks', { title: 'Повтор', type: type.code }, tokens.dev)).status, 400);
  assert.equal((await api('PATCH', `/api/tasks/${custom.data.id}`, { status: 'done' }, tokens.dev)).status, 200);
  const csv = await fetch(`${base}/api/reports/closed.csv?token=${tokens.admin}`);
  assert.match(await csv.text(), /Консультация;.*Управление интеграций/);

  const priority = (await entries()).find((e) => e.kind === 'priority' && e.code === 'normal');
  assert.equal((await api('PATCH', `${root}/priority/${priority.id}`, { name: 'Стандартный' }, tokens.admin)).status, 200);
  assert.equal((await meta()).labels.priority.normal, 'Стандартный');
  assert.equal((await api('PATCH', `${root}/priority/${priority.id}`, { state: 'archived' }, tokens.admin)).status, 400);
});

test('разбор заявок, уведомления и шаблоны', async () => {
  const hr = (await api('GET', '/api/auth/me', null, tokens.hr)).data.user;
  assert.equal((await api('PUT', '/api/workspace/templates/bug', { fields: [] }, tokens.boss)).status, 403);
  const incomplete = await api('POST', '/api/tasks', { title: 'Ошибка в заявке', template_type: 'bug' }, tokens.hr);
  assert.equal(incomplete.status, 400);
  const create = await api('POST', '/api/tasks', {
    title: 'Ошибка с шаблоном', template_type: 'bug', form_values: { steps: 'Открыть тестовую форму', expected: 'Открывается окно' },
  }, tokens.hr);
  assert.equal(create.status, 201);
  const url = `/api/tasks/${create.data.id}`;
  assert.equal(create.data.triage_state, 'waiting');
  assert.ok((await api('GET', '/api/tasks/triage', null, tokens.boss)).data.some((t) => t.id === create.data.id));
  assert.equal((await api('POST', `${url}/triage`, { action: 'reject' }, tokens.boss)).status, 400);
  const ask = await api('POST', `${url}/triage`, { action: 'clarify', reason: 'Укажите браузер' }, tokens.boss);
  assert.equal(ask.data.triage_state, 'clarification');
  const notification = (await api('GET', '/api/workspace/notifications', null, tokens.hr)).data.items
    .find((item) => item.task_id === create.data.id && item.kind === 'clarification');
  assert.ok(notification);
  await api('PATCH', '/api/workspace/notifications', { id: notification.id }, tokens.dev);
  assert.equal((await api('GET', '/api/workspace/notifications', null, tokens.hr)).data.items.find((n) => n.id === notification.id).read_at, null);
  assert.equal((await api('PATCH', url, { description: 'Проверено в тестовом браузере' }, tokens.hr)).status, 200);
  assert.equal((await api('POST', `${url}/triage`, { action: 'resubmit' }, tokens.hr)).data.triage_state, 'waiting');
  const assignees = (await api('GET', '/api/users', null, tokens.admin)).data.filter((u) => u.email.startsWith('dev')).map((u) => u.id);
  const accept = await api('POST', `${url}/triage`, { action: 'accept', assignee_ids: assignees }, tokens.boss);
  assert.equal(accept.data.triage_state, 'accepted');
  assert.equal(accept.data.status, 'new', 'согласование не обходит права на рабочий статус');
  const primary = accept.data.assignee_ids[1];
  assert.equal((await api('PATCH', url, { primary_assignee_id: hr.id }, tokens.boss)).status, 400);
  assert.equal((await api('PATCH', url, { primary_assignee_id: primary }, tokens.boss)).data.assignee_id, primary);
  assert.ok(!(await api('GET', '/api/tasks/triage', null, tokens.boss)).data.some((t) => t.id === create.data.id));
});

test('доступ коллегам на чтение, фильтры и уведомления о задаче', async () => {
  const department = 'Тестовое подразделение';
  const createUser = async (email, dept) => {
    const created = await api('POST', '/api/users', {
      email, name: email, role: 'employee', password: 'test-access123', department: dept,
    }, tokens.admin);
    assert.equal(created.status, 201);
    const login = await api('POST', '/api/auth/login', { email, password: 'test-access123' });
    return { ...created.data, token: login.data.token };
  };
  const author = await createUser('team-author@test.kz', department);
  const peer = await createUser('team-peer@test.kz', department);
  const outside = await createUser('outside@test.kz', 'Другой отдел');
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const task = (await api('POST', '/api/tasks', {
    title: 'Отчёт команды', type: 'request', assignee_ids: [author.id], due_date: tomorrow,
  }, author.token)).data;
  const url = `/api/tasks/${task.id}`;
  assert.equal(task.triage_state, 'accepted');
  assert.equal((await api('GET', url, null, peer.token)).data.can_edit, false);
  assert.equal((await api('GET', url, null, outside.token)).status, 403);
  assert.equal((await api('PATCH', url, { work_result: 'Чужая запись' }, peer.token)).status, 403);
  assert.equal((await api('POST', `${url}/comments`, { body: 'Чужой комментарий' }, peer.token)).status, 403);
  assert.ok((await api('GET', '/api/tasks?colleagues=1&q=ОТЧЕТ', null, peer.token)).data.some((t) => t.id === task.id));
  const blocker = (await api('POST', '/api/tasks', { title: 'Подготовить данные' }, author.token)).data;
  assert.equal((await api('POST', `/api/tasks/${blocker.id}/links`, { to_id: task.id, type: 'blocks' }, author.token)).status, 201);
  assert.ok((await api('GET', `/api/tasks?blocked=1&mine=1&due_to=${tomorrow}`, null, author.token)).data.some((t) => t.id === task.id));

  await api('POST', `${url}/comments`, { body: 'Посмотрите результат', mentions: [peer.id, outside.id] }, author.token);
  const feed = async (token) => (await api('GET', '/api/workspace/notifications', null, token)).data;
  assert.ok((await feed(peer.token)).items.some((n) => n.task_id === task.id && n.kind === 'mentioned'));
  assert.ok(!(await feed(outside.token)).items.some((n) => n.task_id === task.id));
  assert.equal((await feed(author.token)).items.filter((n) => n.task_id === task.id && n.kind === 'deadline').length, 1);
  assert.equal((await feed(author.token)).items.filter((n) => n.task_id === task.id && n.kind === 'deadline').length, 1);
  const saved = await api('POST', '/api/workspace/views', { path: '/board', name: 'Мой вид', query: 'mine=1&blocked=1' }, author.token);
  assert.equal(saved.status, 201);
  assert.equal((await api('GET', '/api/workspace/views', null, peer.token)).data.length, 0);
  assert.equal((await api('DELETE', `/api/workspace/views/${saved.data.id}`, null, peer.token)).status, 404);
  assert.equal((await api('GET', '/api/workspace/views', null, author.token)).data[0].query, 'mine=1&blocked=1');
});

test('предупреждения о сроках: настройки, видимость, фильтры и уведомления без дублей', async () => {
  const endpoint = '/api/workspace/deadline-settings';
  const feed = async (token) => (await api('GET', '/api/workspace/notifications', null, token)).data;
  const defaults = (await api('GET', endpoint, null, tokens.admin)).data;
  assert.equal(defaults.warning_days, 2);
  assert.equal((await api('GET', endpoint, null, tokens.dev)).status, 403);
  assert.equal((await api('PUT', endpoint, defaults, tokens.dev)).status, 403);
  assert.equal((await api('PUT', endpoint, { ...defaults, warning_days: 91 }, tokens.admin)).status, 400);
  const configure = async (settings) => {
    const res = await api('PUT', endpoint, { ...defaults, ...settings }, tokens.admin);
    assert.equal(res.status, 200);
    return res.data;
  };
  const day = (offset) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return deadlineToday(date);
  };
  const { data: { user: assignee } } = await api('GET', '/api/auth/me', null, tokens.dev2);
  const create = async (suffix, offset, assignee_ids = [assignee.id], token = tokens.boss) => {
    const res = await api('POST', '/api/tasks', { title: `Проверка срока ${suffix}`, assignee_ids, due_date: day(offset) }, token);
    assert.equal(res.status, 201);
    return res.data.id;
  };
  const overdue = await create('просрочена', -1);
  const soon = await create('через четыре дня', 4);
  const rejected = await create('отклонена', -2, [], tokens.hr);
  assert.equal((await api('POST', `/api/tasks/${rejected}/triage`, { action: 'reject', reason: 'Дубликат' }, tokens.boss)).status, 200);
  const closed = await create('закрыта', -1);
  assert.equal((await api('PATCH', `/api/tasks/${closed}`, { status: 'done' }, tokens.admin)).status, 200);
  const ids = async (filter) => (await api('GET', `/api/tasks?mine=1&${filter}=1&q=${encodeURIComponent('Проверка срока')}`, null, tokens.dev2))
    .data.map((task) => task.id);
  const uniqueNotices = (result, id) => result.items.filter((n) => n.task_id === id && n.kind.startsWith('deadline')).map((n) => n.kind);
  try {
    assert.deepEqual(await ids('overdue'), [overdue]);
    assert.deepEqual(await ids('due_soon'), []);
    assert.deepEqual(uniqueNotices(await feed(tokens.boss), overdue), ['deadline_overdue']);
    assert.deepEqual(uniqueNotices(await feed(tokens.dev2), overdue), ['deadline_overdue']);
    assert.deepEqual(uniqueNotices(await feed(tokens.dev2), overdue), ['deadline_overdue']);
    assert.deepEqual(uniqueNotices(await feed(tokens.hr), rejected), []);
    assert.deepEqual(uniqueNotices(await feed(tokens.dev2), closed), []);
    const before = await feed(tokens.dev2);
    assert.deepEqual(uniqueNotices(before, soon), []);
    const saved = await configure({ warning_days: 4, notify_soon: false });
    const extended = await feed(tokens.dev2);
    assert.deepEqual(extended.deadlines.settings, saved);
    assert.equal(extended.deadlines.counts.soon, before.deadlines.counts.soon + 1);
    assert.deepEqual(await ids('due_soon'), [soon]);
    assert.deepEqual(uniqueNotices(extended, soon), []);
    await configure({ warning_days: 4, notify_soon: true, show_global_banner: false, show_task_warnings: false });
    assert.deepEqual(uniqueNotices(await feed(tokens.dev2), soon), ['deadline']);
    assert.equal((await api('PATCH', `/api/tasks/${overdue}`, { due_date: day(12) }, tokens.admin)).status, 200);
    assert.deepEqual(await ids('overdue'), []);
  } finally {
    await configure({});
  }
});

test('Active Directory: настройки из админки, вход, роли по группам, синхронизация', async () => {
  const { startMockAd } = await import('./mock-ad.js');
  const BASE = 'DC=kfgd,DC=local';
  const G = (cn) => `CN=${cn},OU=Groups,${BASE}`;
  // байты < 0x80: парсер ldapjs (имитация) падает на «UTF-8-подобных» байтах в бинарных фильтрах
  const guid = (n) => Buffer.from(`${String(n).padStart(2, '0')}11223344556677112233445566771a`, 'hex');
  const person = (sam, extra = {}) => ({
    dn: `CN=${extra.displayName || sam},OU=Staff,${BASE}`,
    password: 'Secret#1',
    attrs: {
      sAMAccountName: sam, userPrincipalName: `${sam}@kfgd.local`, userAccountControl: '512', ...extra,
    },
  });
  const mock = await startMockAd({
    base: BASE,
    service: { dn: `CN=svc-taskflow,OU=Service,${BASE}`, password: 'SvcPass!1' },
    groups: [{ dn: G('TF-Admins'), cn: 'TF-Admins' }, { dn: G('TF-Managers'), cn: 'TF-Managers' }, { dn: G('TF-Staff'), cn: 'TF-Staff' }],
    users: [
      person('ivanov', { displayName: 'Иванов Иван', title: 'Главный эксперт', department: 'Управление цифровизации', mail: 'ivanov@kfgd.kz',
        telephoneNumber: '1234', manager: `CN=Петров\\, Пётр,OU=Staff,${BASE}`, memberOf: [G('TF-Staff')], objectGUID: guid(1) }),
      person('petrov', { displayName: 'Петров Пётр', title: 'Начальник управления', department: 'Управление цифровизации', mail: 'petrov@kfgd.kz', memberOf: [G('TF-Managers')], objectGUID: guid(2) }),
      person('sidorova', { displayName: 'Сидорова Анна', title: 'Специалист', department: 'Пресс-служба', mail: 'sidorova@kfgd.kz', memberOf: [], objectGUID: guid(3) }),
      person('blocked', { displayName: 'Отключённый', mail: 'blocked@kfgd.kz', userAccountControl: '514', memberOf: [G('TF-Staff')], objectGUID: guid(4) }),
      person('dev', { displayName: 'Разработчик Д.', title: 'Ведущий разработчик', department: 'Управление цифровизации', mail: 'dev@test.kz', memberOf: [G('TF-Staff')], objectGUID: guid(5) }),
      person('newbie', { displayName: 'Новичок Н.', title: 'Стажёр', department: 'Управление цифровизации', mail: 'newbie@kfgd.kz', memberOf: [G('TF-Staff')], objectGUID: guid(6) }),
    ],
  });
  const login = (l, p) => api('POST', '/api/auth/login', { login: l, password: p });
  try {
    // по умолчанию — только локальные учётки
    assert.equal((await api('GET', '/api/auth/config')).data.mode, 'local');
    assert.equal((await login('ivanov', 'Secret#1')).status, 401);
    // настройки доступны только администратору
    assert.equal((await api('GET', '/api/admin/ad', null, tokens.boss)).status, 403);

    const settings = {
      url: mock.url, bind_dn: `CN=svc-taskflow,OU=Service,${BASE}`, base_dn: BASE,
      group_admin: 'TF-Admins', group_manager: G('TF-Managers'), group_employee: 'TF-Staff', default_role: 'requester',
    };
    // без пароля служебной учётки включить нельзя
    assert.equal((await api('PUT', '/api/admin/ad', { ...settings, mode: 'both' }, tokens.admin)).status, 400);
    // проверка подключения с несохранёнными значениями
    const bad = (await api('POST', '/api/admin/ad/test', { settings: { ...settings, bind_password: 'wrong' } }, tokens.admin)).data;
    assert.equal(bad.ok, false);
    assert.match(bad.steps.find((s) => s.name.startsWith('Вход служебной')).detail, /неверный/);
    const good = (await api('POST', '/api/admin/ad/test', { settings: { ...settings, bind_password: 'SvcPass!1' }, login: 'ivanov', password: 'Secret#1' }, tokens.admin)).data;
    const userStep = good.steps.find((s) => s.user);
    assert.equal(userStep.user.title, 'Главный эксперт');
    assert.equal(userStep.user.manager, 'Петров, Пётр');
    assert.equal(userStep.user.role, 'Сотрудник');
    assert.ok(good.steps.find((s) => s.name === 'Проверка пароля пользователя').ok);
    assert.ok(good.steps.filter((s) => s.name.startsWith('Группа')).every((s) => s.ok));

    // сохраняем; пароль шифруется и не возвращается
    const saved = await api('PUT', '/api/admin/ad', { ...settings, bind_password: 'SvcPass!1', mode: 'both' }, tokens.admin);
    assert.equal(saved.status, 200);
    assert.equal(saved.data.has_bind_password, true);
    assert.equal(saved.data.bind_password_enc, undefined);
    const raw = await ctx.db('settings').where({ key: 'ad' }).first();
    assert.ok(!raw.value.includes('SvcPass!1'), 'пароль хранится в зашифрованном виде');
    assert.equal((await api('GET', '/api/auth/config')).data.mode, 'both');

    // вход доменным логином в разных формах: имя заполняется из AD
    const r1 = await login('ivanov', 'Secret#1');
    assert.equal(r1.status, 200);
    assert.equal(r1.data.user.name, 'Иванов Иван');
    assert.equal(r1.data.user.title, 'Главный эксперт');
    assert.equal(r1.data.user.department, 'Управление цифровизации');
    const ivDb = await ctx.db('users').where({ username: 'ivanov' }).first();
    const dept = await ctx.db('directory_entries').where({ id: ivDb.department_id }).first();
    assert.equal(dept?.name, 'Управление цифровизации', 'подразделение из AD связано со справочником');
    const press = (await login('sidorova', 'Secret#1')).data.user;
    assert.equal(press.department, 'Пресс-служба');
    assert.ok(await ctx.db('directory_entries').where({ kind: 'department', name: 'Пресс-служба' }).first(), 'новое подразделение добавлено в справочник');
    assert.equal(r1.data.user.manager_name, 'Петров, Пётр');
    assert.equal(r1.data.user.role, 'employee');
    assert.equal(r1.data.user.auth_source, 'ldap');
    assert.equal((await login('KFGD\\ivanov', 'Secret#1')).status, 200);
    assert.equal((await login('ivanov@kfgd.local', 'Secret#1')).status, 200);
    assert.equal((await api('GET', '/api/users', null, tokens.admin)).data.filter((u) => u.username === 'ivanov').length, 1, 'без дублей');

    // неверный и пустой пароль, инъекция в фильтр, отключённая учётка, блокировка
    assert.equal((await login('ivanov', 'nope')).status, 401);
    assert.equal((await login('petrov', '')).status, 401);
    assert.equal((await login('*', 'Secret#1')).status, 401);
    assert.equal((await login('iv*', 'Secret#1')).status, 401);
    const dis = await login('blocked', 'Secret#1');
    assert.equal(dis.status, 401);
    assert.match(dis.data.error, /отключена/);
    mock.state.users.find((u) => u.attrs.sAMAccountName === 'newbie').locked = true;
    assert.match((await login('newbie', 'Secret#1')).data.error, /заблокирована/);
    mock.state.users.find((u) => u.attrs.sAMAccountName === 'newbie').locked = false;

    // роли по группам; без группы — «Заказчик»
    assert.equal((await login('petrov', 'Secret#1')).data.user.role, 'manager');
    assert.equal((await login('sidorova', 'Secret#1')).data.user.role, 'requester');

    // существующая локальная учётка привязывается по email — история задач сохраняется
    const devBefore = await ctx.db('users').where({ email: 'dev@test.kz' }).first();
    const tasksBefore = await ctx.db('tasks').where({ assignee_id: devBefore.id }).count({ n: '*' }).first();
    const r2 = await login('dev', 'Secret#1');
    assert.equal(r2.status, 200);
    assert.equal(r2.data.user.id, devBefore.id);
    assert.equal(r2.data.user.title, 'Ведущий разработчик');
    assert.equal(r2.data.user.auth_source, 'ldap');
    assert.equal(Number((await ctx.db('tasks').where({ assignee_id: devBefore.id }).count({ n: '*' }).first()).n), Number(tasksBefore.n));
    // после привязки локальный пароль больше не действует, ФИО не правится вручную
    assert.equal((await login('dev@test.kz', 'password123')).status, 401);
    assert.equal((await api('PATCH', `/api/users/${devBefore.id}`, { name: 'X' }, tokens.admin)).status, 400);
    // локальные учётки по-прежнему работают в режиме both
    assert.equal((await login('boss@test.kz', 'password123')).status, 200);

    // режим «только AD»: локальный не-администратор не входит, аварийный вход администратора остаётся
    await api('PUT', '/api/admin/ad', { mode: 'ldap' }, tokens.admin);
    assert.equal((await login('boss@test.kz', 'password123')).status, 401);
    assert.equal((await login('admin@test.kz', 'adminpass1')).status, 200);
    assert.equal((await login('ivanov', 'Secret#1')).status, 200);

    // группа «нет доступа» по умолчанию
    await api('PUT', '/api/admin/ad', { mode: 'both', default_role: 'none' }, tokens.admin);
    assert.equal((await login('sidorova', 'Secret#1')).status, 403);

    // синхронизация: изменения в AD подтягиваются, отключённые и исключённые из групп блокируются
    const iv = mock.state.users.find((u) => u.attrs.sAMAccountName === 'ivanov');
    iv.attrs.title = 'Руководитель направления';
    iv.attrs.memberOf = [G('TF-Managers')];
    mock.state.users.find((u) => u.attrs.sAMAccountName === 'petrov').attrs.userAccountControl = '514';
    const tokIv = r1.data.token;
    const st = (await api('POST', '/api/admin/ad/sync', {}, tokens.admin)).data;
    assert.equal(st.ok, true, st.error);
    const ivRow = await ctx.db('users').where({ username: 'ivanov' }).first();
    assert.equal(ivRow.title, 'Руководитель направления');
    assert.equal(ivRow.role, 'manager');
    assert.ok((await ctx.db('users').where({ username: 'petrov' }).first()).ad_disabled);
    assert.ok((await ctx.db('users').where({ username: 'sidorova' }).first()).ad_disabled, 'без групп при default=none — блокируется');
    assert.equal((await api('GET', '/api/auth/me', null, tokIv)).status, 200);
    assert.equal((await api('GET', '/api/auth/me', null, (await login('ivanov', 'Secret#1')).data.token)).data.user.role, 'manager');

    // импорт участников групп до первого входа
    await api('PUT', '/api/admin/ad', { import_members: true }, tokens.admin);
    assert.equal(await ctx.db('users').where({ username: 'newbie' }).first(), undefined);
    const st2 = (await api('POST', '/api/admin/ad/sync', {}, tokens.admin)).data;
    assert.ok(st2.ok && st2.created >= 1, JSON.stringify(st2));
    const nb = await ctx.db('users').where({ username: 'newbie' }).first();
    assert.equal(nb.role, 'employee');
    assert.equal(nb.title, 'Стажёр');

    // AD недоступен — понятная ошибка, локальный вход работает
    await mock.close();
    const down = await login('newbie', 'Secret#1');
    assert.equal(down.status, 503);
    assert.equal((await login('admin@test.kz', 'adminpass1')).status, 200);
  } finally {
    await api('PUT', '/api/admin/ad', { mode: 'local', default_role: 'requester', import_members: false }, tokens.admin);
    await mock.close().catch(() => {});
  }
});
