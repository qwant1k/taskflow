import { Router } from 'express';
import { bad, HttpError, nowIso, toInt, wrap } from '../util.js';
import { notificationFeed, writeTemplate } from '../services/task-workflow.js';
import { loadDeadlineSettings, saveDeadlineSettings } from '../services/deadlines.js';
import { writeUnique } from '../db-writes.js';

export default function workspaceRoutes({ db }, { authenticate, requireRole }) {
  const r = Router();
  r.use(authenticate);
  r.get('/deadline-settings', requireRole('admin'), wrap(async (_req, res) => res.json(await loadDeadlineSettings(db))));
  r.put('/deadline-settings', requireRole('admin'), wrap(async (req, res) => {
    res.json(await saveDeadlineSettings(db, req.body, req.user.id));
  }));
  r.get('/notifications', wrap(async (req, res) => res.json(await notificationFeed(db, req.user))));
  r.patch('/notifications', wrap(async (req, res) => {
    const q = db('notifications').where({ user_id: req.user.id }).whereNull('read_at');
    if (req.body.id !== undefined) q.where('id', toInt(req.body.id, 'уведомление'));
    await q.update({ read_at: nowIso() });
    res.json({ ok: true });
  }));
  r.get('/views', wrap(async (req, res) => res.json(await db('task_views').where({ user_id: req.user.id }).orderBy('id'))));
  r.post('/views', wrap(async (req, res) => {
    const { path, query } = req.body;
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    if (!['/board', '/tasks'].includes(path) || !name || name.length > 100 || typeof query !== 'string' || query.length > 2000) {
      throw bad('Проверьте название и параметры вида');
    }
    const [row] = await writeUnique(db, 'task_views', { user_id: req.user.id, path, query, name },
      ['user_id', 'name', 'path'], { update: ['query'], returning: '*' });
    res.status(201).json(row);
  }));
  r.delete('/views/:id', wrap(async (req, res) => {
    const count = await db('task_views').where({ user_id: req.user.id, id: toInt(req.params.id, 'вид') }).delete();
    if (!count) throw new HttpError(404, 'Вид не найден');
    res.json({ ok: true });
  }));
  r.put('/templates/:type', requireRole('admin'), wrap(async (req, res) => {
    res.json(await writeTemplate(db, req.params.type, req.body.fields));
  }));
  return r;
}
