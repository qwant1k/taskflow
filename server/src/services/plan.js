import { DEFAULT_ITEM_WEIGHT } from '../constants.js';
import { entrySeconds, taskWeight } from './tasks.js';
import { hours, notFound, round1, today } from '../util.js';
import { idList } from '../db-ids.js';

export async function lockPlanItem(db, id) {
  const item = await db('plan_items').where({ id }).forUpdate().first();
  if (!item) throw notFound('Пункт плана не найден');
  return item;
}

/**
 * Расчёт % выполнения пунктов годового плана.
 *
 * Режимы (progress_mode):
 *  - auto   — взвешенно по трудоёмкости: вес задачи = оценка в часах (или по сложности);
 *             если у пункта указаны плановые часы и они больше суммы весов задач,
 *             «непокрытый» остаток считается невыполненным. Так % отражает
 *             прогресс относительно ПЛАНА, а не только заведённых задач.
 *  - count  — по количеству задач (каждая = 1);
 *  - manual — значение задаёт руководитель.
 *
 * Учитываются только «листовые» задачи (без активных подзадач); отменённые не считаются.
 * Вложенные пункты (инициатива → проекты) агрегируются по весам.
 */
export async function computePlan(ctx, year) {
  const { db } = ctx;
  const all = await db('plan_items').orderBy('start_date').orderBy('id');
  const lookup = new Map(all.map((item) => [item.id, item]));
  const included = new Set(all.filter((i) => i.year === year || (i.start_date <= `${year}-12-31` && i.end_date >= `${year}-01-01`))
    .map((item) => item.id));
  for (const id of included) {
    const parent = lookup.get(id)?.parent_id;
    if (parent && lookup.has(parent)) included.add(parent);
  }
  const items = all.filter((item) => included.has(item.id));
  const ids = items.map((i) => i.id);
  const tasks = ids.length ? await db('tasks').whereIn('plan_item_id', idList(db, ids)).whereNot('status', 'cancelled') : [];
  const taskIds = tasks.map((t) => t.id);
  const parentIds = new Set(taskIds.length ? (await db('tasks').whereIn('parent_id', idList(db, taskIds))
    .whereNot('status', 'cancelled').distinct('parent_id')).map((t) => t.parent_id) : []);
  const entries = taskIds.length
    ? await db('time_entries').whereIn('task_id', idList(db, taskIds)).select('task_id', 'seconds', 'started_at', 'ended_at')
    : [];
  const loggedByTask = new Map();
  const now = Date.now();
  for (const e of entries) loggedByTask.set(e.task_id, (loggedByTask.get(e.task_id) || 0) + entrySeconds(e, now));
  const users = await db('users').select('id', 'name');
  const uname = new Map(users.map((u) => [u.id, u.name]));

  const byItem = new Map(ids.map((id) => [id, []]));
  for (const t of tasks) byItem.get(t.plan_item_id)?.push(t);
  const children = new Map(ids.map((id) => [id, []]));
  for (const it of items) if (it.parent_id && children.has(it.parent_id)) children.get(it.parent_id).push(it);

  const result = new Map();

  function calc(item, depth = 0) {
    if (result.has(item.id)) return result.get(item.id);
    const own = byItem.get(item.id) || [];
    const leaves = own.filter((t) => !parentIds.has(t.id));
    const count = item.progress_mode === 'count';
    const w = (t) => (count ? 1 : taskWeight(t));

    let ownTotal = leaves.reduce((s, t) => s + w(t), 0);
    const ownDone = leaves.filter((t) => t.status === 'done').reduce((s, t) => s + w(t), 0);
    if (!count && item.planned_hours > ownTotal) ownTotal = item.planned_hours;

    let total = ownTotal;
    let done = ownDone;
    let tasksTotal = leaves.length;
    let tasksDone = leaves.filter((t) => t.status === 'done').length;
    let logged = own.reduce((s, t) => s + (loggedByTask.get(t.id) || 0), 0);
    let estimate = leaves.reduce((s, t) => s + taskWeight(t), 0);

    if (depth < 8) {
      for (const ch of children.get(item.id) || []) {
        const c = calc(ch, depth + 1);
        const cw = count ? Math.max(c.tasks_total, 1) : Math.max(c.weight_total, 1);
        total += cw;
        done += (c.progress / 100) * cw;
        tasksTotal += c.tasks_total;
        tasksDone += c.tasks_done;
        logged += c.logged_seconds;
        estimate += c.estimate_hours;
      }
    }
    if (total === 0 && !(children.get(item.id) || []).length && !count) total = DEFAULT_ITEM_WEIGHT;

    let progress = total > 0 ? (done / total) * 100 : 0;
    if (item.progress_mode === 'manual') progress = Math.min(100, Math.max(0, Number(item.manual_progress) || 0));
    if (item.status === 'done') progress = 100;
    progress = Math.round(progress);

    // «по плану»: доля прошедшего времени между start_date и end_date
    const s = Date.parse(item.start_date);
    const e = Date.parse(item.end_date);
    const t0 = Date.parse(today());
    let expected = 0;
    if (t0 >= e) expected = 100;
    else if (t0 > s) expected = Math.round(((t0 - s) / Math.max(e - s, 86400000)) * 100);

    let health;
    if (item.status === 'done' || progress >= 100) health = 'done';
    else if (item.status === 'cancelled') health = 'cancelled';
    else if (item.status === 'on_hold') health = 'on_hold';
    else if (t0 < s && progress === 0) health = 'not_started';
    else {
      const gap = progress - expected;
      health = gap >= -10 ? 'on_track' : gap >= -25 ? 'at_risk' : 'behind';
    }

    const out = {
      ...item,
      owner_name: uname.get(item.owner_id) || null,
      progress, expected, health,
      weight_total: round1(total), weight_done: round1(done),
      tasks_total: tasksTotal, tasks_done: tasksDone,
      estimate_hours: round1(estimate),
      logged_seconds: logged, logged_hours: hours(logged),
    };
    result.set(item.id, out);
    return out;
  }

  items.forEach((i) => calc(i));
  return { items: items.map((i) => result.get(i.id)), tasks };
}

export function planSummary(items) {
  const top = items.filter((i) => !i.parent_id);
  const count = (h) => top.filter((i) => i.health === h).length;
  const wsum = top.reduce((s, i) => s + Math.max(i.weight_total, 1), 0);
  const overall = wsum ? Math.round(top.reduce((s, i) => s + i.progress * Math.max(i.weight_total, 1), 0) / wsum) : 0;
  return {
    overall_progress: overall,
    total: top.length,
    done: count('done'), on_track: count('on_track'), at_risk: count('at_risk'),
    behind: count('behind'), not_started: count('not_started'), on_hold: count('on_hold'),
  };
}
