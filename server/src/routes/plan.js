import { Router } from 'express';
import path from 'node:path';
import multer from 'multer';
import { wrap, bad, notFound, HttpError, insert, nowIso, oneOf, toInt } from '../util.js';
import { PLAN_KINDS, PLAN_STATUSES, PROGRESS_MODES, PRIORITIES } from '../constants.js';
import { computePlan, lockPlanItem, planSummary } from '../services/plan.js';
import { enrichTasks, sortTasks, updateTask } from '../services/tasks.js';
import { visibleTasks } from '../services/task-access.js';
import { commitPlanImport, createPlanRootTask, previewPlanImport } from '../services/plan-import.js';

const dateRe = /^\d{4}-\d{2}-\d{2}$/;

export default function planRoutes(ctx, { authenticate, requireRole }) {
  const { db } = ctx;
  const r = Router();
  r.use(authenticate, requireRole('admin', 'manager', 'employee'));
  const lead = requireRole('admin', 'manager');
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 } }).single('files');

  r.post('/import/preview', lead, (req, res, next) => upload(req, res, (error) => {
    next(error?.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, 'Документ плана должен быть не больше 5 МБ') : error);
  }), wrap(async (req, res) => {
    const ext = path.extname(req.file?.originalname || '').toLowerCase();
    if (!req.file || !['.xlsx', '.docx'].includes(ext)) throw bad('Загрузите файл Excel (.xlsx) или Word (.docx)');
    const { sheet, year, ai } = req.query;
    res.json(await previewPlanImport(ctx, { buffer: req.file.buffer, ext, sheet, year, ai: ai === '1' }));
  }));
  r.post('/import/commit', lead, wrap(async (req, res) => {
    const result = await commitPlanImport(ctx, req.user, req.body);
    res.status(result.duplicate ? 200 : 201).json(result);
  }));

  r.post('/:id/root-task', lead, wrap(async (req, res) => {
    res.json(await createPlanRootTask(ctx, req.user, toInt(req.params.id, 'пункт плана')));
  }));
  r.post('/:id/attach', wrap(async (req, res) => {
    const id = toInt(req.params.id, 'пункт плана');
    const taskId = toInt(req.body.task_id, 'задача');
    await db.transaction(async (trx) => {
      const item = await lockPlanItem(trx, id);
      const body = { plan_item_id: id };
      if (req.body.as_subtask === true) {
        if (!item.root_task_id) throw bad('Сначала создайте основную задачу пункта');
        body.parent_id = item.root_task_id;
      }
      await updateTask({ ...ctx, db: trx }, req.user, taskId, body);
    });
    res.json({ ok: true });
  }));

  r.get('/', wrap(async (req, res) => {
    const year = Number(req.query.year) || new Date().getUTCFullYear();
    const { items } = await computePlan(ctx, year);
    res.json({ year, summary: planSummary(items), items });
  }));

  r.get('/years', wrap(async (req, res) => {
    const rows = await db('plan_items').select('year', 'start_date', 'end_date');
    const years = new Set(rows.map((x) => x.year));
    for (const row of rows) {
      const first = Number(row.start_date.slice(0, 4));
      const last = Number(row.end_date.slice(0, 4));
      for (let y = Math.max(2000, first); y <= Math.min(2100, last); y++) years.add(y);
    }
    years.add(new Date().getUTCFullYear());
    res.json([...years].sort((a, b) => b - a));
  }));

  r.get('/options', wrap(async (req, res) => {
    res.json(await db('plan_items').whereNotIn('status', ['cancelled']).orderBy('year', 'desc').orderBy('start_date')
      .select('id', 'year', 'title', 'status', 'parent_id'));
  }));

  r.get('/:id', wrap(async (req, res) => {
    const item = await db('plan_items').where({ id: Number(req.params.id) }).first();
    if (!item) throw notFound('Пункт плана не найден');
    const preferred = Number(req.query.year) || item.year;
    let { items } = await computePlan(ctx, preferred);
    if (preferred !== item.year && !items.some((i) => i.id === item.id)) ({ items } = await computePlan(ctx, item.year));
    const computed = items.find((i) => i.id === item.id);
    const tasks = await visibleTasks(db, req.user).where({ plan_item_id: item.id }).orderBy('id');
    res.json({ item: computed, children: items.filter((i) => i.parent_id === item.id), tasks: sortTasks(await enrichTasks(db, tasks)) });
  }));

  async function normalize(b, existing = null) {
    const out = {};
    const has = (k) => b[k] !== undefined;
    if (!existing || has('title')) {
      const t = String(b.title || '').trim();
      if (!t || t.length > 300) throw bad('Название: от 1 до 300 символов');
      out.title = t;
    }
    if (has('description')) out.description = String(b.description || '').slice(0, 20000);
    if (has('kind')) out.kind = oneOf(b.kind, PLAN_KINDS, 'вид');
    if (has('status')) out.status = oneOf(b.status, PLAN_STATUSES, 'статус');
    if (has('priority')) out.priority = oneOf(b.priority, PRIORITIES, 'приоритет');
    if (has('progress_mode')) out.progress_mode = oneOf(b.progress_mode, PROGRESS_MODES, 'режим расчёта');
    if (has('manual_progress')) {
      const n = b.manual_progress === null || b.manual_progress === '' ? null : Number(b.manual_progress);
      if (n !== null && !(n >= 0 && n <= 100)) throw bad('Процент: от 0 до 100');
      out.manual_progress = n;
    }
    if (has('planned_hours')) {
      const n = b.planned_hours === null || b.planned_hours === '' ? null : Number(b.planned_hours);
      if (n !== null && !(n >= 0 && n <= 100000)) throw bad('Плановые часы: от 0 до 100000');
      out.planned_hours = n;
    }
    if (has('owner_id')) {
      out.owner_id = b.owner_id ? Number(b.owner_id) : null;
      if (out.owner_id && !(await db('users').where({ id: out.owner_id }).first())) throw bad('Ответственный не найден');
    }
    if (has('parent_id')) {
      out.parent_id = b.parent_id ? Number(b.parent_id) : null;
      if (out.parent_id) {
        const p = await db('plan_items').where({ id: out.parent_id }).first();
        if (!p) throw bad('Родительский пункт не найден');
        if (existing) {
          let cur = p;
          for (let i = 0; i < 10 && cur; i++) {
            if (cur.id === existing.id) throw bad('Циклическая вложенность плана');
            cur = cur.parent_id ? await db('plan_items').where({ id: cur.parent_id }).first() : null;
          }
        }
      }
    }
    const year = Number(b.year ?? existing?.year);
    if (!existing || has('year')) {
      if (!(year >= 2000 && year <= 2100)) throw bad('Некорректный год');
      out.year = year;
    }
    for (const k of ['start_date', 'end_date']) {
      if (has(k)) {
        if (!dateRe.test(b[k])) throw bad('Даты: формат ГГГГ-ММ-ДД');
        out[k] = b[k];
      }
    }
    if (!existing) {
      out.start_date ||= `${year}-01-01`;
      out.end_date ||= `${year}-12-31`;
    }
    const s = out.start_date ?? existing?.start_date;
    const e = out.end_date ?? existing?.end_date;
    if (s && e && s > e) throw bad('Дата окончания раньше даты начала');
    return out;
  }

  r.post('/', lead, wrap(async (req, res) => {
    const row = await normalize(req.body);
    const id = await insert(db, 'plan_items', { kind: 'project', status: 'planned', progress_mode: 'auto', priority: 'normal', description: '', ...row, created_at: nowIso(), updated_at: nowIso() });
    res.status(201).json({ id });
  }));

  r.patch('/:id', lead, wrap(async (req, res) => {
    const item = await db('plan_items').where({ id: Number(req.params.id) }).first();
    if (!item) throw notFound('Пункт плана не найден');
    const upd = await normalize(req.body, item);
    if (Object.keys(upd).length) await db('plan_items').where({ id: item.id }).update({ ...upd, updated_at: nowIso() });
    res.json({ ok: true });
  }));

  r.delete('/:id', lead, wrap(async (req, res) => {
    const id = Number(req.params.id);
    await db.transaction(async (trx) => {
      await lockPlanItem(trx, id);
      const child = await trx('plan_items').where({ parent_id: id }).first('id');
      if (child) throw new HttpError(409, 'Сначала удалите или перенесите вложенные пункты');
      await trx('tasks').where({ plan_item_id: id }).update({ plan_item_id: null });
      await trx('plan_items').where({ id }).delete();
    });
    res.json({ ok: true });
  }));

  return r;
}
