import { insert, nowIso, bad, HttpError } from '../util.js';
import { CLOSED_STATUSES } from '../constants.js';
import { canChangeTaskStatus, entrySeconds, getTask, lockTask, logActivity, taskAssigneeIds, updateTask } from './tasks.js';
import { assertTaskAccess } from './task-access.js';

/** Закрывает запись таймера; «забытые» таймеры обрезаются по лимиту. */
export async function stopEntry(ctx, entry, note = '') {
  const { db, cfg } = ctx;
  const started = Date.parse(entry.started_at);
  const cap = cfg.maxTimerHours * 3600;
  let secs = Math.max(0, Math.round((Date.now() - started) / 1000));
  let ended = nowIso();
  let finalNote = [entry.note, note].filter(Boolean).join(' · ');
  if (secs > cap) {
    secs = cap;
    ended = new Date(started + cap * 1000).toISOString();
    finalNote = [finalNote, `таймер обрезан до ${cfg.maxTimerHours} ч (забытый таймер)`].filter(Boolean).join(' · ');
  }
  await db('time_entries').where({ id: entry.id }).update({ ended_at: ended, seconds: secs, note: finalNote });
  return secs;
}

export async function stopTaskTimers(ctx, taskId) {
  const running = await ctx.db('time_entries').where({ task_id: taskId }).whereNull('ended_at');
  for (const e of running) await stopEntry(ctx, e, 'остановлен при закрытии задачи');
}

export async function activeEntry(ctx, userId) {
  const e = await ctx.db('time_entries').where({ user_id: userId }).whereNull('ended_at').first();
  if (!e) return null;
  const task = await ctx.db('tasks').where({ id: e.task_id }).select('id', 'title', 'status').first();
  return { ...e, seconds: entrySeconds(e), task };
}

export async function startTimer(ctx, user, taskId) {
  return ctx.db.transaction(async (db) => {
    const timerCtx = { ...ctx, db };
    await db('users').where({ id: user.id }).forUpdate().first();
    const task = await lockTask(db, taskId);
    await assertTaskAccess(db, user, task, true);
    if (CLOSED_STATUSES.includes(task.status)) throw new HttpError(409, 'Задача закрыта — таймер запустить нельзя');
    const running = await db('time_entries').where({ user_id: user.id }).whereNull('ended_at');
    for (const e of running) await stopEntry(timerCtx, e, e.task_id === task.id ? '' : 'переключение на другую задачу');
    const id = await insert(db, 'time_entries', {
      task_id: task.id, user_id: user.id, started_at: nowIso(), source: 'timer', note: '', created_at: nowIso(),
    });
    const assignees = (await taskAssigneeIds(db, [task])).get(task.id);
    if (['new', 'todo', 'review'].includes(task.status) && canChangeTaskStatus(user, assignees)) {
      await updateTask(timerCtx, user, task.id, { status: 'in_progress' });
    }
    await logActivity(db, task.id, user.id, 'time', { action: 'start' });
    return id;
  });
}

export async function stopTimer(ctx, user, note = '') {
  const { db } = ctx;
  const e = await db('time_entries').where({ user_id: user.id }).whereNull('ended_at').first();
  if (!e) throw bad('Активного таймера нет');
  const secs = await stopEntry(ctx, e, String(note).slice(0, 500));
  await logActivity(db, e.task_id, user.id, 'time', { action: 'stop', seconds: secs });
  return { task_id: e.task_id, seconds: secs };
}

export async function addManualEntry(ctx, user, taskId, { minutes, date, note, user_id }) {
  const { db } = ctx;
  await assertTaskAccess(db, user, await getTask(db, taskId), true);
  const mins = Number(minutes);
  if (!(mins > 0 && mins <= 24 * 60)) throw bad('Время: от 1 минуты до 24 часов');
  const owner = user_id && ['admin', 'manager'].includes(user.role) ? Number(user_id) : user.id;
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : nowIso().slice(0, 10);
  if (day > nowIso().slice(0, 10)) throw bad('Нельзя списывать время на будущую дату');
  const start = new Date(`${day}T09:00:00.000Z`);
  const secs = Math.round(mins * 60);
  const id = await insert(db, 'time_entries', {
    task_id: Number(taskId), user_id: owner,
    started_at: start.toISOString(), ended_at: new Date(start.getTime() + secs * 1000).toISOString(),
    seconds: secs, source: 'manual', note: String(note || '').slice(0, 500), created_at: nowIso(),
  });
  await logActivity(db, Number(taskId), user.id, 'time', { action: 'manual', seconds: secs, for: owner });
  return id;
}

export async function sweepStale(ctx) {
  const limit = new Date(Date.now() - ctx.cfg.maxTimerHours * 3600 * 1000).toISOString();
  const stale = await ctx.db('time_entries').whereNull('ended_at').where('started_at', '<', limit);
  for (const e of stale) await stopEntry(ctx, e);
  return stale.length;
}
