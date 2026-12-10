import { assignedTasks, entrySeconds, taskAssigneeIds } from './tasks.js';
import { taskDepartmentNames } from './directories.js';
import { hours, round1, weekStart, median } from '../util.js';
import { idList } from '../db-ids.js';

const HOUR = 3600 * 1000;

/** Отчёт по выполненным задачам за период + агрегаты. */
export async function closedReport(ctx, { from, to, assignee }) {
  const { db } = ctx;
  const qb = db('tasks').where('status', 'done').whereNotNull('closed_at')
    .where('closed_at', '>=', `${from}T00:00:00.000Z`).where('closed_at', '<=', `${to}T23:59:59.999Z`);
  if (assignee) qb.whereIn('id', assignedTasks(db, Number(assignee)));
  const tasks = await qb.orderBy('closed_at', 'desc');
  const ids = tasks.map((t) => t.id);
  const [users, plans, entries, reviews, assignments, departments] = await Promise.all([
    db('users').select('id', 'name'),
    db('plan_items').select('id', 'title'),
    ids.length ? db('time_entries').whereIn('task_id', idList(db, ids)).select('task_id', 'user_id', 'seconds', 'started_at', 'ended_at') : [],
    ids.length ? db('ai_reviews').whereIn('task_id', idList(db, ids)).select('id', 'task_id', 'verdict', 'hours_low', 'hours_high').orderBy('id') : [],
    taskAssigneeIds(db, tasks),
    taskDepartmentNames(db, tasks),
  ]);
  const uname = new Map(users.map((u) => [u.id, u.name]));
  const ptitle = new Map(plans.map((p) => [p.id, p.title]));
  const logged = new Map();
  const personal = new Map();
  for (const e of entries) {
    const seconds = entrySeconds(e);
    logged.set(e.task_id, (logged.get(e.task_id) || 0) + seconds);
    const key = `${e.task_id}:${e.user_id}`;
    personal.set(key, (personal.get(key) || 0) + seconds);
  }
  const review = new Map(reviews.map((r) => [r.task_id, r]));

  const rows = tasks.map((t) => {
    const lead = (Date.parse(t.closed_at) - Date.parse(t.created_at)) / HOUR;
    const cycle = t.started_at ? (Date.parse(t.closed_at) - Date.parse(t.started_at)) / HOUR : null;
    const lg = hours(logged.get(t.id) || 0);
    const r = review.get(t.id);
    return {
      id: t.id, title: t.title, type: t.type, priority: t.priority,
      assignee_id: t.assignee_id,
      assignee_ids: assignments.get(t.id),
      assignee: assignments.get(t.id).map((id) => uname.get(id)).filter(Boolean).join(', ') || '—',
      department: departments.get(t.department_id) || t.requester_department || '—',
      plan_item_id: t.plan_item_id, plan: ptitle.get(t.plan_item_id) || '—',
      created_at: t.created_at, started_at: t.started_at, closed_at: t.closed_at,
      lead_hours: round1(lead), cycle_hours: cycle === null ? null : round1(cycle),
      estimate_hours: t.estimate_hours, logged_hours: lg, complexity: t.complexity,
      accuracy: t.estimate_hours > 0 && lg > 0 ? round1(lg / t.estimate_hours) : null,
      ai_verdict: r?.verdict || null, ai_low: r?.hours_low ?? null, ai_high: r?.hours_high ?? null,
    };
  });

  const group = (keyFn, records = rows) => {
    const m = new Map();
    for (const r of records) {
      const k = keyFn(r);
      const g = m.get(k) || { key: k, count: 0, logged: 0, cycle: [], lead: [], complexity: [] };
      g.count += 1;
      g.logged += r.logged_hours;
      if (r.cycle_hours !== null) g.cycle.push(r.cycle_hours);
      g.lead.push(r.lead_hours);
      if (r.complexity) g.complexity.push(r.complexity);
      m.set(k, g);
    }
    return [...m.values()].map((g) => ({
      key: g.key, count: g.count, logged_hours: round1(g.logged),
      median_cycle_hours: g.cycle.length ? round1(median(g.cycle)) : null,
      median_lead_hours: round1(median(g.lead)),
      avg_complexity: g.complexity.length ? round1(g.complexity.reduce((a, b) => a + b, 0) / g.complexity.length) : null,
    })).sort((a, b) => b.count - a.count);
  };

  const weeks = new Map();
  for (const r of rows) {
    const k = weekStart(r.closed_at);
    const w = weeks.get(k) || { week: k, count: 0, logged_hours: 0 };
    w.count += 1;
    w.logged_hours = round1(w.logged_hours + r.logged_hours);
    weeks.set(k, w);
  }

  const withEst = rows.filter((r) => r.accuracy !== null);
  const estSum = withEst.reduce((s, r) => s + r.estimate_hours, 0);
  const logSum = withEst.reduce((s, r) => s + r.logged_hours, 0);
  const totals = {
    closed: rows.length,
    logged_hours: round1(rows.reduce((s, r) => s + r.logged_hours, 0)),
    median_cycle_hours: rows.some((r) => r.cycle_hours !== null) ? round1(median(rows.filter((r) => r.cycle_hours !== null).map((r) => r.cycle_hours))) : null,
    median_lead_hours: rows.length ? round1(median(rows.map((r) => r.lead_hours))) : null,
    estimate_accuracy: estSum ? round1(logSum / estSum) : null,
    flagged_by_ai: rows.filter((r) => ['higher_than_expected', 'lower_than_expected'].includes(r.ai_verdict)).length,
  };
  const byPerson = rows.flatMap((r) => r.assignee_ids.length ? r.assignee_ids
    .filter((id) => !assignee || id === Number(assignee))
    .map((id) => ({
      ...r,
      assignee: uname.get(id) || '—',
      logged_hours: r.assignee_ids.length === 1 ? r.logged_hours : hours(personal.get(`${r.id}:${id}`) || 0),
    })) : [r]);

  return {
    from, to, totals, rows,
    by_assignee: group((r) => r.assignee, byPerson),
    by_plan: group((r) => r.plan),
    by_department: group((r) => r.department),
    by_type: group((r) => r.type),
    throughput: [...weeks.values()].sort((a, b) => (a.week < b.week ? -1 : 1)),
  };
}

