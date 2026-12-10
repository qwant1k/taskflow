import { Router } from 'express';
import { wrap, bad, today } from '../util.js';
import { closedReport, timeReport, toCsv } from '../services/reports.js';
import { assignedTasks, enrichTasks, sortTasks, entrySeconds } from '../services/tasks.js';
import { activeEntry } from '../services/time.js';
import { OPEN_STATUSES, STATUSES } from '../constants.js';
import { deadlineToday } from '../services/deadlines.js';

const dateRe = /^\d{4}-\d{2}-\d{2}$/;

function period(q) {
  const to = q.to || today();
  const from = q.from || new Date(Date.parse(to) - 29 * 86400000).toISOString().slice(0, 10);
  if (!dateRe.test(from) || !dateRe.test(to)) throw bad('Период: формат ГГГГ-ММ-ДД');
  if (from > to) throw bad('Начало периода позже конца');
  return { from, to };
}

export default function reportRoutes(ctx, { authenticate, requireRole }) {
  const { db } = ctx;
  const r = Router();
  r.use(authenticate, requireRole('admin', 'manager', 'employee'));
  const isLead = (u) => ['admin', 'manager'].includes(u.role);

  // сотрудник видит только свои данные, руководитель — все
  const scope = (req) => (isLead(req.user) ? req.query.assignee : String(req.user.id));

  r.get('/closed', wrap(async (req, res) => {
    res.json(await closedReport(ctx, { ...period(req.query), assignee: scope(req) }));
  }));

  r.get('/closed.csv', wrap(async (req, res) => {
    const rep = await closedReport(ctx, { ...period(req.query), assignee: scope(req) });
    const types = await db('directory_entries').where({ kind: 'task_type' }).select('code', 'name');
    const labels = new Map(types.map((type) => [type.code, type.name]));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="closed_${rep.from}_${rep.to}.csv"`);
    res.send(toCsv(rep.rows.map((row) => ({ ...row, type: labels.get(row.type) || row.type }))));
  }));

  r.get('/time', wrap(async (req, res) => {
    res.json(await timeReport(ctx, { ...period(req.query), userId: scope(req) }));
  }));

  // сводка для главной страницы
  r.get('/dashboard', wrap(async (req, res) => {
    const u = req.user;
    const lead = isLead(u);
    const t0 = deadlineToday();
    const openRows = await db('tasks').whereIn('status', OPEN_STATUSES)
      .where((w) => w.whereNull('triage_state').orWhereNot('triage_state', 'rejected')).where((w) => {
        w.whereIn('id', assignedTasks(db, u.id));
        if (lead) w.orWhereNull('assignee_id').orWhere('due_date', '<', t0);
      });
    const open = await enrichTasks(db, openRows);
    const mine = sortTasks(open.filter((t) => t.assignee_ids.includes(u.id)));
    const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    for (const t of await db('tasks').select('status')) byStatus[t.status] += 1;
    const overdue = open.filter((t) => t.due_date && t.due_date < t0);
    const unassigned = open.filter((t) => !t.assignee_ids.length);
    const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    const week = await db('time_entries').where({ user_id: u.id }).where('started_at', '>=', weekAgo);
    res.json({
      my_tasks: mine,
      active_timer: await activeEntry(ctx, u.id),
      by_status: byStatus,
      overdue: sortTasks(overdue).slice(0, 20),
      unassigned: lead ? sortTasks(unassigned).slice(0, 20) : [],
      my_week_hours: Math.round((week.reduce((s, e) => s + entrySeconds(e), 0) / 3600) * 10) / 10,
    });
  }));

  return r;
}
