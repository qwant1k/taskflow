import { randomBytes } from 'node:crypto';
import { bad, HttpError, notFound } from '../util.js';
import { writeUnique } from '../db-writes.js';
import { idList } from '../db-ids.js';

export const DIRECTORY_DEFAULTS = {
  task_type: { request: 'Заявка', task: 'Задача', bug: 'Ошибка', improvement: 'Улучшение' },
  priority: { low: 'Низкий', normal: 'Обычный', high: 'Высокий', urgent: 'Срочный' },
  task_status: {
    new: 'Входящие', todo: 'К выполнению', in_progress: 'В работе', review: 'На проверке', done: 'Готово', cancelled: 'Отменена',
  },
};

const normalizeName = (name) => name.normalize('NFC').trim().replace(/\s+/g, ' ');
const nameKey = (name) => normalizeName(name).toLowerCase();
const directories = (db) => db('directory_entries');
const conflicts = () => new HttpError(409, 'Запись с таким названием уже есть в справочнике');

function checkDirectory(kind) {
  if (kind !== 'department' && !Object.hasOwn(DIRECTORY_DEFAULTS, kind)) throw notFound('Справочник не найден');
}

const fixedEntry = (kind, code) =>
  kind === 'priority' || kind === 'task_status' || (kind === 'task_type' && ['task', 'request'].includes(code));

export async function listDirectories(db) {
  const rows = await directories(db).orderBy('id');
  return rows.map(({ id, kind, code, name, state }) => ({ id, kind, code, name, state, fixed: fixedEntry(kind, code) }));
}

export async function saveDirectoryEntry(db, kind, id, input = {}) {
  checkDirectory(kind);
  const name = typeof input.name === 'string' ? normalizeName(input.name) : '';
  if (Object.hasOwn(input, 'name') && (!name || name.length > 200)) throw bad('Название: от 1 до 200 символов');
  const state = input.state;
  if (state !== undefined && !['active', 'archived'].includes(state)) throw bad('Некорректный статус записи');

  return db.transaction(async (trx) => {
    const row = id === null ? null : await directories(trx).where({ kind, id }).forUpdate().first();
    if (id !== null && !row) throw notFound('Запись справочника не найдена');
    if (!row && !['department', 'task_type'].includes(kind)) throw bad('В этом справочнике можно изменить названия записей');
    if (!row && !name) throw bad('Укажите название');
    if (row && fixedEntry(kind, row.code) && state === 'archived') throw bad('Системную запись нельзя архивировать');
    const fields = {};
    if (name) Object.assign(fields, { name, name_key: nameKey(name) });
    if (state) fields.state = state;
    if (name && await directories(trx).where({ kind, name_key: fields.name_key }).whereNot('id', row?.id ?? 0).first()) {
      throw conflicts();
    }
    try {
      if (row) {
        if (Object.keys(fields).length) await directories(trx).where({ id: row.id }).update(fields);
        return { id: row.id };
      }
      const code = kind === 'task_type' ? `type_${randomBytes(7).toString('hex')}` : null;
      const [created] = await directories(trx).insert({ kind, code, state: 'active', ...fields }).returning('id');
      return { id: created.id };
    } catch (err) {
      if (['23505', 'SQLITE_CONSTRAINT_UNIQUE'].includes(err.code) || [2601, 2627].includes(err.number)) throw conflicts();
      throw err;
    }
  });
}

export async function registerDepartment(db, value, state = 'pending') {
  const name = normalizeName(String(value ?? '')).slice(0, 200);
  if (!name) return null;
  const key = { kind: 'department', name_key: nameKey(name) };
  let entry = await directories(db).where(key).first();
  if (!entry) {
    await writeUnique(db, 'directory_entries', { ...key, name, state }, ['kind', 'name_key']);
    entry = await directories(db).where(key).first();
  }
  return entry;
}

export async function importDirectories(db) {
  const defaults = Object.entries(DIRECTORY_DEFAULTS).flatMap(([kind, entries]) =>
    Object.entries(entries).map(([code, name]) => ({ kind, code, name, name_key: nameKey(name), state: 'active' })));
  await directories(db).insert(defaults);
  for (const [table, column] of [['users', 'department'], ['tasks', 'requester_department']]) {
    const legacy = await db(table).distinct(column).whereNotNull(column).whereNot(column, '').orderBy(column);
    for (const row of legacy) {
      const entry = await registerDepartment(db, row[column], 'active');
      if (entry) await db(table).where(column, row[column]).update({ department_id: entry.id });
    }
  }
}

export function withDepartment(query, table, column) {
  return query.leftJoin('directory_entries as dept', 'dept.id', `${table}.department_id`)
    .select(`${table}.*`, query.client.raw('coalesce(??, ??) as ??', ['dept.name', `${table}.${column}`, 'department_name']));
}

export async function taskDepartmentNames(db, tasks) {
  const ids = [...new Set(tasks.map((t) => t.department_id).filter(Boolean))];
  const rows = ids.length ? await directories(db).whereIn('id', idList(db, ids)).select('id', 'name') : [];
  return new Map(rows.map(({ id, name }) => [id, name]));
}

export async function validateTaskType(db, code, current) {
  if (code === current && typeof code === 'string') return code;
  if (typeof code !== 'string' || !await directories(db).where({ kind: 'task_type', code, state: 'active' }).forShare().first()) {
    throw bad('Выберите действующий тип задачи');
  }
  return code;
}
