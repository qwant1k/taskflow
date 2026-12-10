import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { wrap, bad, forbidden, notFound, HttpError, insert, nowIso, toInt, oneOf } from '../util.js';
import { LINK_TYPES } from '../constants.js';
import {
  applyTaskReview, listTasks, createTask, updateTask, taskDetail, mergeTasks, getTask, lockTask, logActivity, taskAssigneeIds,
} from '../services/tasks.js';
import { isReviewPending, reviewTask } from '../services/ai.js';
import { assertTaskAccess, visibleTasks } from '../services/task-access.js';
import { notifyTask, triageDecision } from '../services/task-workflow.js';

const INLINE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);

export default function taskRoutes(ctx, { authenticate, requireRole }) {
  const { db, cfg } = ctx;
  const r = Router();
  r.use(authenticate);

  fs.mkdirSync(cfg.uploadDir, { recursive: true });
  const upload = multer({
    storage: multer.diskStorage({
      destination: cfg.uploadDir,
      filename: (req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname).slice(0, 10).replace(/[^.\w]/g, '')),
    }),
    limits: { fileSize: cfg.maxUploadMb * 1024 * 1024, files: 10 },
  });
  const staff = requireRole('admin', 'manager', 'employee');
  const lead = requireRole('admin', 'manager');

  r.get('/', wrap(async (req, res) => res.json(await listTasks(db, req.user, req.query))));
  r.get('/triage', lead, wrap(async (req, res) => res.json(await listTasks(db, req.user, { triage: '1' }))));

  r.post('/', wrap(async (req, res) => {
    const id = await createTask(ctx, req.user, req.body);
    res.status(201).json(await taskDetail(ctx, req.user, id));
  }));

  r.get('/:id', wrap(async (req, res) => {
    const task = await taskDetail(ctx, req.user, req.params.id);
    res.json({ ...task, ai_review_pending: isReviewPending(db, task.id) });
  }));

  r.patch('/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    const before = await getTask(db, id);
    await updateTask(ctx, req.user, id, req.body);
    if (cfg.aiAutoReview && req.body.status === 'done' && before.status !== 'done') {
      reviewTask(ctx, req.user, id, 'completion').catch((e) => console.error('[ai] auto review failed:', e.message));
    }
    res.json(await taskDetail(ctx, req.user, id));
  }));

  r.post('/:id/triage', wrap(async (req, res) => {
    const id = Number(req.params.id);
    await db.transaction(async (trx) => {
      const task = await lockTask(trx, id);
      await assertTaskAccess(trx, req.user, task, true);
      const { state, reason } = triageDecision(task, req.user, req.body.action, req.body.reason);
      if (state === 'accepted' && req.body.assignee_ids?.length) {
        await updateTask({ ...ctx, db: trx }, req.user, id, { assignee_ids: req.body.assignee_ids });
      }
      const now = nowIso();
      await trx('tasks').where({ id }).update({
        triage_state: state, updated_at: now, ...(state === 'waiting' ? { triage_waiting_at: now } : {}),
      });
      await logActivity(trx, id, req.user.id, 'triage', { state, reason });
      const recipients = state === 'waiting'
        ? await trx('users').whereIn('role', ['admin', 'manager']).where({ active: true }).pluck('id')
        : [task.reporter_id];
      await notifyTask(trx, task, state === 'waiting' ? 'resubmitted' : state, recipients, req.user.id);
    });
    res.json(await taskDetail(ctx, req.user, id));
  }));

  r.get('/:id/mentions', wrap(async (req, res) => {
    const task = await getTask(db, req.params.id);
    await assertTaskAccess(db, req.user, task, true);
    const participants = (await taskAssigneeIds(db, [task])).get(task.id);
    const people = await db('users').where({ active: true }).whereNot('id', req.user.id)
      .where((q) => q.whereIn('id', [task.reporter_id, ...participants])
        .orWhereIn('role', ['admin', 'manager'])
        .orWhereIn('department_id', db('users').whereIn('id', [task.reporter_id, ...participants]).whereNotNull('department_id').select('department_id')))
      .select('id', 'name', 'email', 'role', 'department_id').orderBy('name');
    res.json(people.filter((u) => u.role !== 'requester' || u.id === task.reporter_id)
      .map(({ id, name, email }) => ({ id, name, ...(req.user.role !== 'requester' ? { email } : {}) })));
  }));

  // ---- комментарии ----
  r.post('/:id/comments', wrap(async (req, res) => {
    const body = String(req.body.body || '').trim();
    if (!body) throw bad('Пустой комментарий');
    const id = Number(req.params.id);
    await db.transaction(async (trx) => {
      const task = await lockTask(trx, id);
      await assertTaskAccess(trx, req.user, task, true);
      const assignees = (await taskAssigneeIds(trx, [task])).get(id);
      const recipients = [task.reporter_id, ...assignees];
      const ids = Array.isArray(req.body.mentions) ? req.body.mentions.slice(0, 15).filter(Number.isInteger) : [];
      const emails = [...body.slice(0, 20000).matchAll(/(?:^|\s)@([a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,})\b/gi)]
        .slice(0, 15).map((m) => m[1].toLowerCase());
      const people = await trx('users').where({ active: true })
        .where((w) => w.whereIn('id', ids).orWhereIn('email', emails));
      const mentions = [];
      for (const person of people) {
        if (await visibleTasks(trx, person).where('tasks.id', id).first('tasks.id')) mentions.push(person.id);
      }
      await insert(trx, 'comments', { task_id: id, user_id: req.user.id, body: body.slice(0, 20000), created_at: nowIso() });
      await trx('tasks').where({ id }).update({ updated_at: nowIso() });
      await logActivity(trx, id, req.user.id, 'comment', { mentions });
      await notifyTask(trx, task, 'mentioned', mentions, req.user.id);
      await notifyTask(trx, task, 'comment', recipients.filter((person) => !mentions.includes(person)), req.user.id);
    });
    res.status(201).json(await taskDetail(ctx, req.user, id));
  }));

  r.delete('/:id/comments/:cid', wrap(async (req, res) => {
    const task = await getTask(db, req.params.id);
    await assertTaskAccess(db, req.user, task, true);
    const c = await db('comments').where({ id: Number(req.params.cid), task_id: task.id }).first();
    if (!c) throw notFound();
    if (c.user_id !== req.user.id && !['admin', 'manager'].includes(req.user.role)) throw forbidden();
    await db('comments').where({ id: c.id }).delete();
    res.json(await taskDetail(ctx, req.user, task.id));
  }));

  // ---- вложения ----
  r.post('/:id/attachments', (req, res, next) => {
    getTask(db, req.params.id)
      .then((t) => assertTaskAccess(db, req.user, t, true)).then(() => next())
      .catch(next);
  }, upload.array('files', 10), wrap(async (req, res) => {
    const task = await getTask(db, req.params.id);
    for (const f of req.files || []) {
      await insert(db, 'attachments', {
        task_id: task.id, user_id: req.user.id,
        filename: Buffer.from(f.originalname, 'latin1').toString('utf8').slice(0, 400),
        stored_name: f.filename, mime: f.mimetype, size: f.size, created_at: nowIso(),
      });
    }
    await logActivity(db, task.id, req.user.id, 'attachment', { count: (req.files || []).length });
    res.status(201).json(await taskDetail(ctx, req.user, task.id));
  }));

  r.delete('/:id/attachments/:aid', wrap(async (req, res) => {
    const task = await getTask(db, req.params.id);
    await assertTaskAccess(db, req.user, task, true);
    const a = await db('attachments').where({ id: Number(req.params.aid), task_id: task.id }).first();
    if (!a) throw notFound();
    if (a.user_id !== req.user.id && !['admin', 'manager'].includes(req.user.role)) throw forbidden();
    await db('attachments').where({ id: a.id }).delete();
    fs.rm(path.join(cfg.uploadDir, a.stored_name), () => {});
    res.json(await taskDetail(ctx, req.user, task.id));
  }));

  // ---- связи ----
  r.post('/:id/links', staff, wrap(async (req, res) => {
    const task = await getTask(db, req.params.id);
    await assertTaskAccess(db, req.user, task, true);
    const toId = toInt(req.body.to_id, 'номер задачи');
    const type = oneOf(req.body.type, LINK_TYPES, 'тип связи');
    if (toId === task.id) throw bad('Нельзя связать задачу с самой собой');
    await assertTaskAccess(db, req.user, await getTask(db, toId));
    const dup = await db('task_links').where((w) =>
      w.where({ from_id: task.id, to_id: toId }).orWhere({ from_id: toId, to_id: task.id })).first();
    if (dup) throw new HttpError(409, 'Эти задачи уже связаны');
    await insert(db, 'task_links', { from_id: task.id, to_id: toId, type, created_at: nowIso() });
    await logActivity(db, task.id, req.user.id, 'link', { to: toId, type });
    res.status(201).json(await taskDetail(ctx, req.user, task.id));
  }));

  r.delete('/:id/links/:lid', staff, wrap(async (req, res) => {
    const task = await getTask(db, req.params.id);
    await assertTaskAccess(db, req.user, task, true);
    await db('task_links').where({ id: Number(req.params.lid) }).where((w) => w.where('from_id', task.id).orWhere('to_id', task.id)).delete();
    res.json(await taskDetail(ctx, req.user, task.id));
  }));

  // ---- слияние дубликатов ----
  r.post('/:id/merge', lead, wrap(async (req, res) => {
    const targetId = toInt(req.body.target_id, 'номер целевой задачи');
    await mergeTasks(ctx, req.user, Number(req.params.id), targetId);
    res.json(await taskDetail(ctx, req.user, targetId));
  }));

  // ---- ИИ ----
  r.post('/:id/ai-review', wrap(async (req, res) => {
    await assertTaskAccess(db, req.user, await getTask(db, req.params.id), true);
    const out = await reviewTask(ctx, req.user, Number(req.params.id));
    const visible = out.similar.length
      ? new Set(await visibleTasks(db, req.user).whereIn('tasks.id', out.similar.map((row) => row.id)).pluck('tasks.id'))
      : new Set();
    res.json({ review: { ...out, similar: out.similar.filter((row) => visible.has(row.id)) },
      task: await taskDetail(ctx, req.user, Number(req.params.id)) });
  }));

  r.post('/:id/ai-review/apply', staff, wrap(async (req, res) => {
    const id = toInt(req.params.id, 'номер задачи');
    const reviewId = req.body?.review_id === undefined ? undefined : toInt(req.body.review_id, 'номер заключения');
    await applyTaskReview(ctx, req.user, id, reviewId);
    res.json(await taskDetail(ctx, req.user, id));
  }));

  // ---- скачивание вложения (отдельный роутер подключается без префикса задачи) ----
  const files = Router();
  files.use(authenticate);
  files.get('/:aid/download', wrap(async (req, res) => {
    const a = await db('attachments').where({ id: Number(req.params.aid) }).first();
    if (!a) throw notFound();
    await assertTaskAccess(db, req.user, await getTask(db, a.task_id));
    const file = path.join(cfg.uploadDir, a.stored_name);
    if (!fs.existsSync(file)) throw notFound('Файл не найден на диске');
    const inline = INLINE_MIME.has(a.mime);
    res.setHeader('Content-Type', inline ? a.mime : 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
    fs.createReadStream(file).pipe(res);
  }));

  return { tasks: r, files };
}
