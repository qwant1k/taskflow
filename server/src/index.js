import express from 'express';
import http from 'node:http';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createDb, migrate } from './db.js';
import { makeAuth, ensureAdmin } from './auth.js';
import { HttpError, parseJson, wrap } from './util.js';
import { STATUSES, PRIORITIES, ROLES } from './constants.js';
import { sweepStale } from './services/time.js';
import { startAdScheduler } from './services/ldap.js';
import { listDirectories } from './services/directories.js';
import authRoutes from './routes/auth.js';
import taskRoutes from './routes/tasks.js';
import timeRoutes from './routes/time.js';
import planRoutes from './routes/plan.js';
import reportRoutes from './routes/reports.js';
import directoryRoutes from './routes/directories.js';
import workspaceRoutes from './routes/workspace.js';
import setupRoutes from './routes/setup.js';
import { remindDeadlines } from './services/deadlines.js';
import { createDatabaseRuntime } from './database-runtime.js';
import { waitForReviews } from './services/ai.js';

export async function createApp(cfg = loadConfig(), { db = createDb(cfg), databaseAdmin, deferMaintenance = false } = {}) {
  const ctx = { db, cfg };
  try {
    await migrate(db);
    await ensureAdmin(ctx);
  } catch (error) {
    await db.destroy().catch(() => {});
    throw error;
  }

  const guards = makeAuth(ctx);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  if (!cfg.isProd) app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  const { auth, users, admin } = authRoutes(ctx, guards);
  const { tasks, files } = taskRoutes(ctx, guards);
  if (databaseAdmin) {
    const adminOnly = [guards.authenticate, guards.requireRole('admin')];
    app.get('/api/admin/database', adminOnly, (_req, res) => res.json(databaseAdmin.describe()));
    app.post('/api/admin/database', adminOnly, wrap(async (req, res) => res.json(await databaseAdmin.switchTo(req.body))));
  }
  app.use('/api/setup', setupRoutes(ctx));
  app.use('/api/auth', auth);
  app.use('/api/users', users);
  app.use('/api/admin', admin);
  app.use('/api/tasks', tasks);
  app.use('/api/attachments', files);
  app.use('/api/time', timeRoutes(ctx, guards));
  app.use('/api/plan', planRoutes(ctx, guards));
  app.use('/api/reports', reportRoutes(ctx, guards));
  app.use('/api/directories', directoryRoutes(ctx, guards));
  app.use('/api/workspace', workspaceRoutes(ctx, guards));
  app.get('/api/meta', guards.authenticate, wrap(async (req, res) => {
    const entries = await listDirectories(db);
    const names = (kind) => Object.fromEntries(entries.filter((e) => e.kind === kind).map((e) => [e.code, e.name]));
    const active = (kind) => entries.filter((e) => e.kind === kind && e.state === 'active');
    res.json({
      statuses: STATUSES, types: active('task_type').map((e) => e.code), priorities: PRIORITIES, roles: ROLES,
      labels: { task_type: names('task_type'), priority: names('priority'), task_status: names('task_status') },
      departments: active('department').map((e) => e.name).sort((a, b) => a.localeCompare(b, 'ru')),
      own_department: req.user.department_name ?? '',
      templates: Object.fromEntries((await db('task_templates')).map(({ type, fields }) => [type, parseJson(fields, [])])),
      ai_mode: cfg.llm.baseUrl && cfg.llm.model ? 'llm' : 'heuristic',
      ai_auto_review: cfg.aiAutoReview,
    });
  }));
  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Маршрут не найден' }));

  // фронтенд (production-сборка) отдаётся тем же процессом
  if (fs.existsSync(path.join(cfg.webDist, 'index.html'))) {
    app.use(express.static(cfg.webDist));
    app.get('*', (req, res) => res.sendFile(path.join(cfg.webDist, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `Файл больше ${cfg.maxUploadMb} МБ` });
    if (err?.name === 'MulterError') return res.status(400).json({ error: 'Ошибка загрузки файла' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Некорректный JSON' });
    console.error('[error]', err);
    return res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  });

  let timer, stopAd, maintenance, pauseAd;
  const maintain = () => {
    if (!maintenance) {
      maintenance = Promise.all([
        sweepStale(ctx).catch(() => {}),
        remindDeadlines(db).catch((error) => console.error('[reminders]', error.message)),
      ]).finally(() => { maintenance = null; });
    }
  };
  const start = () => {
    timer = setInterval(maintain, cfg.sweepIntervalMs);
    timer.unref();
    maintain();
    stopAd = startAdScheduler(ctx);
  };
  const pause = () => {
    clearInterval(timer);
    if (stopAd) { pauseAd = stopAd(); stopAd = null; }
  };

  if (!deferMaintenance) start();
  return { app, ctx, start, pause, close: async () => {
    pause();
    await Promise.allSettled([maintenance, pauseAd, waitForReviews(db)]);
    await db.destroy();
  } };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cfg = loadConfig();
  if (cfg.jwtSecretCreated) console.log(`[taskflow] JWT_SECRET не задан: сгенерирован и сохранён в ${cfg.jwtSecretFile}. Не удаляйте этот файл, иначе все сессии сбросятся.`);
  createDatabaseRuntime(cfg, createApp).then(({ handle }) => {
    const server = http.createServer(handle);
    const done = () => console.log(`[taskflow] http://${cfg.host || 'localhost'}:${cfg.port}  (ИИ: ${cfg.llm.baseUrl ? 'LLM' : 'эвристика'})`);
    if (cfg.host) server.listen(cfg.port, cfg.host, done); else server.listen(cfg.port, done);
  }).catch((e) => { console.error(e); process.exit(1); });
}
