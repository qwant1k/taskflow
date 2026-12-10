import { Router } from 'express';
import crypto from 'node:crypto';
import { bad, HttpError, insert, nowIso, wrap } from '../util.js';
import { hashPassword, loginLimiter, publicUser, signToken, userRecords } from '../auth.js';
import { registerDepartment } from '../services/directories.js';

const sameCode = (a, b) => {
  const x = Buffer.from(String(a || '').trim().toUpperCase());
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** Мастер первоначальной настройки: доступен, только пока в базе нет ни одного пользователя. */
export default function setupRoutes(ctx) {
  const { db, cfg } = ctx;
  const r = Router();
  const limiter = loginLimiter(10);

  r.get('/', wrap(async (req, res) => {
    res.json({
      needed: !!ctx.setup,
      admin_email: cfg.adminEmail,
      secret_from_env: !cfg.jwtSecretFile,
    });
  }));

  r.post('/', wrap(async (req, res) => {
    if (!ctx.setup) throw new HttpError(409, 'Первоначальная настройка уже выполнена');
    const key = `setup|${req.ip}`;
    limiter.check(key);
    if (!sameCode(req.body.code, ctx.setup.code)) {
      limiter.fail(key);
      throw new HttpError(403, 'Неверный код настройки. Он напечатан в журнале сервера при запуске.');
    }
    const b = req.body;
    const email = String(b.email || '').trim().toLowerCase();
    const name = String(b.name || '').trim();
    const password = String(b.password || '');
    if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 200) throw bad('Укажите email администратора');
    if (!name) throw bad('Укажите имя администратора');
    if (password.length < 10) throw bad('Пароль администратора: не менее 10 символов');
    if (Buffer.byteLength(password, 'utf8') > 72) throw bad('Пароль слишком длинный (не более 72 байт)');

    const id = await db.transaction(async (trx) => {
      if (await trx('users').first('id')) throw new HttpError(409, 'Первоначальная настройка уже выполнена');
      const department = await registerDepartment(trx, String(b.department || '').trim(), 'active');
      return insert(trx, 'users', {
        email, name: name.slice(0, 200), password_hash: hashPassword(password), role: 'admin',
        department: department?.name ?? '', department_id: department?.id ?? null, active: true,
        created_at: nowIso(), last_login_at: nowIso(),
      });
    });
    ctx.setup = null;
    limiter.ok(key);
    if (!cfg.quiet) console.log(`[taskflow] Первоначальная настройка завершена, администратор: ${email}`);
    const user = await userRecords(db).where('users.id', id).first();
    res.status(201).json({ token: signToken(cfg, user), user: publicUser(user) });
  }));

  return r;
}
