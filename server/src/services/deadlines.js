import { OPEN_STATUSES } from '../constants.js';
import { bad, nowIso } from '../util.js';
import { getSetting, putSetting } from './settings.js';
import { writeUnique } from '../db-writes.js';

const DEFAULTS = {
  warning_days: 2,
  notify_soon: true,
  notify_overdue: true,
  show_global_banner: true,
  show_task_warnings: true,
};
const FLAGS = ['notify_soon', 'notify_overdue', 'show_global_banner', 'show_task_warnings'];
const localDate = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' });

export const deadlineToday = (date = new Date()) => localDate.format(date);

export async function loadDeadlineSettings(db) {
  return { ...DEFAULTS, ...await getSetting(db, 'deadlines', {}) };
}

export async function saveDeadlineSettings(db, input, userId) {
  if (!Number.isInteger(input?.warning_days) || input.warning_days < 0 || input.warning_days > 90) {
    throw bad('Укажите целое число дней от 0 до 90');
  }
  if (FLAGS.some((key) => typeof input[key] !== 'boolean')) throw bad('Проверьте настройки предупреждений');
  const settings = { warning_days: input.warning_days };
  for (const key of FLAGS) settings[key] = input[key];
  await putSetting(db, 'deadlines', settings, userId);
  return settings;
}

export async function deadlineWindow(db) {
  const settings = await loadDeadlineSettings(db);
  const end = new Date();
  const today = deadlineToday(end);
  end.setDate(end.getDate() + settings.warning_days);
  return { settings, today, through: deadlineToday(end) };
}

export function filterDeadlines(query, { today, through }, state) {
  query.whereIn('tasks.status', OPEN_STATUSES)
    .where((w) => w.whereNull('tasks.triage_state').orWhereNot('tasks.triage_state', 'rejected'));
  if (state === 'overdue') return query.where('tasks.due_date', '<', today);
  if (state === 'soon') return query.whereBetween('tasks.due_date', [today, through]);
  return query.where('tasks.due_date', '<=', through);
}

export async function remindDeadlines(db, user = null, period = null) {
  period ??= await deadlineWindow(db);
  const { settings, today } = period;
  const counts = { soon: 0, overdue: 0 };
  if (!settings.notify_soon && !settings.notify_overdue && !(user && settings.show_global_banner)) return counts;

  const authors = db('tasks').select('id as task_id', 'reporter_id as user_id').whereNotNull('reporter_id');
  const assignees = db('task_assignees').select('task_id', 'user_id');
  if (user) {
    authors.where('reporter_id', user.id);
    assignees.where('user_id', user.id);
  }
  const participants = authors.union(assignees).as('participants');
  const query = filterDeadlines(db('tasks'), period)
    .join(participants, 'participants.task_id', 'tasks.id')
    .join('users', 'users.id', 'participants.user_id').where('users.active', true)
    .select('tasks.id', 'tasks.due_date', 'participants.user_id');
  if (!(user && settings.show_global_banner)) {
    if (!settings.notify_soon) query.where('tasks.due_date', '<', today);
    if (!settings.notify_overdue) query.where('tasks.due_date', '>=', today);
  }

  const created_at = nowIso();
  const notifications = [];
  for (const task of await query) {
    const overdue = task.due_date < today;
    counts[overdue ? 'overdue' : 'soon'] += 1;
    if (overdue ? !settings.notify_overdue : !settings.notify_soon) continue;
    const prefix = overdue ? 'overdue' : 'due';
    notifications.push({
      user_id: task.user_id, task_id: task.id, kind: overdue ? 'deadline_overdue' : 'deadline', created_at,
      dedupe_key: `${prefix}:${task.id}:${task.user_id}:${task.due_date}`,
    });
  }
  for (let i = 0; i < notifications.length; i += 150) {
    await writeUnique(db, 'notifications', notifications.slice(i, i + 150), ['dedupe_key']);
  }
  return counts;
}
