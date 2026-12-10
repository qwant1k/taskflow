import { bad, HttpError, nowIso, parseJson } from '../util.js';
import { visibleTasks } from './task-access.js';
import { deadlineWindow, remindDeadlines } from './deadlines.js';
import { writeUnique } from '../db-writes.js';
import { idList } from '../db-ids.js';

export async function templateFields(db, type) {
  const row = await db('task_templates').where({ type }).first();
  return parseJson(row?.fields, []);
}

export function validateTemplateValues(fields, values = {}) {
  const result = {};
  for (const { id, label, required } of fields) {
    const v = typeof values?.[id] === 'string' ? values[id].trim() : '';
    if (required && !v) throw bad(`Заполните поле «${label}»`);
    result[id] = v.slice(0, 5000);
  }
  return result;
}

export async function writeTemplate(db, type, fields) {
  if (!await db('directory_entries').where({ kind: 'task_type', code: type }).first()) throw bad('Тип задачи не найден');
  if (!Array.isArray(fields) || fields.length > 12) throw bad('В шаблоне может быть до 12 полей');
  const ids = new Set();
  const clean = fields.map((field) => {
    const label = typeof field?.label === 'string' ? field.label.trim() : '';
    const id = field?.id;
    if (!label || label.length > 100 || typeof id !== 'string' || !/^[a-z0-9_-]{1,48}$/.test(id)
      || ['constructor', 'prototype', '__proto__'].includes(id) || ids.has(id)) throw bad('Проверьте названия и ключи полей шаблона');
    ids.add(id);
    return { id, label, required: field.required === true };
  });
  await writeUnique(db, 'task_templates', { type, fields: JSON.stringify(clean) }, ['type'], { update: ['fields'] });
  return clean;
}

export async function notifyTask(db, task, kind, users, actorId = null) {
  const ids = [...new Set(users.filter((id) => id && id !== actorId))];
  if (!ids.length) return;
  const active = await db('users').whereIn('id', idList(db, ids)).where({ active: true }).pluck('id');
  if (!active.length) return;
  await db.batchInsert('notifications', active.map((user_id) =>
    ({ user_id, task_id: task.id, kind, actor_id: actorId, created_at: nowIso() })), 100).transacting(db);
}

export async function notificationFeed(db, user) {
  const window = await deadlineWindow(db);
  const counts = await remindDeadlines(db, user, window);
  const scope = visibleTasks(db, user).select('tasks.id');
  const base = db('notifications').where('notifications.user_id', user.id).whereIn('notifications.task_id', scope);
  const [items, count] = await Promise.all([
    base.clone().join('tasks', 'tasks.id', 'notifications.task_id')
      .leftJoin('users', 'users.id', 'notifications.actor_id')
      .select('notifications.*', 'tasks.title', 'users.name as actor_name').orderBy('notifications.id', 'desc').limit(40),
    base.clone().whereNull('notifications.read_at').count({ count: '*' }).first(),
  ]);
  return { items, unread: Number(count.count), deadlines: { ...window, counts } };
}

export function triageDecision(task, user, action, input) {
  const reason = typeof input === 'string' ? input.trim().slice(0, 2000) : '';
  if (task.type !== 'request') throw bad('Разбор доступен для заявок');
  if (action === 'resubmit' && task.reporter_id === user.id && task.triage_state === 'clarification') return { state: 'waiting', reason };
  if (!['admin', 'manager'].includes(user.role)) throw new HttpError(403, 'Разбор заявок доступен руководителю и администратору');
  if (!['waiting', 'clarification'].includes(task.triage_state)) throw new HttpError(409, 'Заявка уже разобрана');
  const state = { accept: 'accepted', clarify: 'clarification', reject: 'rejected' }[action];
  if (!state || typeof state !== 'string') throw bad('Некорректное действие');
  if (state !== 'accepted' && !reason) throw bad('Укажите причину или вопросы заказчику');
  return { state, reason };
}
