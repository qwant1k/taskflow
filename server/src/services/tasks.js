import {
  STATUSES, PRIORITIES, OPEN_STATUSES, CLOSED_STATUSES,
  PRIORITY_RANK, COMPLEXITY_HOURS,
} from '../constants.js';
import { HttpError, bad, forbidden, notFound, insert, nowIso, oneOf, parseJson, round1 } from '../util.js';
import { registerDepartment, taskDepartmentNames, validateTaskType, withDepartment } from './directories.js';
import { assertTaskAccess, canEditTask, departmentTasks, visibleTasks } from './task-access.js';
import { notifyTask, templateFields, validateTemplateValues } from './task-workflow.js';
import { deadlineToday, deadlineWindow, filterDeadlines } from './deadlines.js';
import { idList } from '../db-ids.js';

export const entrySeconds = (e, now = Date.now()) =>
  e.ended_at ? e.seconds || 0 : Math.max(0, Math.round((now - Date.parse(e.started_at)) / 1000));

/** Вес задачи в расчёте % выполнения: оценка в часах, иначе по сложности. */
export function taskWeight(t) {
  const est = Number(t.estimate_hours);
  if (est > 0) return est;
  return COMPLEXITY_HOURS[t.complexity] ?? COMPLEXITY_HOURS[3];
}

export async function logActivity(db, taskId, userId, action, details = {}) {
  await insert(db, 'activity', {
    task_id: taskId, user_id: userId ?? null, action,
    details: JSON.stringify(details), created_at: nowIso(),
  });
}

export async function getTask(db, id) {
  const t = await withDepartment(db('tasks'), 'tasks', 'requester_department').where('tasks.id', Number(id)).first();
  if (!t) throw notFound('Задача не найдена');
  const { department_name, ...task } = t;
  return { ...task, requester_department: department_name };
}

export const canChangeTaskStatus = (user, assigneeIds) =>
  user.role === 'admin' || (user.role !== 'requester' && assigneeIds.includes(user.id));

function assertCanChangeTaskStatus(user, assigneeIds) {
  if (!canChangeTaskStatus(user, assigneeIds)) {
    throw forbidden('Статус могут менять администратор и назначенные исполнители');
  }
}

export async function lockTask(db, id) {
  const task = await db('tasks').where({ id: Number(id) }).forUpdate().first();
  if (!task) throw notFound('Задача не найдена');
  return task;
}

export const assignedTasks = (db, userId) => db('task_assignees').where({ user_id: userId }).select('task_id');

export async function taskAssigneeIds(db, tasks) {
  const ids = new Map(tasks.map((t) => [t.id, []]));
  if (!tasks.length) return ids;
  const rows = await db('task_assignees').whereIn('task_id', idList(db, [...ids.keys()])).orderBy('user_id');
  for (const { task_id, user_id } of rows) ids.get(task_id).push(user_id);
  for (const t of tasks) {
    const people = ids.get(t.id);
    const primary = people.indexOf(t.assignee_id);
    if (primary > 0) people.unshift(...people.splice(primary, 1));
  }
  return ids;
}

