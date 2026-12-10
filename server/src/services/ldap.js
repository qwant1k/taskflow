import { Client } from 'ldapts';
import { HttpError, nowIso, insert } from '../util.js';
import { hashPassword, userRecords } from '../auth.js';
import { registerDepartment } from './directories.js';
import { decrypt, loadAd, putSetting } from './settings.js';
import crypto from 'node:crypto';

/* ---------- утилиты LDAP ---------- */

/** Экранирование значения для LDAP-фильтра (RFC 4515) — защита от инъекций вида «*)(...». */
export function escapeFilter(v) {
  return String(v).replace(/[\\*()\0]/g, (c) => `\\${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
}
const guidFilter = (hex) => hex.match(/../g).map((b) => `\\${b}`).join('');

/** «KFGD\ivanov» → «ivanov»; «ivanov@kfgd.kz» оставляем как есть (ищется по UPN/mail). */
export function normalizeLogin(raw) {
  let s = String(raw || '').trim();
  if (s.includes('\\')) s = s.slice(s.lastIndexOf('\\') + 1);
  return s;
}

/** Первое значение CN из DN: «CN=Иванов\, Иван,OU=...» → «Иванов, Иван». */
export function dnCn(dn) {
  const m = /^\s*CN=((?:\\.|[^,])+)/i.exec(String(dn || ''));
  return m ? m[1].replace(/\\(.)/g, '$1') : '';
}

const first = (v) => (Array.isArray(v) ? v[0] : v) ?? '';
const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const bufHex = (v) => { const b = first(v); return Buffer.isBuffer(b) ? b.toString('hex') : b ? String(b) : ''; };
/** Атрибуты читаем без учёта регистра имени. */
const pick = (entry, name) => {
  if (!name) return undefined;
  const key = Object.keys(entry).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? entry[key] : undefined;
};

const AD_ERRORS = {
  '52e': 'Неверный логин или пароль',
  525: 'Неверный логин или пароль',
  530: 'Вход в это время запрещён политикой домена',
  531: 'Вход с этого компьютера запрещён политикой домена',
  532: 'Срок действия пароля истёк — смените пароль в Windows и повторите вход',
  533: 'Учётная запись отключена в Active Directory',
  701: 'Срок действия учётной записи истёк',
  773: 'Необходимо сменить пароль — сделайте это в Windows и повторите вход',
  775: 'Учётная запись заблокирована в Active Directory. Обратитесь в ИТ',
};
export function adErrorText(e) {
  const code = /data ([0-9a-f]{3})/i.exec(e?.message || '')?.[1]?.toLowerCase();
  if (code && AD_ERRORS[code]) return AD_ERRORS[code];
  if (e?.code === 49 || /InvalidCredentials/i.test(e?.name || '')) return 'Неверный логин или пароль';
  return null;
}

function techError(e) {
  const m = e?.message || String(e);
  if (e?.code === 34 || /InvalidDNSyntax/i.test(e?.name || '')) return 'некорректный формат имени (DN) — проверьте логин служебной учётной записи и Base DN';
  if (e?.code === 32) return 'объект не найден — проверьте Base DN';
  if (/ECONNREFUSED/.test(m)) return 'соединение отклонено (адрес/порт недоступны)';
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return 'имя сервера не найдено в DNS';
  if (/timeout|ETIMEDOUT/i.test(m)) return 'истекло время ожидания (сетевой доступ к контроллеру закрыт?)';
  if (/certificate|self.signed|unable to verify|CERT_/i.test(m)) return `ошибка сертификата: ${m}. Добавьте корневой сертификат УЦ в настройках`;
  if (e?.code === 49 || /InvalidCredentials|data 52e/i.test(m)) {
    const t = adErrorText(e);
    return `служебная учётная запись: ${t && t !== AD_ERRORS['52e'] ? t.toLowerCase() : 'неверный логин или пароль'}`;
  }
  return m;
}

/* ---------- соединение ---------- */

function servicePassword(ctx, ad) {
  if (ad.bind_password !== undefined) return ad.bind_password; // черновик из формы проверки
  const p = decrypt(ctx.cfg, ad.bind_password_enc);
  if (p === null) throw new HttpError(503, 'Пароль служебной учётной записи AD не читается (сменился ключ шифрования). Введите его заново в настройках.');
  return p;
}

async function connect(ad) {
  const tlsOptions = { rejectUnauthorized: ad.tls_verify !== false };
  if (ad.ca_cert?.trim()) tlsOptions.ca = [ad.ca_cert.trim()];
  const secure = /^ldaps:/i.test(ad.url);
  // TLS-параметры передаём только для ldaps:// — иначе клиент начнёт TLS на обычном порту
  const client = new Client({ url: ad.url, timeout: Number(ad.timeout_ms) || 8000, connectTimeout: Number(ad.timeout_ms) || 8000, ...(secure ? { tlsOptions } : {}) });
  if (ad.start_tls && !secure) await client.startTLS(tlsOptions);
  return client;
}

async function serviceClient(ctx, ad) {
  if (!ad.url) throw new HttpError(503, 'Не указан адрес контроллера домена');
  const client = await connect(ad);
  try {
    if (!ad.bind_dn) throw new Error('не указана служебная учётная запись');
    const pw = servicePassword(ctx, ad);
    if (!pw) throw new Error('не задан пароль служебной учётной записи');
    await client.bind(ad.bind_dn, pw);
    return client;
  } catch (e) {
    await client.unbind().catch(() => {});
    if (e instanceof HttpError) throw e;
    throw new HttpError(503, `Не удалось подключиться к AD: ${techError(e)}`);
  }
}

const attrsOf = (ad) => [...new Set(['distinguishedName', 'objectGUID', 'sAMAccountName', 'userPrincipalName', 'userAccountControl', 'memberOf',
  ad.attr_name, ad.attr_title, ad.attr_department, ad.attr_email, ad.attr_phone, ad.attr_manager].filter(Boolean))];

async function search(client, ad, filter, { bulk = false } = {}) {
  // постраничная выдача нужна только для массовых запросов (в AD по умолчанию не больше 1000 записей за раз)
  const paged = bulk && ad.paged !== false ? { pageSize: 500 } : undefined;
  const { searchEntries } = await client.search(ad.base_dn, {
    scope: 'sub', filter, attributes: attrsOf(ad), explicitBufferAttributes: ['objectGUID'], sizeLimit: bulk ? 0 : 10, ...(paged ? { paged } : {}),
  });
  return searchEntries;
}

export function mapEntry(ad, e) {
  const uac = Number(first(pick(e, 'userAccountControl')) || 0);
  return {
    dn: e.dn,
    guid: bufHex(pick(e, 'objectGUID')),
    username: String(first(pick(e, 'sAMAccountName')) || ''),
    upn: String(first(pick(e, 'userPrincipalName')) || ''),
    name: String(first(pick(e, ad.attr_name)) || first(pick(e, 'sAMAccountName')) || '').trim(),
    title: String(first(pick(e, ad.attr_title)) || '').trim(),
    department: String(first(pick(e, ad.attr_department)) || '').trim(),
    email: String(first(pick(e, ad.attr_email)) || '').trim().toLowerCase(),
    phone: String(first(pick(e, ad.attr_phone)) || '').trim(),
    manager_name: dnCn(first(pick(e, ad.attr_manager))),
    groups: list(pick(e, 'memberOf')).map(String),
    disabled: (uac & 2) === 2, // ACCOUNTDISABLE
  };
}

const splitGroups = (s) => String(s || '').split(/[;\n]/).map((x) => x.trim()).filter(Boolean);
const groupMatches = (dns, wanted) => splitGroups(wanted).some((w) => (w.includes('=')
  ? dns.some((d) => d.toLowerCase() === w.toLowerCase())
  : dns.some((d) => dnCn(d).toLowerCase() === w.toLowerCase())));

export const groupsConfigured = (ad) => !!(splitGroups(ad.group_admin).length || splitGroups(ad.group_manager).length || splitGroups(ad.group_employee).length);

/** Роль по группам. undefined — группы не настроены; null — доступа нет. */
export function roleFor(ad, groups) {
  if (!groupsConfigured(ad)) return undefined;
  if (groupMatches(groups, ad.group_admin)) return 'admin';
  if (groupMatches(groups, ad.group_manager)) return 'manager';
  if (groupMatches(groups, ad.group_employee)) return 'employee';
  return ad.default_role === 'none' ? null : ad.default_role;
}

async function nestedGroups(client, ad, dn) {
  const { searchEntries } = await client.search(ad.base_dn, {
    scope: 'sub', filter: `(&(objectClass=group)(member:1.2.840.113556.1.4.1941:=${escapeFilter(dn)}))`, attributes: ['cn'], sizeLimit: 1000,
  });
  return searchEntries.map((g) => g.dn);
}

async function withGroups(client, ad, m) {
  if (ad.nested_groups) {
    try { m.groups = [...new Set([...m.groups, ...(await nestedGroups(client, ad, m.dn))])]; } catch { /* оставляем прямые группы */ }
  }
  return m;
}

/* ---------- вход ---------- */

export async function adAuthenticate(ctx, ad, rawLogin, password) {
  const login = normalizeLogin(rawLogin);
  if (!login || !password) throw new HttpError(401, 'Неверный логин или пароль'); // пустой пароль AD воспринимает как анонимный вход
  const client = await serviceClient(ctx, ad);
  let m;
  try {
    const found = await search(client, ad, ad.user_filter.split('{{login}}').join(escapeFilter(login)));
    if (found.length !== 1) throw new HttpError(401, 'Неверный логин или пароль');
    m = mapEntry(ad, found[0]);
    if (m.disabled) throw new HttpError(401, AD_ERRORS[533]);
    await withGroups(client, ad, m);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(503, `Ошибка запроса к AD: ${techError(e)}`);
  } finally {
    await client.unbind().catch(() => {});
  }
  // проверка пароля — отдельным соединением от имени самого пользователя
  const userClient = await connect(ad).catch((e) => { throw new HttpError(503, `Не удалось подключиться к AD: ${techError(e)}`); });
  try {
    await userClient.bind(m.dn, password);
  } catch (e) {
    const text = adErrorText(e);
    if (text) throw new HttpError(401, text);
    throw new HttpError(503, `Ошибка проверки пароля в AD: ${techError(e)}`);
  } finally {
    await userClient.unbind().catch(() => {});
  }
  return m;
}

/**
 * Создаёт или обновляет пользователя по данным AD. Сопоставление: objectGUID → логин → email
 * (так локальные учётки пилота привязываются к доменным без потери истории).
 */
export async function upsertFromAd(ctx, ad, m, { reason = 'login' } = {}) {
  const { db, cfg } = ctx;
  const role = roleFor(ad, m.groups);
  const breakGlass = cfg.adminEmail.toLowerCase();
  let user = m.guid ? await db('users').where({ ad_guid: m.guid }).first() : null;
  if (!user && m.username) user = await db('users').whereRaw('lower(username) = ?', [m.username.toLowerCase()]).andWhere({ auth_source: 'ldap' }).first();
  const email = m.email || m.upn.toLowerCase() || `${m.username.toLowerCase()}@ad.local`;
  if (!user && email !== breakGlass) user = await db('users').where({ email }).first();

  if (role === null && (reason === 'login' || !user)) {
    if (user) await db('users').where({ id: user.id }).update({ last_sync_at: nowIso() });
    if (reason === 'login') throw new HttpError(403, 'Нет доступа к системе: учётная запись не входит в группы TaskFlow. Обратитесь к администратору.');
    return null;
  }
  const fields = {
    name: m.name || m.username, title: m.title, phone: m.phone, manager_name: m.manager_name,
    username: m.username, ad_guid: m.guid || null, ad_dn: m.dn, auth_source: 'ldap',
    ad_disabled: m.disabled || role === null, last_sync_at: nowIso(),
  };
  if (reason === 'login') fields.last_login_at = nowIso();
  // подразделение — через справочник; пустое значение в AD не затирает уже указанное
  if (m.department) {
    const dept = await registerDepartment(db, m.department, 'active');
    fields.department = dept?.name ?? m.department;
    fields.department_id = dept?.id ?? null;
  }
  const emailTaken = async (id) => !!(await db('users').where({ email }).whereNot({ id: id ?? -1 }).first());

  if (user) {
    if (role) fields.role = role;
    if (email !== user.email && !(await emailTaken(user.id)) && email !== breakGlass) fields.email = email;
    await db('users').where({ id: user.id }).update(fields);
    return userRecords(db).where('users.id', user.id).first();
  }
  const newRole = role || (ad.default_role === 'none' ? null : ad.default_role);
  if (!newRole) {
    if (reason === 'login') throw new HttpError(403, 'Нет доступа к системе. Обратитесь к администратору.');
    return null;
  }
  const id = await insert(db, 'users', {
    ...fields, role: newRole,
    email: (await emailTaken()) ? `${m.username.toLowerCase()}.${m.guid.slice(0, 6) || 'ad'}@ad.local` : email,
    password_hash: hashPassword(crypto.randomBytes(24).toString('base64')), // локальный пароль не используется
    active: true, created_at: nowIso(),
  });
  return userRecords(db).where('users.id', id).first();
}

/* ---------- синхронизация ---------- */

async function resolveGroupDn(client, ad, g) {
  if (g.includes('=')) return g;
  const { searchEntries } = await client.search(ad.base_dn, {
    scope: 'sub', filter: `(&(objectClass=group)(|(cn=${escapeFilter(g)})(sAMAccountName=${escapeFilter(g)})))`, attributes: ['cn'], sizeLimit: 2,
  });
  return searchEntries[0]?.dn || null;
}

let running = null;
export function syncAd(ctx) {
  running ??= doSync(ctx).finally(() => { running = null; });
  return running;
}

async function doSync(ctx) {
  const { db, cfg } = ctx;
  const ad = await loadAd(ctx);
  const stat = { at: nowIso(), ok: false, checked: 0, updated: 0, created: 0, disabled: 0, error: null };
  if (cfg.authForceLocal || ad.mode === 'local') {
    stat.error = 'Вход через AD выключен';
    return stat;
  }
  let client;
  try {
    client = await serviceClient(ctx, ad);
    const known = await db('users').where({ auth_source: 'ldap' });
    for (const u of known) {
      stat.checked += 1;
      const found = u.ad_guid ? await search(client, ad, `(objectGUID=${guidFilter(u.ad_guid)})`) : [];
      if (!found.length) {
        if (!u.ad_disabled) { await db('users').where({ id: u.id }).update({ ad_disabled: true, last_sync_at: nowIso() }); stat.disabled += 1; }
        continue;
      }
      const m = await withGroups(client, ad, mapEntry(ad, found[0]));
      const before = u.ad_disabled;
      const after = await upsertFromAd(ctx, ad, m, { reason: 'sync' });
      if (!before && after?.ad_disabled) stat.disabled += 1;
      else stat.updated += 1;
    }
    if (ad.import_members) {
      const seen = new Set(known.map((u) => u.ad_guid));
      for (const g of [ad.group_admin, ad.group_manager, ad.group_employee].flatMap(splitGroups)) {
        const dn = await resolveGroupDn(client, ad, g);
        if (!dn) continue;
        const rule = ad.nested_groups ? 'memberOf:1.2.840.113556.1.4.1941:' : 'memberOf';
        for (const e of await search(client, ad, `(&(objectCategory=person)(objectClass=user)(${rule}=${escapeFilter(dn)}))`, { bulk: true })) {
          const m = await withGroups(client, ad, mapEntry(ad, e));
          if (seen.has(m.guid) || m.disabled) continue;
          seen.add(m.guid);
          if (await upsertFromAd(ctx, ad, m, { reason: 'sync' })) stat.created += 1;
        }
      }
    }
    stat.ok = true;
  } catch (e) {
    stat.error = e instanceof HttpError ? e.message : techError(e);
  } finally {
    await client?.unbind().catch(() => {});
  }
  await putSetting(db, 'ad', { ...(await loadAd(ctx)), last_sync: stat });
  return stat;
}

/** Периодическая синхронизация по расписанию из настроек. */
export function startAdScheduler(ctx) {
  const tick = async () => {
    const ad = await loadAd(ctx);
    const hours = Number(ad.sync_interval_hours) || 0;
    if (ctx.cfg.authForceLocal || ad.mode === 'local' || hours <= 0) return;
    const last = ad.last_sync?.at ? Date.parse(ad.last_sync.at) : 0;
    if (Date.now() - last >= hours * 3600 * 1000) await syncAd(ctx);
  };
  let running;
  const t = setInterval(() => {
    if (!running) running = tick().catch(() => {}).finally(() => { running = null; });
  }, ctx.cfg.adCheckIntervalMs);
  t.unref();
  return () => {
    clearInterval(t);
    return running;
  };
}

/* ---------- проверка настроек из админки ---------- */

export async function testAd(ctx, ad, { login, password } = {}) {
  const steps = [];
  const step = (name, ok, detail = '') => { steps.push({ name, ok, detail }); return ok; };
  if (!/^ldaps?:\/\//i.test(ad.url || '')) { step('Адрес сервера', false, 'Укажите адрес вида ldaps://dc01.company.local:636'); return steps; }
  if (ad.url.startsWith('ldap://') && !ad.start_tls) step('Защита канала', false, 'Соединение без шифрования: пароли пойдут открытым текстом. Используйте ldaps:// или StartTLS');
  let client;
  try {
    client = await connect(ad);
    step('Подключение к серверу', true, ad.url.startsWith('ldaps') || ad.start_tls ? 'Защищённое соединение установлено' : 'Соединение установлено');
  } catch (e) {
    step('Подключение к серверу', false, techError(e));
    return steps;
  }
  try {
    const pw = servicePassword(ctx, ad);
    await client.bind(ad.bind_dn, pw);
    step('Вход служебной учётной записи', true, ad.bind_dn);
  } catch (e) {
    step('Вход служебной учётной записи', false, e instanceof HttpError ? e.message : techError(e));
    await client.unbind().catch(() => {});
    return steps;
  }
  try {
    const { searchEntries } = await client.search(ad.base_dn, { scope: 'base', filter: '(objectClass=*)', attributes: ['distinguishedName'] });
    step('Каталог поиска (Base DN)', searchEntries.length > 0, searchEntries.length ? ad.base_dn : 'Контейнер не найден');
  } catch (e) {
    step('Каталог поиска (Base DN)', false, techError(e));
  }
  for (const [label, g] of [['администраторов', ad.group_admin], ['руководителей', ad.group_manager], ['сотрудников', ad.group_employee]]) {
    for (const one of splitGroups(g)) {
      try {
        const dn = await resolveGroupDn(client, ad, one);
        step(`Группа ${label}: ${one}`, !!dn, dn || 'группа не найдена');
      } catch (e) { step(`Группа ${label}: ${one}`, false, techError(e)); }
    }
  }
  if (login) {
    try {
      const found = await search(client, ad, ad.user_filter.split('{{login}}').join(escapeFilter(normalizeLogin(login))));
      if (found.length !== 1) {
        step(`Поиск пользователя «${login}»`, false, found.length ? 'найдено несколько записей — уточните фильтр' : 'не найден');
      } else {
        const m = await withGroups(client, ad, mapEntry(ad, found[0]));
        const role = roleFor(ad, m.groups);
        const RU = { admin: 'Администратор', manager: 'Руководитель', employee: 'Сотрудник', requester: 'Заказчик', none: 'нет доступа' };
        const roleText = role === undefined ? `группы не настроены → новым: ${RU[ad.default_role]}` : role === null ? 'нет доступа (не входит в группы)' : RU[role];
        step(`Поиск пользователя «${login}»`, true, '');
        steps[steps.length - 1].user = {
          name: m.name, title: m.title || '—', department: m.department || '—', email: m.email || '—', phone: m.phone || '—',
          manager: m.manager_name || '—', groups: m.groups.map(dnCn).join(', ') || '—', role: roleText, disabled: m.disabled,
        };
        if (password) {
          const uc = await connect(ad);
          try { await uc.bind(m.dn, password); step('Проверка пароля пользователя', true, 'Пароль принят'); }
          catch (e) { step('Проверка пароля пользователя', false, adErrorText(e) || techError(e)); }
          finally { await uc.unbind().catch(() => {}); }
        }
      }
    } catch (e) {
      step(`Поиск пользователя «${login}»`, false, techError(e));
    }
  }
  await client.unbind().catch(() => {});
  return steps;
}
