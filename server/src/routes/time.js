import { Router } from 'express';
import { wrap, toInt, notFound, forbidden } from '../util.js';
import { startTimer, stopTimer, activeEntry, addManualEntry } from '../services/time.js';
import { taskDetail } from '../services/tasks.js';

export default function timeRoutes(ctx, { authenticate, requireRole }) {
  const { db } = ctx;
  const r = Router();
  r.use(authenticate, requireRole('admin', 'manager', 'employee'));

  r.get('/active', wrap(async (req, res) => res.json(await activeEntry(ctx, req.user.id))));

  r.post('/start', wrap(async (req, res) => {
    await startTimer(ctx, req.user, toInt(req.body.task_id, 'номер задачи'));
    res.json(await activeEntry(ctx, req.user.id));
  }));

  r.post('/stop', wrap(async (req, res) => res.json(await stopTimer(ctx, req.user, req.body.note))));

  r.post('/manual', wrap(async (req, res) => {
    const taskId = toInt(req.body.task_id, 'номер задачи');
    await addManualEntry(ctx, req.user, taskId, req.body);
    res.status(201).json(await taskDetail(ctx, req.user, taskId));
  }));

  r.delete('/:id', wrap(async (req, res) => {
    const e = await db('time_entries').where({ id: Number(req.params.id) }).first();
    if (!e) throw notFound();
    if (e.user_id !== req.user.id && !['admin', 'manager'].includes(req.user.role)) throw forbidden();
    await db('time_entries').where({ id: e.id }).delete();
    res.json({ ok: true });
  }));

  return r;
}