/** Добавляет к задачам имена, затраченное время, подзадачи и вердикт ИИ. */
export async function enrichTasks(db, rows) {
  if (!rows.length) return [];
  const ids = idList(db, rows.map((r) => r.id));
  const appliedIds = [...new Set(rows.map((r) => r.applied_ai_review_id).filter(Boolean))];
  const [users, plans, entries, children, reviews, assignees, departments, blocked, appliedReviews] = await Promise.all([
    db('users').select('id', 'name'),
    db('plan_items').select('id', 'title'),
    db('time_entries').whereIn('task_id', ids).select('task_id', 'seconds', 'started_at', 'ended_at', 'user_id'),
    db('tasks').whereIn('parent_id', ids).select('id', 'parent_id', 'status'),
    db('ai_reviews').whereIn('task_id', ids).select('id', 'task_id', 'verdict').orderBy('id'),
    taskAssigneeIds(db, rows),
    taskDepartmentNames(db, rows),
    db('task_links').where({ type: 'blocks' }).whereIn('to_id', ids).whereIn('from_id', openBlockers(db)).distinct('to_id'),
    appliedIds.length ? db('ai_reviews').whereIn('id', idList(db, appliedIds))
      .select('id', 'task_id', 'complexity', 'hours_low', 'hours_high', 'logged_hours', 'verdict', 'created_at') : [],
  ]);
  const uname = new Map(users.map((u) => [u.id, u.name]));
  const ptitle = new Map(plans.map((p) => [p.id, p.title]));
  const logged = new Map();
  const running = new Map();
  const now = Date.now();
  for (const e of entries) {
    logged.set(e.task_id, (logged.get(e.task_id) || 0) + entrySeconds(e, now));
    if (!e.ended_at) running.set(e.task_id, [...(running.get(e.task_id) || []), e.user_id]);
  }
  const subs = new Map();
  for (const c of children) {
    const s = subs.get(c.parent_id) || { total: 0, done: 0 };
    if (c.status !== 'cancelled') s.total += 1;
    if (c.status === 'done') s.done += 1;
    subs.set(c.parent_id, s);
  }
  const verdict = new Map(reviews.map((r) => [r.task_id, r.verdict]));
  const appliedByTask = new Map(appliedReviews.map((review) => [review.task_id, review]));
  const blockedIds = new Set(blocked.map((link) => link.to_id));
  return rows.map((t) => ({
    ...t,
    requester_department: departments.get(t.department_id) ?? t.requester_department,
    assignee_ids: assignees.get(t.id),
    assignees: assignees.get(t.id).map((id) => ({ id, name: uname.get(id) || '—' })),
    assignee_name: uname.get(t.assignee_id) || null,
    reporter_name: uname.get(t.reporter_id) || null,
    plan_title: ptitle.get(t.plan_item_id) || null,
    logged_seconds: logged.get(t.id) || 0,
    timer_users: running.get(t.id) || [],
    subtasks: subs.get(t.id) || { total: 0, done: 0 },
    ai_verdict: verdict.get(t.id) || null,
    applied_ai_review: appliedByTask.get(t.id) || null,
    blocked: OPEN_STATUSES.includes(t.status) && blockedIds.has(t.id),
  }));
}

export function sortTasks(rows) {
  return rows.sort((a, b) => {
    const p = (PRIORITY_RANK[b.priority] ?? 1) - (PRIORITY_RANK[a.priority] ?? 1);
    if (p) return p;
    const da = a.due_date || '9999-99-99';
    const dbb = b.due_date || '9999-99-99';
    if (da !== dbb) return da < dbb ? -1 : 1;
    return b.id - a.id;
  });
}

function openBlockers(db) {
  return db('tasks').whereIn('status', OPEN_STATUSES)
    .where((w) => w.whereNull('triage_state').orWhereNot('triage_state', 'rejected')).select('id');
}

