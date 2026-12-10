export const nowIso = () => new Date().toISOString();

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const bad = (msg) => new HttpError(400, msg);
export const forbidden = (msg = 'Недостаточно прав') => new HttpError(403, msg);
export const notFound = (msg = 'Не найдено') => new HttpError(404, msg);

export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Вставка строки с возвратом id. */
export async function insert(db, table, row) {
  const r = await db(table).insert(row).returning('id');
  const v = r[0];
  return typeof v === 'object' && v !== null ? v.id : v;
}

export function toInt(v, name = 'значение') {
  const n = Number(v);
  if (!Number.isInteger(n)) throw bad(`Некорректное ${name}`);
  return n;
}

export function oneOf(v, list, name) {
  if (!list.includes(v)) throw bad(`Недопустимое значение поля «${name}»`);
  return v;
}

export function round1(n) {
  return Math.round(n * 10) / 10;
}

export const hours = (seconds) => round1((seconds || 0) / 3600);

export function median(arr) {
  if (!arr.length) return null;
  const a = [...arr].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Понедельник недели (UTC) в формате YYYY-MM-DD. */
export function weekStart(iso) {
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

export const today = () => new Date().toISOString().slice(0, 10);

export function parseJson(s, fallback) {
  try {
    return s ? JSON.parse(s) : fallback;
  } catch {
    return fallback;
  }
}
