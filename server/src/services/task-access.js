import { forbidden } from '../util.js';

const coordination = (user) => ['admin', 'manager'].includes(user.role);
const assigned = (db, user) => db('task_assignees').where({ user_id: user.id }).select('task_id');

export function departmentTasks(db, user, query = db('tasks')) {
  if (!user.department_id) return query.whereRaw('1 = 0');
  const peers = db('users').where({ department_id: user.department_id }).select('id');
  return query.where((scope) => scope.whereIn('tasks.reporter_id', peers)
    .orWhereIn('tasks.id', db('task_assignees').whereIn('user_id', peers.clone()).select('task_id')));
}

export function visibleTasks(db, user, query = db('tasks')) {
  if (coordination(user)) return query;
  return query.where((scope) => {
    scope.where('tasks.reporter_id', user.id);
    if (user.role === 'requester') return;
    scope.orWhereIn('tasks.id', assigned(db, user));
    if (user.department_id) {
      scope.orWhereIn('tasks.id', departmentTasks(db, user).select('tasks.id'));
    }
  });
}

export const canEditTask = (user, task, assignees) =>
  coordination(user) || task.reporter_id === user.id || (user.role !== 'requester' && assignees.includes(user.id));

export async function assertTaskAccess(db, user, task, write = false) {
  if (coordination(user) || task.reporter_id === user.id) return;
  if (user.role !== 'requester') {
    const q = write ? db('tasks').whereIn('tasks.id', assigned(db, user)) : visibleTasks(db, user);
    if (await q.where('tasks.id', task.id).first('tasks.id')) return;
  }
  throw forbidden(write ? 'Эта задача доступна только для просмотра' : 'Нет доступа к задаче');
}
