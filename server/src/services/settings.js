import crypto from 'node:crypto';
import { nowIso, parseJson } from '../util.js';
import { writeUnique } from '../db-writes.js';

/**
 * Настройки, которые администратор меняет из интерфейса. Хранятся в таблице settings (JSON).
 * Секреты (пароль служебной учётки AD) шифруются AES-256-GCM и никогда не отдаются в браузер.
 */
const keyOf = (cfg) => crypto.createHash('sha256').update(`taskflow-settings|${cfg.settingsKey || cfg.jwtSecret}`).digest();

export function encrypt(cfg, plain) {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyOf(cfg), iv);
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `enc:v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}

export function decrypt(cfg, value) {
  if (!value) return '';
  const [p1, p2, iv, tag, data] = String(value).split(':');
  if (p1 !== 'enc' || p2 !== 'v1') return '';
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', keyOf(cfg), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  } catch {
    return null; // ключ сменился (например, поменяли JWT_SECRET) — пароль нужно ввести заново
  }
}

export const AD_DEFAULTS = {
  mode: 'local',              // local | both | ldap
  url: '',                    // ldaps://dc01.company.local:636
  start_tls: false,
  tls_verify: true,
  ca_cert: '',                // PEM корневого сертификата внутреннего УЦ
  timeout_ms: 8000,
  bind_dn: '',                // svc-taskflow@company.local или CN=...,OU=...,DC=...
  bind_password_enc: '',
  base_dn: '',                // OU=Users,DC=company,DC=local
  user_filter: '(&(objectCategory=person)(objectClass=user)(|(sAMAccountName={{login}})(userPrincipalName={{login}})(mail={{login}})))',
  attr_name: 'displayName',
  attr_title: 'title',
  attr_department: 'department',
  attr_email: 'mail',
  attr_phone: 'telephoneNumber',
  attr_manager: 'manager',
  group_admin: '',
  group_manager: '',
  group_employee: '',
  default_role: 'requester',  // requester | none (none — без группы вход запрещён)
  nested_groups: false,
  sync_interval_hours: 24,    // 0 — без автоматической синхронизации
  import_members: false,      // заводить участников групп заранее, до их первого входа
  last_sync: null,            // итог последней синхронизации
};

export async function getSetting(db, key, fallback) {
  const row = await db('settings').where({ key }).first();
  return row ? parseJson(row.value, fallback) : fallback;
}

export async function putSetting(db, key, value, userId = null) {
  if (key === 'ad' && value && 'paged' in value) { const { paged, ...rest } = value; value = rest; }
  const row = { key, value: JSON.stringify(value), updated_at: nowIso(), updated_by: userId };
  await writeUnique(db, 'settings', row, ['key'], { update: ['value', 'updated_at', 'updated_by'] });
}

export async function loadAd(ctx) {
  const stored = await getSetting(ctx.db, 'ad', {});
  return { ...AD_DEFAULTS, ...stored, paged: ctx.cfg.adPaged };
}

/** Представление для браузера: без секрета, но с признаком, что он сохранён. */
export function adPublic(cfg, ad) {
  const { bind_password_enc: enc, paged, ...rest } = ad;
  const dec = enc ? decrypt(cfg, enc) : '';
  return { ...rest, has_bind_password: !!enc, bind_password_unreadable: !!enc && dec === null, force_local: cfg.authForceLocal };
}
