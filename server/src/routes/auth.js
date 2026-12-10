import { Router } from 'express';
import { wrap, bad, HttpError, insert, nowIso } from '../util.js';
import { checkPassword, hashPassword, signToken, publicUser, userRecords, loginLimiter } from '../auth.js';
import { ROLES } from '../constants.js';
import { registerDepartment } from '../services/directories.js';
import { loadAd, adPublic, putSetting, encrypt, AD_DEFAULTS } from '../services/settings.js';
import { adAuthenticate, upsertFromAd, syncAd, testAd, groupsConfigured } from '../services/ldap.js';

export default function authRoutes(ctx, { authenticate, requireRole }) {
  const r = Router();
  const { db, cfg } = ctx;
  const limiter = loginLimiter();

  // AD блокирует учётку после N неверных паролей (обычно 5–10), поэтому по одному логину пускаем не больше 5 неудач за 15 минут
  const perLogin = loginLimiter(5);
  const effectiveMode = (ad) => (cfg.authForceLocal ? 'local' : ad.mode);

  r.get('/config', wrap(async (req, res) => {
    res.json({ mode: effectiveMode(await loadAd(ctx)) });
  }));

  r.post('/login', wrap(async (req, res) => {
    const raw = String(req.body.login ?? req.body.email ?? '').trim();
    const password = String(req.body.password || '');
    const id = raw.toLowerCase();
    const key = `${req.ip}|${id}`;
    limiter.check(key);
    perLogin.check(id);
    const fail = (status = 401, msg = 'Неверный логин или пароль') => { limiter.fail(key); perLogin.fail(id); return new HttpError(status, msg); };
    const ad = await loadAd(ctx);
    const mode = effectiveMode(ad);

    // 1) локальная учётная запись (в режиме «только AD» — только для администраторов: аварийный вход)
    const local = await userRecords(db).where({ 'users.email': id, 'users.auth_source': 'local' }).first();
    if (local && (mode !== 'ldap' || local.role === 'admin')) {
      if (!password || !checkPassword(password, local.password_hash)) throw fail();
      if (!local.active) throw fail(403, 'Учётная запись отключена администратором');
      limiter.ok(key); perLogin.ok(id);
      await db('users').where({ id: local.id }).update({ last_login_at: nowIso() });
      return res.json({ token: signToken(cfg, local), user: publicUser(local) });
    }
    if (mode === 'local') throw fail();

    // 2) Active Directory
    let user;
    try {
      const m = await adAuthenticate(ctx, ad, raw, password);
      user = await upsertFromAd(ctx, ad, m, { reason: 'login' });
    } catch (e) {
      if (e instanceof HttpError && e.status === 503) {
        console.error('[ad]', e.message);
        throw new HttpError(503, 'Служба каталога (AD) недоступна. Попробуйте позже или обратитесь к администратору.');
      }
      if (e instanceof HttpError) throw fail(e.status, e.message);
      throw e;
    }
    if (!user.active) throw fail(403, 'Учётная запись отключена администратором системы');
    limiter.ok(key); perLogin.ok(id);
    res.json({ token: signToken(cfg, user), user: publicUser(user) });
  }));

  r.get('/me', authenticate, (req, res) => res.json({ user: publicUser(req.user) }));

  r.post('/change-password', authenticate, wrap(async (req, res) => {
    const { old_password, new_password } = req.body;
    if (req.user.auth_source === 'ldap') throw bad('Пароль доменной учётной записи меняется в Windows (Ctrl+Alt+Del → «Изменить пароль»)');
    if (!checkPassword(String(old_password || ''), req.user.password_hash)) throw bad('Текущий пароль неверен');
    if (String(new_password || '').length < 8) throw bad('Пароль: не менее 8 символов');
    await db('users').where({ id: req.user.id }).update({ password_hash: hashPassword(new_password) });
    res.json({ ok: true });
  }));

  // ---- пользователи ----
  const users = Router();
  users.use(authenticate);

  users.get('/', wrap(async (req, res) => {
    const rows = await userRecords(db).orderBy('users.name');
    const list = rows.map(publicUser);
    // заказчикам не раскрываем состав — только имена и роли для выбора
    res.json(req.user.role === 'requester' ? list.map(({ id, name }) => ({ id, name })) : list);
  }));

  users.post('/', requireRole('admin'), wrap(async (req, res) => {
    const b = req.body;
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^\S+@\S+$/.test(email)) throw bad('Некорректный email');
    if (String(b.password || '').length < 8) throw bad('Пароль: не менее 8 символов');
    if (!ROLES.includes(b.role)) throw bad('Недопустимая роль');
    if (!String(b.name || '').trim()) throw bad('Укажите имя');
    if (await db('users').where({ email }).first()) throw new HttpError(409, 'Пользователь с таким email уже есть');
    const password_hash = hashPassword(b.password);
    const id = await db.transaction(async (trx) => {
      const department = await registerDepartment(trx, b.department, 'active');
      return insert(trx, 'users', {
        email, name: String(b.name).trim(), password_hash, role: b.role,
        department: department?.name ?? '', department_id: department?.id ?? null, active: true, created_at: nowIso(),
      });
    });
    res.status(201).json(publicUser(await userRecords(db).where('users.id', id).first()));
  }));

  users.patch('/:id', requireRole('admin'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    const u = await db('users').where({ id }).first();
    if (!u) throw new HttpError(404, 'Пользователь не найден');
    const b = req.body;
    const upd = {};
    if (u.auth_source === 'ldap' && (b.name !== undefined || b.department !== undefined || b.password)) {
      throw bad('ФИО, подразделение и пароль доменного пользователя берутся из Active Directory');
    }
    if (b.name !== undefined) upd.name = String(b.name).trim();
    if (b.role !== undefined) {
      if (!ROLES.includes(b.role)) throw bad('Недопустимая роль');
      upd.role = b.role;
    }
    if (b.active !== undefined) upd.active = !!b.active;
    if (b.password) {
      if (String(b.password).length < 8) throw bad('Пароль: не менее 8 символов');
      upd.password_hash = hashPassword(b.password);
    }
    if (id === req.user.id && (upd.active === false || (upd.role && upd.role !== 'admin'))) {
      throw bad('Нельзя отключить или понизить самого себя');
    }
    await db.transaction(async (trx) => {
      if (b.department !== undefined) {
        const department = await registerDepartment(trx, b.department, 'active');
        upd.department = department?.name ?? '';
        upd.department_id = department?.id ?? null;
      }
      if (Object.keys(upd).length) await trx('users').where({ id }).update(upd);
    });
    res.json(publicUser(await userRecords(db).where('users.id', id).first()));
  }));

  // ---- настройки Active Directory (только администратор) ----
  const adm = Router();
  adm.use(authenticate, requireRole('admin'));
  const MODES = ['local', 'both', 'ldap'];
  const ATTR = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;

  /** Проверка и нормализация того, что пришло из формы. */
  function cleanAd(b, current) {
    const out = { ...current };
    const str = (k, max = 1000) => { if (b[k] !== undefined) out[k] = String(b[k] ?? '').trim().slice(0, max); };
    ['url', 'bind_dn', 'base_dn', 'user_filter', 'group_admin', 'group_manager', 'group_employee'].forEach((k) => str(k));
    str('ca_cert', 20000);
    for (const k of ['attr_name', 'attr_title', 'attr_department', 'attr_email', 'attr_phone', 'attr_manager']) {
      if (b[k] !== undefined) {
        const v = String(b[k] || '').trim();
        if (v && !ATTR.test(v)) throw bad(`Недопустимое имя атрибута: ${v}`);
        out[k] = v || AD_DEFAULTS[k];
      }
    }
    for (const k of ['start_tls', 'tls_verify', 'nested_groups', 'import_members']) if (b[k] !== undefined) out[k] = !!b[k];
    if (b.mode !== undefined) { if (!MODES.includes(b.mode)) throw bad('Недопустимый режим входа'); out.mode = b.mode; }
    if (b.default_role !== undefined) {
      if (!['requester', 'employee', 'none'].includes(b.default_role)) throw bad('Недопустимая роль по умолчанию');
      out.default_role = b.default_role;
    }
    if (b.timeout_ms !== undefined) out.timeout_ms = Math.min(60000, Math.max(1000, Number(b.timeout_ms) || 8000));
    if (b.sync_interval_hours !== undefined) out.sync_interval_hours = Math.min(720, Math.max(0, Number(b.sync_interval_hours) || 0));
    if (out.url && !/^ldaps?:\/\/[^\s/]+/i.test(out.url)) throw bad('Адрес сервера: ldaps://сервер:636 или ldap://сервер:389');
    if (!out.user_filter.startsWith('(') || !out.user_filter.includes('{{login}}')) throw bad('Фильтр поиска должен начинаться с «(» и содержать {{login}}');
    return out;
  }

  adm.get('/ad', wrap(async (req, res) => {
    const ad = await loadAd(ctx);
    const counts = await db('users').where({ auth_source: 'ldap' }).select(db.raw('count(*) as n')).first();
    res.json({ ...adPublic(cfg, ad), ad_users: Number(counts?.n || 0), defaults: { user_filter: AD_DEFAULTS.user_filter } });
  }));

  adm.put('/ad', wrap(async (req, res) => {
    const cur = await loadAd(ctx);
    const next = cleanAd(req.body, cur);
    if (req.body.bind_password) next.bind_password_enc = encrypt(cfg, String(req.body.bind_password));
    if (req.body.clear_bind_password) next.bind_password_enc = '';
    if (next.mode !== 'local') {
      const miss = [['url', 'адрес сервера'], ['bind_dn', 'служебная учётная запись'], ['base_dn', 'Base DN']].filter(([k]) => !next[k]).map(([, t]) => t);
      if (!next.bind_password_enc) miss.push('пароль служебной учётной записи');
      if (miss.length) throw bad(`Чтобы включить вход через AD, заполните: ${miss.join(', ')}`);
      if (next.default_role === 'none' && !groupsConfigured(next)) throw bad('Роль по умолчанию «нет доступа» требует указать хотя бы одну группу');
    }
    await putSetting(db, 'ad', next, req.user.id);
    res.json({ ...adPublic(cfg, next) });
  }));

  // Проверка: можно передать несохранённые значения формы; пустой пароль — берём сохранённый.
  adm.post('/ad/test', wrap(async (req, res) => {
    const cur = await loadAd(ctx);
    const draft = cleanAd(req.body.settings || {}, cur);
    if (req.body.settings?.bind_password) draft.bind_password = String(req.body.settings.bind_password);
    const steps = await testAd(ctx, draft, { login: String(req.body.login || '').trim(), password: String(req.body.password || '') });
    res.json({ ok: steps.every((s) => s.ok), steps });
  }));

  adm.post('/ad/sync', wrap(async (req, res) => {
    res.json(await syncAd(ctx));
  }));

  return { auth: r, users, admin: adm };
}