export async function listTasks(db, user, q = {}) {
  const qb = visibleTasks(db, user);
  if (q.status) qb.whereIn('status', String(q.status).split(','));
  if (q.assignee === 'none') qb.whereNull('assignee_id');
  else if (/^\d{1,9}$/.test(q.assignee || '')) qb.whereIn('id', assignedTasks(db, Number(q.assignee)));
  if (q.mine === '1') qb.where((w) => w.where('reporter_id', user.id).orWhereIn('id', assignedTasks(db, user.id)));
  if (q.colleagues === '1') {
    departmentTasks(db, user, qb).where((w) => w.whereNull('reporter_id').orWhereNot('reporter_id', user.id))
      .whereNotIn('id', assignedTasks(db, user.id));
  }
  if (q.reported === '1') qb.where('reporter_id', user.id);
  if (q.triage === '1') qb.where({ type: 'request' }).whereIn('triage_state', ['waiting', 'clarification']).whereIn('status', OPEN_STATUSES);
  if (q.overdue === '1') filterDeadlines(qb, { today: deadlineToday() }, 'overdue');
  else if (q.due_soon === '1') filterDeadlines(qb, await deadlineWindow(db), 'soon');
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.due_from || '')) qb.where('due_date', '>=', q.due_from);
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.due_to || '')) qb.where('due_date', '<=', q.due_to);
  if (q.blocked === '1') {
    qb.whereIn('id', db('task_links').where({ type: 'blocks' }).whereIn('from_id', openBlockers(db)).select('to_id'))
      .whereIn('status', OPEN_STATUSES);
  }
  if (q.plan === 'none') qb.whereNull('plan_item_id');
  else if (/^\d{1,9}$/.test(q.plan || '')) qb.where('plan_item_id', Number(q.plan));
  if (q.type) qb.where('type', q.type);
  if (q.department) qb.where((w) => {
    w.whereIn('department_id', db('directory_entries').where({ kind: 'department', name: q.department }).select('id'))
      .orWhere((legacy) => legacy.whereNull('department_id').where('requester_department', q.department));
  });
  if (q.parent === 'none') qb.whereNull('parent_id');
  else if (q.parent) qb.where('parent_id', Number(q.parent));
  if (q.open === '1') qb.whereIn('status', OPEN_STATUSES)
    .where((w) => w.whereNull('triage_state').orWhereNot('triage_state', 'rejected'));
  if (q.board === '1') {
    if (q.team === '1') departmentTasks(db, user, qb);
    else {
      qb.where((w) => w.where('reporter_id', user.id)
        .orWhereIn('id', assignedTasks(db, user.id))
        .orWhereIn('id', departmentTasks(db, user).select('id')));
    }
    qb.where((w) => w.whereNull('triage_state').orWhereNot('triage_state', 'rejected'));
    const days = Number(q.doneDays || 14);
    const since = new Date(Date.now() - days * 86400000).toISOString();
    qb.where((w) => w.whereIn('status', OPEN_STATUSES).orWhere((x) => x.where('status', 'done').where('closed_at', '>=', since)));
  }
  if (q.q) {
    const dialect = db.client.config.client;
    const special = dialect === 'mssql' ? /[!%_\[]/g : /[!%_]/g;
    const like = `%${String(q.q).toLowerCase().replaceAll('ё', 'е').replace(special, '!$&')}%`;
    const asId = Number(String(q.q).replace('#', ''));
    const fold = {
      pg: "replace(lower(??), 'ё', 'е')",
      mssql: "replace(lower(?? COLLATE Latin1_General_100_CI_AS_SC), N'ё', N'е') COLLATE Latin1_General_100_BIN2",
    }[dialect] || 'taskflow_fold(??)';
    qb.where((w) => {
      w.whereRaw(`${fold} like ? escape '!'`, ['title', like]).orWhereRaw(`${fold} like ? escape '!'`, ['description', like]);
      if (Number.isInteger(asId) && asId > 0) w.orWhere('id', asId);
    });
  }
  const rows = await qb.orderBy('id', 'desc').limit(Math.max(1, Math.min(Math.trunc(Number(q.limit)) || 1000, 5000)));
  return sortTasks(await enrichTasks(db, rows)).map((t) => ({ ...t, can_edit: canEditTask(user, t, t.assignee_ids) }));
}

// ---------- валидация полей ----------
const nullableId = (v) => (v === null || v === '' || v === undefined ? null : Number(v));
const dateRe = /^\d{4}-\d{2}-\d{2}$/;

function normalizeAssignees(input) {
  const values = Object.hasOwn(input, 'assignee_ids') ? input.assignee_ids
    : [nullableId(input.assignee_id)].filter((v) => v !== null);
  if (!Array.isArray(values) || values.some((v) => (
    !['number', 'string'].includes(typeof v) || !Number.isSafeInteger(Number(v)) || Number(v) < 1 || Number(v) > 2147483647
  ))) throw bad('Укажите корректных исполнителей');
  const [first, ...others] = [...new Set(values.map(Number))];
  return first === undefined ? [] : [first, ...others.sort((a, b) => a - b)];
}