/** Учёт рабочего времени: часы по сотрудникам и дням за период. */
export async function timeReport(ctx, { from, to, userId }) {
  const { db } = ctx;
  const qb = db('time_entries')
    .where('started_at', '>=', `${from}T00:00:00.000Z`).where('started_at', '<=', `${to}T23:59:59.999Z`);
  if (userId) qb.where('user_id', Number(userId));
  const entries = await qb;
  const [users, tasks] = await Promise.all([
    db('users').select('id', 'name'),
    entries.length ? db('tasks').whereIn('id', idList(db, [...new Set(entries.map((e) => e.task_id))])).select('id', 'title') : [],
  ]);
  const uname = new Map(users.map((u) => [u.id, u.name]));
  const ttitle = new Map(tasks.map((t) => [t.id, t.title]));

  const perUser = new Map();
  const perTask = new Map();
  for (const e of entries) {
    const s = entrySeconds(e);
    const day = e.started_at.slice(0, 10);
    const u = perUser.get(e.user_id) || { user_id: e.user_id, name: uname.get(e.user_id) || '—', total: 0, days: {} };
    u.total += s;
    u.days[day] = (u.days[day] || 0) + s;
    perUser.set(e.user_id, u);
    const t = perTask.get(e.task_id) || { task_id: e.task_id, title: ttitle.get(e.task_id) || '—', seconds: 0 };
    t.seconds += s;
    perTask.set(e.task_id, t);
  }
  return {
    from, to,
    users: [...perUser.values()].map((u) => ({
      user_id: u.user_id, name: u.name, total_hours: hours(u.total),
      days: Object.fromEntries(Object.entries(u.days).map(([d, s]) => [d, hours(s)])),
    })).sort((a, b) => b.total_hours - a.total_hours),
    top_tasks: [...perTask.values()].sort((a, b) => b.seconds - a.seconds).slice(0, 15)
      .map((t) => ({ task_id: t.task_id, title: t.title, hours: hours(t.seconds) })),
  };
}

export function toCsv(rows) {
  const cols = [
    ['id', '№'], ['title', 'Задача'], ['type', 'Тип'], ['assignee', 'Исполнители'], ['department', 'Заказчик (подразделение)'],
    ['plan', 'План'], ['created_at', 'Создана'], ['started_at', 'Взята в работу'], ['closed_at', 'Закрыта'],
    ['lead_hours', 'Срок от создания, ч'], ['cycle_hours', 'В работе, ч'], ['estimate_hours', 'Оценка, ч'],
    ['logged_hours', 'Затрачено, ч'], ['accuracy', 'Факт/оценка'], ['complexity', 'Сложность'], ['ai_verdict', 'Заключение ИИ'],
  ];
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    let s = String(v).replace(/\r?\n/g, ' ');
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // защита от формул в Excel
    return /[;"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.map((c) => esc(c[1])).join(';')];
  for (const r of rows) lines.push(cols.map((c) => esc(r[c[0]])).join(';'));
  return `﻿${lines.join('\r\n')}`;
}
