import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { HttpError, forbidden } from './util.js';
import { withDepartment } from './services/directories.js';

export const hashPassword = (p) => bcrypt.hashSync(p, 10);
export const checkPassword = (p, h) => bcrypt.compareSync(p, h);

export function signToken(cfg, user) {
  return jwt.sign({ sub: user.id }, cfg.sessionSecret || cfg.jwtSecret, { expiresIn: `${cfg.jwtTtlHours}h` });
}

export function publicUser(u) {
  return {
    id: u.id, email: u.email, name: u.name, role: u.role, department: u.department_name ?? u.department, active: !!u.active,
    auth_source: u.auth_source || 'local', username: u.username || '', title: u.title || '', phone: u.phone || '',
    manager_name: u.manager_name || '', ad_disabled: !!u.ad_disabled, last_login_at: u.last_login_at || null, last_sync_at: u.last_sync_at || null,
  };
}

export const userRecords = (db) => withDepartment(db('users'), 'users', 'department');

export function makeAuth(ctx) {
  const { db, cfg } = ctx;

  async function authenticate(req, res, next) {
    try {
      const header = req.headers.authorization || '';
      let token = header.startsWith('Bearer ') ? header.slice(7) : null;
      // ссылки на скачивание файлов/CSV не могут передать заголовок
      if (!token && req.method === 'GET' && req.query.token) token = String(req.query.token);
      if (!token) throw new HttpError(401, 'Требуется вход в систему');
      let payload;
      try {
        payload = jwt.verify(token, cfg.sessionSecret || cfg.jwtSecret);
      } catch {
        throw new HttpError(401, 'Сессия истекла, войдите снова');
      }
      const user = await userRecords(db).where('users.id', payload.sub).first();
      if (!user || !user.active || user.ad_disabled) throw new HttpError(401, 'Пользователь недоступен');
      req.user = user;
      next();
    } catch (e) {
      next(e);
    }
  }

  const requireRole = (...roles) => (req, res, next) =>
    roles.includes(req.user.role) ? next() : next(forbidden());

  return { authenticate, requireRole };
}

/** Простой ограничитель попыток входа: max неудач за 15 минут на ключ. */
export function loginLimiter(max = 10) {
  const hits = new Map();
  const WINDOW = 15 * 60 * 1000;
  return {
    check(key) {
      const h = hits.get(key);
      if (h && h.reset > Date.now() && h.count >= max) {
        throw new HttpError(429, 'Слишком много попыток входа. Повторите позже.');
      }
    },
    fail(key) {
      const h = hits.get(key);
      if (!h || h.reset < Date.now()) hits.set(key, { count: 1, reset: Date.now() + WINDOW });
      else h.count += 1;
    },
    ok(key) {
      hits.delete(key);
    },
  };
}

/**
 * Первый запуск. Если задан ADMIN_PASSWORD — администратор создаётся сразу (как раньше).
 * Иначе система открывает мастер первоначальной настройки: войти в него можно только
 * с одноразовым кодом, который печатается в журнале сервера и перестаёт действовать
 * после создания администратора.
 */
export async function ensureAdmin(ctx) {
  const { db, cfg } = ctx;
  const any = await db('users').first('id');
  if (any) { ctx.setup = null; return; }
  if (cfg.adminPassword) {
    await db('users').insert({
      email: cfg.adminEmail.toLowerCase(), name: 'Администратор', password_hash: hashPassword(cfg.adminPassword),
      role: 'admin', department: '', active: true, created_at: new Date().toISOString(),
    });
    if (!cfg.quiet) console.log(`\n[taskflow] Создан администратор: ${cfg.adminEmail}\n`);
    return;
  }
  const code = cfg.setupCode || crypto.randomBytes(6).toString('hex').toUpperCase().match(/.{4}/g).join('-');
  ctx.setup = { code };
  if (!cfg.quiet) {
    console.log('\n[taskflow] Новая установка: откройте TaskFlow в браузере и завершите первоначальную настройку.');
    console.log(`[taskflow] Код настройки: ${code}  (действует до создания администратора)\n`);
  }
}