async function validateAssignees(db, ids) {
  if (!ids.length) return;
  const active = await db('users').whereIn('id', idList(db, ids)).where({ active: true }).whereNot('role', 'requester').select('id');
  if (active.length !== ids.length) throw bad('Исполнитель не найден или недоступен');
}

async function saveAssignees(db, taskId, ids) {
  await db('task_assignees').where({ task_id: taskId }).delete();
  if (ids.length) await db.batchInsert('task_assignees', ids.map((user_id) => ({ task_id: taskId, user_id })), 200).transacting(db);
}

const FIELD_RULES = {
  title: (v) => {
    const s = String(v ?? '').trim();
    if (s.length < 1 || s.length > 300) throw bad('Название: от 1 до 300 символов');
    return s;
  },
  description: (v) => String(v ?? '').slice(0, 50000),
  work_result: (v) => String(v ?? '').trim().slice(0, 12000),
  type: (v) => v,
  priority: (v) => oneOf(v, PRIORITIES, 'приоритет'),
  status: (v) => oneOf(v, STATUSES, 'статус'),
  plan_item_id: nullableId,
  parent_id: nullableId,
  estimate_hours: (v) => {
    if (v === null || v === '' || v === undefined) return null;
    const n = Number(v);
    if (!(n >= 0 && n <= 1000)) throw bad('Оценка: число часов от 0 до 1000');
    return n;
  },
  complexity: (v) => {
    if (v === null || v === '' || v === undefined) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 5) throw bad('Сложность: от 1 до 5');
    return n;
  },
  due_date: (v) => {
    if (v === null || v === '' || v === undefined) return null;
    if (!dateRe.test(v)) throw bad('Срок: формат ГГГГ-ММ-ДД');
    return v;
  },
  requester_department: (v) => String(v ?? '').trim().slice(0, 200),
};

async function descendants(db, id) {
  const out = [];
  let frontier = [id];
  for (let depth = 0; depth < 10 && frontier.length; depth++) {
    const rows = await db('tasks').whereIn('parent_id', idList(db, frontier)).select('id');
    frontier = rows.map((r) => r.id);
    out.push(...frontier);
  }
  return out;
}

async function assertParentOk(db, id, parentId) {
  if (parentId === null) return;
  if (parentId === id) throw bad('Задача не может быть подзадачей самой себя');
  const parent = await db('tasks').where({ id: parentId }).first();
  if (!parent) throw bad('Родительская задача не найдена');
  let cur = parent;
  for (let i = 0; i < 10 && cur; i++) {
    if (cur.id === id) throw bad('Циклическая вложенность задач');
    cur = cur.parent_id ? await db('tasks').where({ id: cur.parent_id }).first() : null;
  }
}

// ---------- создание ----------
export async function createTask(ctx, user, input, { useTemplate = true } = {}) {
  const { db } = ctx;
  const isRequester = user.role === 'requester';
  const assignees = isRequester ? [] : responsibleFirst(normalizeAssignees(input), input.primary_assignee_id);
  const title = FIELD_RULES.title(input.title);
  const row = {
    title,
    description: FIELD_RULES.description(input.description),
    type: isRequester ? 'request' : input.type || 'task',
    status: 'new',
    priority: input.priority ? FIELD_RULES.priority(input.priority) : 'normal',
    requester_department: FIELD_RULES.requester_department(input.requester_department || (user.department_name ?? user.department)),
    department_id: input.requester_department ? null : user.department_id ?? null,
    reporter_id: user.id,
    assignee_id: assignees[0] ?? null,
    plan_item_id: null,
    parent_id: null,
    estimate_hours: null,
    complexity: null,
    due_date: input.due_date ? FIELD_RULES.due_date(input.due_date) : null,
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  if (!isRequester) {
    row.status = row.type === 'request' ? 'new' : 'todo';
    row.estimate_hours = FIELD_RULES.estimate_hours(input.estimate_hours);
    row.complexity = FIELD_RULES.complexity(input.complexity);
    if (input.plan_item_id) {
      row.plan_item_id = Number(input.plan_item_id);
      if (!(await db('plan_items').where({ id: row.plan_item_id }).first())) throw bad('Пункт плана не найден');
    }
    if (input.parent_id) {
      const parent = await db('tasks').where({ id: Number(input.parent_id) }).first();
      if (!parent) throw bad('Родительская задача не найдена');
      await assertTaskAccess(db, user, parent, true);
      row.parent_id = parent.id;
      if (!row.plan_item_id) row.plan_item_id = parent.plan_item_id;
      if (!input.requester_department) {
        row.requester_department = parent.requester_department;
        row.department_id = parent.department_id;
      }
    }
  }
  return db.transaction(async (trx) => {
    if (!isRequester) await validateTaskType(trx, row.type);
    if (row.type === 'request') {
      row.triage_state = assignees.includes(user.id) ? 'accepted' : 'waiting';
      row.triage_waiting_at = row.triage_state === 'waiting' ? row.created_at : null;
    }
    const template = input.template_type ? await validateTaskType(trx, input.template_type) : row.type;
    const fields = useTemplate ? await templateFields(trx, template) : [];
    row.template_type = template;
    row.template_fields = JSON.stringify(fields);
    row.form_values = JSON.stringify(validateTemplateValues(fields, input.form_values));
    await validateAssignees(trx, assignees);
    if (!row.department_id) {
      const department = await registerDepartment(trx, row.requester_department);
      row.department_id = department?.id ?? null;
      row.requester_department = department?.name ?? '';
    }
    const id = await insert(trx, 'tasks', row);
    if (assignees.length) await saveAssignees(trx, id, assignees);
    await notifyTask(trx, { id }, 'assigned', assignees, user.id);
    await logActivity(trx, id, user.id, 'created', { title });
    return id;
  });
}

function responsibleFirst(ids, explicit) {
  if (explicit === undefined || explicit === null || explicit === '') return ids;
  const id = Number(explicit);
  if (!ids.includes(id)) throw bad('Ответственный должен быть назначенным исполнителем');
  return [id, ...ids.filter((person) => person !== id).sort((a, b) => a - b)];
}

// ---------- обновление ----------
export async function updateTask(ctx, user, id, patch) {
  return ctx.db.transaction((db) => updateTaskInTransaction({ ...ctx, db }, user, id, patch));
}

export function applyTaskReview(ctx, user, taskId, reviewId) {
  return ctx.db.transaction((db) => updateTaskInTransaction({ ...ctx, db }, user, taskId, {}, { reviewId }));
}

async function updateTaskInTransaction(ctx, user, id, patch, application = null) {
  const { db } = ctx;
  const task = await lockTask(db, id);
  const previousAssignees = (await taskAssigneeIds(db, [task])).get(task.id);
  if (Object.hasOwn(patch, 'status')) assertCanChangeTaskStatus(user, previousAssignees);
  await assertTaskAccess(db, user, task, true);

  const allowed = Object.keys(FIELD_RULES);
  let keys = Object.keys(patch).filter((k) => allowed.includes(k));

  if (user.role === 'requester') {
    if (!['waiting', 'clarification'].includes(task.triage_state) || (task.triage_state === 'waiting' && task.status !== 'new')) {
      throw forbidden('Заявку можно изменить, пока она ждёт разбора или уточнения');
    }
    keys = keys.filter((k) => ['title', 'description', 'due_date'].includes(k));
  }

  const next = {};
  for (const k of keys) next[k] = FIELD_RULES[k](patch[k]);
  if (application) {
    const query = db('ai_reviews').where({ task_id: task.id });
    if (application.reviewId !== undefined) query.where('id', application.reviewId);
    const review = await query.orderBy('id', 'desc').first();
    if (!review) {
      if (application.reviewId !== undefined) throw notFound('Заключение для этой задачи не найдено');
      throw bad('Сначала запросите заключение ИИ');
    }
    if (review.complexity === null || !Number.isFinite(review.hours_low) || !Number.isFinite(review.hours_high)) {
      throw bad('В заключении нет полной оценки');
    }
    next.complexity = FIELD_RULES.complexity(review.complexity);
    next.estimate_hours = round1((review.hours_low + review.hours_high) / 2);
    next.applied_ai_review_id = review.id;
  } else if (task.applied_ai_review_id && ['complexity', 'estimate_hours'].some((key) => key in next && next[key] !== task[key])) {
    next.applied_ai_review_id = null;
  }
  if (Object.hasOwn(patch, 'form_values')) {
    next.form_values = JSON.stringify(validateTemplateValues(parseJson(task.template_fields, []), patch.form_values));
  }
  if ('work_result' in next && !canChangeTaskStatus(user, previousAssignees) && task.reporter_id !== user.id) {
    throw forbidden('Результат работы могут заполнить автор, администратор и исполнители');
  }
  if ('type' in next) next.type = await validateTaskType(db, next.type, task.type);
  if ('requester_department' in next) {
    const department = await registerDepartment(db, next.requester_department);
    next.requester_department = department?.name ?? '';
    next.department_id = department?.id ?? null;
    const currentName = task.department_id
      ? (await taskDepartmentNames(db, [task])).get(task.department_id) : task.requester_department;
    task.requester_department = currentName ?? task.requester_department;
  }

  let assignees = previousAssignees;
  const changesAssignment = user.role !== 'requester'
    && (Object.hasOwn(patch, 'assignee_ids') || Object.hasOwn(patch, 'assignee_id'));
  if (changesAssignment) {
    assignees = normalizeAssignees(patch);
    if (user.role === 'employee') {
      const others = previousAssignees.filter((person) => person !== user.id);
      const nextOthers = assignees.filter((person) => person !== user.id);
      if (others.length !== nextOthers.length || others.some((person) => !nextOthers.includes(person))) {
        throw forbidden('Назначать задачи на других сотрудников может руководитель');
      }
    }
    await validateAssignees(db, assignees.filter((person) => !previousAssignees.includes(person)));
  }
  if (user.role !== 'requester' && Object.hasOwn(patch, 'primary_assignee_id')) {
    if (user.role === 'employee' && task.reporter_id !== user.id && task.assignee_id !== user.id) {
      throw forbidden('Ответственного может изменить автор задачи, текущий ответственный или руководитель');
    }
    assignees = responsibleFirst(assignees, patch.primary_assignee_id);
  } else if (changesAssignment && Object.hasOwn(patch, 'assignee_ids') && assignees.includes(task.assignee_id)) {
    assignees = responsibleFirst(assignees, task.assignee_id);
  }
  if (next.plan_item_id) {
    if (!(await db('plan_items').where({ id: next.plan_item_id }).first())) throw bad('Пункт плана не найден');
  }
  if ('parent_id' in next) {
    await assertParentOk(db, task.id, next.parent_id);
    if (next.parent_id) await assertTaskAccess(db, user, await getTask(db, next.parent_id), true);
  }

  // смена статуса
  if ('status' in next && next.status !== task.status) {
    if (next.status === 'done') {
      const open = await db('tasks').where({ parent_id: task.id }).whereIn('status', OPEN_STATUSES).count({ c: '*' }).first();
      if (Number(open.c) > 0) throw new HttpError(409, 'Нельзя закрыть задачу, пока есть незавершённые подзадачи');
    }
    const now = nowIso();
    if (next.status === 'in_progress' && !task.started_at) next.started_at = now;
    if (CLOSED_STATUSES.includes(next.status)) next.closed_at = now;
    else if (CLOSED_STATUSES.includes(task.status)) next.closed_at = null;
  }

  const changes = {};
  if (previousAssignees.join(',') !== assignees.join(',')) {
    changes.assignee_ids = [previousAssignees, assignees];
  }
  for (const [k, v] of Object.entries(next)) {
    if ((task[k] ?? null) !== (v ?? null)) changes[k] = [task[k] ?? null, v ?? null];
  }
  if (!Object.keys(changes).length) return task.id;

  next.updated_at = nowIso();
  if (changes.assignee_ids) {
    next.assignee_id = assignees[0] ?? null;
    await saveAssignees(db, task.id, assignees);
    await notifyTask(db, task, 'assigned', assignees.filter((person) => !previousAssignees.includes(person)), user.id);
    if (next.assignee_id && next.assignee_id !== task.assignee_id && previousAssignees.includes(next.assignee_id)) {
      await notifyTask(db, task, 'responsible', [next.assignee_id], user.id);
    }
  }
  await db('tasks').where({ id: task.id }).update(next);

  // каскад плана на подзадачи
  if ('plan_item_id' in changes) {
    const desc = await descendants(db, task.id);
    const bound = await db('plan_items').whereIn('root_task_id', idList(db, [task.id, ...desc])).first('id');
    if (bound) throw new HttpError(409, 'Основную задачу пункта и её плановую группу нельзя перенести в другой пункт');
    if (desc.length) await db('tasks').whereIn('id', idList(db, desc)).update({ plan_item_id: next.plan_item_id ?? null });
  }

  // закрытая задача — останавливаем таймеры
  if (changes.status && CLOSED_STATUSES.includes(next.status)) {
    const { stopTaskTimers } = await import('./time.js');
    await stopTaskTimers(ctx, task.id);
  }

  if (changes.status) {
    await logActivity(db, task.id, user.id, 'status', { from: changes.status[0], to: changes.status[1] });
    await notifyTask(db, task, 'status', [task.reporter_id], user.id);
  }
  const other = Object.keys(changes).filter((k) => !['status', 'started_at', 'closed_at', 'department_id'].includes(k));
  if (other.length) {
    await logActivity(db, task.id, user?.id, 'updated', Object.fromEntries(other.map((k) => [k, changes[k]])));
  }
  return task.id;
}

// ---------- связи, слияние ----------
export async function mergeTasks(ctx, user, sourceId, targetId) {
  const { db } = ctx;
  if (sourceId === targetId) throw bad('Нельзя объединить задачу с самой собой');
  await db.transaction(async (trx) => {
    const rows = await trx('tasks').whereIn('id', [sourceId, targetId]).orderBy('id').forUpdate();
    const source = rows.find((t) => t.id === sourceId);
    const target = rows.find((t) => t.id === targetId);
    if (!source || !target) throw notFound('Задача не найдена');
    if (await trx('plan_items').where({ root_task_id: source.id }).first('id')) {
      throw new HttpError(409, 'Основную задачу пункта плана нельзя объединить как дубликат');
    }
    const assignments = await taskAssigneeIds(trx, [source, target]);
    assertCanChangeTaskStatus(user, assignments.get(source.id));
    if (source.merged_into_id) throw new HttpError(409, 'Исходная задача уже объединена');
    if (target.merged_into_id) throw new HttpError(409, 'Целевая задача сама объединена с другой');
    if (target.parent_id === source.id || (await descendants(trx, source.id)).includes(target.id)) {
      throw bad('Нельзя объединить задачу с её подзадачей');
    }
    // таймеры исходной задачи — на целевую (перед переносом, чтобы не потерять)
    await trx('comments').where({ task_id: source.id }).update({ task_id: target.id });
    await trx('attachments').where({ task_id: source.id }).update({ task_id: target.id });
    await trx('time_entries').where({ task_id: source.id }).update({ task_id: target.id });
    await trx('tasks').where({ parent_id: source.id }).update({ parent_id: target.id });

    // связи
    const links = await trx('task_links').where((w) => w.where('from_id', source.id).orWhere('to_id', source.id));
    for (const l of links) {
      const from = l.from_id === source.id ? target.id : l.from_id;
      const to = l.to_id === source.id ? target.id : l.to_id;
      const exists = from !== to && (await trx('task_links').where({ from_id: from, to_id: to, type: l.type }).first());
      if (from === to || exists) await trx('task_links').where({ id: l.id }).delete();
      else await trx('task_links').where({ id: l.id }).update({ from_id: from, to_id: to });
    }

    const now = nowIso();
    const body = `🔀 Объединено с задачей #${source.id} «${source.title}»` +
      (source.description ? `\n\nОписание исходной задачи:\n${source.description}` : '');
    await insert(trx, 'comments', { task_id: target.id, user_id: user.id, body, created_at: now });

    const upd = { merged_into_id: target.id, status: 'cancelled', closed_at: now, updated_at: now };
    await trx('tasks').where({ id: source.id }).update(upd);
    // у целевой берём недостающие поля
    const fill = {};
    const targetAssignees = assignments.get(target.id);
    const mergedAssignees = [...new Set([...targetAssignees, ...assignments.get(source.id)])];
    if (mergedAssignees.length !== targetAssignees.length) {
      await saveAssignees(trx, target.id, mergedAssignees);
      fill.assignee_id = mergedAssignees[0];
    }
    if (!target.plan_item_id && source.plan_item_id) fill.plan_item_id = source.plan_item_id;
    if (Object.keys(fill).length) await trx('tasks').where({ id: target.id }).update({ ...fill, updated_at: now });

    await logActivity(trx, source.id, user.id, 'merged', { into: target.id });
    await logActivity(trx, target.id, user.id, 'merged', { from: source.id });
  });
}

export async function taskDetail(ctx, user, id) {
  const { db } = ctx;
  const task = await getTask(db, id);
  await assertTaskAccess(db, user, task);
  const [enriched] = await enrichTasks(db, [task]);
  const users = await db('users').select('id', 'name');
  const uname = new Map(users.map((u) => [u.id, u.name]));

  const [subRows, linkRows, comments, attachments, entries, activity, reviews, merged] = await Promise.all([
    visibleTasks(db, user).where({ parent_id: task.id }).orderBy('id'),
    db('task_links').where((w) => w.where('from_id', task.id).orWhere('to_id', task.id)),
    db('comments').where({ task_id: task.id }).orderBy('id'),
    db('attachments').where({ task_id: task.id }).orderBy('id'),
    db('time_entries').where({ task_id: task.id }).orderBy('started_at', 'desc'),
    db('activity').where({ task_id: task.id }).orderBy('id', 'desc').limit(200),
    db('ai_reviews').where({ task_id: task.id }).orderBy('id', 'desc').limit(5),
    visibleTasks(db, user).where({ merged_into_id: task.id }).select('id', 'title'),
  ]);

  const otherIds = [...new Set(linkRows.map((l) => (l.from_id === task.id ? l.to_id : l.from_id)))];
  const others = otherIds.length ? await visibleTasks(db, user).whereIn('id', idList(db, otherIds)).select('id', 'title', 'status') : [];
  const omap = new Map(others.map((o) => [o.id, o]));
  const links = linkRows.flatMap((l) => {
    const out = l.from_id === task.id;
    const o = omap.get(out ? l.to_id : l.from_id);
    return o ? [{ id: l.id, type: l.type, direction: out ? 'out' : 'in', task_id: o.id, title: o.title, status: o.status }] : [];
  });

  const now = Date.now();
  const mergedInto = task.merged_into_id
    ? await visibleTasks(db, user).where({ id: task.merged_into_id }).select('id', 'title').first()
    : null;

  return {
    ...enriched,
    can_edit: canEditTask(user, enriched, enriched.assignee_ids),
    template_fields: parseJson(task.template_fields, []),
    form_values: parseJson(task.form_values, {}),
    subtask_list: await enrichTasks(db, subRows),
    links,
    comments: comments.map((c) => ({ ...c, user_name: uname.get(c.user_id) || '—' })),
    attachments: attachments.map((a) => ({ ...a, user_name: uname.get(a.user_id) || '—' })),
    time_entries: entries.map((e) => ({ ...e, seconds: entrySeconds(e, now), running: !e.ended_at, user_name: uname.get(e.user_id) || '—' })),
    activity: activity.map((a) => ({ ...a, details: parseJson(a.details, {}), user_name: uname.get(a.user_id) || 'система' })),
    ai_reviews: reviews.map((r) => ({ ...r, risks: parseJson(r.risks, []), analysis: parseJson(r.analysis, {}), similar: [] })),
    merged_sources: merged,
    merged_into: mergedInto,
  };
}
