import { useEffect, useState } from 'react';
import { api, notifyChange, safe, toast } from '../api.js';
import { Badge, Field, Icon, fmtDateTime, useData } from '../ui.jsx';

const MODES = [
  ['local', 'Только локальные', 'Логины и пароли заводятся в TaskFlow. AD не используется.'],
  ['both', 'Локальные + AD', 'Сотрудники входят под учётной записью Windows, локальные учётки тоже работают. Удобно на время перехода.'],
  ['ldap', 'Только AD', 'Входят только доменные пользователи. Локальный вход остаётся лишь для администраторов — на случай недоступности AD.'],
];

const ATTRS = [
  ['attr_name', 'ФИО', 'displayName'], ['attr_title', 'Должность', 'title'], ['attr_department', 'Подразделение', 'department'],
  ['attr_email', 'Почта', 'mail'], ['attr_phone', 'Телефон', 'telephoneNumber'], ['attr_manager', 'Руководитель', 'manager'],
];

function Section({ n, title, hint, children }) {
  return (
    <div className="card ad-section">
      <div className="ad-sec-head"><span className="ad-n">{n}</span><div><h3>{title}</h3>{hint && <div className="muted small">{hint}</div>}</div></div>
      {children}
    </div>
  );
}

function Steps({ result }) {
  if (!result) return null;
  return (
    <div className="ad-steps">
      {result.steps.map((s, i) => (
        <div key={i} className={`ad-step ${s.ok ? 'ok' : 'fail'}`} style={{ animationDelay: `${i * 70}ms` }}>
          <span className="ad-dot">{s.ok ? <Icon n="logo" size={12} /> : <Icon n="x" size={12} />}</span>
          <div className="grow">
            <b>{s.name}</b>{s.detail && <div className="small muted">{s.detail}</div>}
            {s.user && (
              <div className="ad-user">
                {[['ФИО', s.user.name], ['Должность', s.user.title], ['Подразделение', s.user.department], ['Почта', s.user.email], ['Телефон', s.user.phone],
                  ['Руководитель', s.user.manager], ['Группы', s.user.groups], ['Роль в TaskFlow', s.user.role]].map(([k, v]) => (
                  <div key={k}><span className="muted small">{k}</span><div>{v}</div></div>
                ))}
                {s.user.disabled && <Badge tone="bad">учётная запись отключена в AD</Badge>}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function AdSettings() {
  const { data, reload } = useData(() => api.get('/api/admin/ad'), []);
  const [f, setF] = useState(null);
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState('');
  const [test, setTest] = useState(null);
  const [probe, setProbe] = useState({ login: '', password: '' });

  useEffect(() => { if (data && !f) setF(data); }, [data, f]);
  if (!f) return null;

  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const body = () => ({ ...f, bind_password: pw || undefined });
  const insecure = /^ldap:\/\//i.test(f.url || '') && !f.start_tls;

  const run = async (name, fn) => { setBusy(name); try { await fn(); } finally { setBusy(''); } };
  const save = () => run('save', async () => {
    const r = await safe(api.put('/api/admin/ad', body()));
    if (r) { setF(r); setPw(''); toast('Настройки AD сохранены', 'ok'); reload(); }
  });
  const check = () => run('test', async () => {
    setTest(null);
    const r = await safe(api.post('/api/admin/ad/test', { settings: body(), login: probe.login, password: probe.password }));
    if (r) setTest(r);
  });
  const sync = () => run('sync', async () => {
    const r = await safe(api.post('/api/admin/ad/sync', {}));
    if (r) {
      toast(r.ok ? `Синхронизация: обновлено ${r.updated}, добавлено ${r.created}, заблокировано ${r.disabled}` : `Синхронизация не выполнена: ${r.error}`, r.ok ? 'ok' : 'error');
      setF((x) => ({ ...x, last_sync: r }));
      notifyChange();
    }
  });
  const ls = f.last_sync;

  return (
    <div className="ad-grid">
      <div className="col" style={{ gap: 16 }}>
        {f.force_local && <div className="card ad-warn"><b>Включён аварийный режим AUTH_FORCE_LOCAL</b> — сервер принимает только локальные учётные записи, пока переменная не будет убрана.</div>}

        <Section n="1" title="Режим входа">
          <div className="ad-modes">
            {MODES.map(([k, t, d]) => (
              <label key={k} className={`ad-mode ${f.mode === k ? 'on' : ''}`}>
                <input type="radio" name="mode" value={k} checked={f.mode === k} onChange={set('mode')} />
                <b>{t}</b><span className="small muted">{d}</span>
              </label>
            ))}
          </div>
        </Section>

        <Section n="2" title="Подключение к контроллеру домена" hint="Рекомендуется ldaps:// (порт 636) — пароли передаются только по защищённому каналу.">
          <div className="form-grid">
            <Field label="Адрес сервера"><input type="text" value={f.url} onChange={set('url')} placeholder="ldaps://dc01.kfgd.local:636" /></Field>
            <Field label="Таймаут, мс"><input type="number" min="1000" step="1000" value={f.timeout_ms} onChange={set('timeout_ms')} /></Field>
          </div>
          {insecure && <div className="ad-warn small">Соединение без шифрования: пароли сотрудников пойдут по сети открытым текстом. Используйте ldaps:// или включите StartTLS.</div>}
          <div className="row wrap" style={{ gap: 18, margin: '4px 0 12px' }}>
            <label className="row"><input type="checkbox" checked={!!f.start_tls} onChange={set('start_tls')} /> StartTLS (для ldap:// на порту 389)</label>
            <label className="row"><input type="checkbox" checked={!!f.tls_verify} onChange={set('tls_verify')} /> Проверять сертификат сервера</label>
          </div>
          <Field label="Корневой сертификат внутреннего УЦ (PEM)" hint="Нужен, если сертификат контроллера выпущен вашим УЦ. Вставьте текст от -----BEGIN CERTIFICATE----- до -----END CERTIFICATE-----">
            <textarea value={f.ca_cert} onChange={set('ca_cert')} placeholder="-----BEGIN CERTIFICATE-----" style={{ minHeight: 70, fontFamily: 'var(--mono)', fontSize: 12 }} />
          </Field>
        </Section>

        <Section n="3" title="Служебная учётная запись" hint="Отдельная учётка с правом только чтения каталога. Пароль хранится в зашифрованном виде и не показывается.">
          <div className="form-grid">
            <Field label="Логин (DN или UPN)"><input type="text" value={f.bind_dn} onChange={set('bind_dn')} placeholder="svc-taskflow@kfgd.local" autoComplete="off" /></Field>
            <Field label="Пароль" hint={f.bind_password_unreadable ? 'Сохранённый пароль не читается (сменился ключ) — введите заново' : f.has_bind_password ? 'Сохранён. Оставьте пустым, чтобы не менять' : 'Не задан'}>
              <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder={f.has_bind_password ? '••••••••' : ''} autoComplete="new-password" />
            </Field>
          </div>
        </Section>

        <Section n="4" title="Где искать пользователей">
          <Field label="Base DN — контейнер поиска"><input type="text" value={f.base_dn} onChange={set('base_dn')} placeholder="OU=Users,DC=kfgd,DC=local" /></Field>
          <Field label="Фильтр поиска" hint="{{login}} заменяется на введённый логин (с экранированием). Можно сузить, например добавить (memberOf=...)">
            <div className="row"><input type="text" value={f.user_filter} onChange={set('user_filter')} style={{ fontFamily: 'var(--mono)', fontSize: 12 }} />
              <button type="button" className="btn sm" onClick={() => setF((x) => ({ ...x, user_filter: data.defaults.user_filter }))}>По умолчанию</button></div>
          </Field>
        </Section>

        <Section n="5" title="Какие поля брать из AD" hint="Имена атрибутов AD. Значения обновляются при каждом входе и при синхронизации; вручную в TaskFlow их не правят.">
          <div className="ad-attrs">
            {ATTRS.map(([k, label, ph]) => <Field key={k} label={label}><input type="text" value={f[k]} onChange={set(k)} placeholder={ph} /></Field>)}
          </div>
        </Section>

        <Section n="6" title="Роли по группам AD" hint="Имя группы (CN) или полный DN; несколько — через «;». Проверка по порядку: администратор → руководитель → сотрудник.">
          <div className="form-grid">
            <Field label="Администраторы"><input type="text" value={f.group_admin} onChange={set('group_admin')} placeholder="TaskFlow-Admins" /></Field>
            <Field label="Руководители"><input type="text" value={f.group_manager} onChange={set('group_manager')} placeholder="TaskFlow-Managers" /></Field>
            <Field label="Сотрудники"><input type="text" value={f.group_employee} onChange={set('group_employee')} placeholder="TaskFlow-Staff" /></Field>
            <Field label="Если пользователь не в группах">
              <select value={f.default_role} onChange={set('default_role')}>
                <option value="requester">Заказчик — может подавать заявки</option>
                <option value="employee">Сотрудник</option>
                <option value="none">Нет доступа</option>
              </select>
            </Field>
          </div>
          <label className="row"><input type="checkbox" checked={!!f.nested_groups} onChange={set('nested_groups')} /> Учитывать вложенные группы</label>
        </Section>

        <Section n="7" title="Синхронизация" hint="Обновляет ФИО, должности и подразделения; блокирует уволенных, отключённых и исключённых из групп.">
          <div className="form-grid">
            <Field label="Автоматически каждые, часов" hint="0 — только вручную"><input type="number" min="0" max="720" value={f.sync_interval_hours} onChange={set('sync_interval_hours')} /></Field>
            <div style={{ alignSelf: 'center' }}>
              <label className="row"><input type="checkbox" checked={!!f.import_members} onChange={set('import_members')} /> Заводить участников групп заранее</label>
              <div className="hint">Чтобы на сотрудника можно было назначить задачу до его первого входа</div>
            </div>
          </div>
        </Section>
      </div>

      <aside className="ad-side">
        <div className="card">
          <h2>Состояние</h2>
          <div className="col" style={{ gap: 10 }}>
            <div className="row"><span className="muted grow">Режим</span><Badge tone={f.mode === 'local' ? 'muted' : 'ok'} stamp>{MODES.find((m) => m[0] === data.mode)?.[1]}</Badge></div>
            <div className="row"><span className="muted grow">Доменных пользователей</span><b>{data.ad_users}</b></div>
            <div className="row"><span className="muted grow">Последняя синхронизация</span><span>{ls ? fmtDateTime(ls.at) : '—'}</span></div>
            {ls && (ls.ok
              ? <div className="small muted">проверено {ls.checked}, добавлено {ls.created}, заблокировано {ls.disabled}</div>
              : <div className="small" style={{ color: 'var(--bad)' }}>{ls.error}</div>)}
          </div>
          <div className="col" style={{ marginTop: 16 }}>
            <button className="btn primary" onClick={save} disabled={!!busy}>{busy === 'save' ? 'Сохранение…' : 'Сохранить настройки'}</button>
            <button className="btn" onClick={sync} disabled={!!busy || data.mode === 'local'}>{busy === 'sync' ? 'Синхронизация…' : 'Синхронизировать сейчас'}</button>
          </div>
        </div>

        <div className="card">
          <h2>Проверка подключения</h2>
          <p className="small muted" style={{ marginTop: 0 }}>Проверяет введённые значения, даже несохранённые. Логин — чтобы посмотреть, какие данные и роль подтянутся; пароль — по желанию.</p>
          <Field label="Тестовый логин"><input type="text" value={probe.login} onChange={(e) => setProbe((p) => ({ ...p, login: e.target.value }))} placeholder="ivanov" autoComplete="off" /></Field>
          <Field label="Его пароль (необязательно)"><input type="password" value={probe.password} onChange={(e) => setProbe((p) => ({ ...p, password: e.target.value }))} autoComplete="new-password" /></Field>
          <button className="btn" style={{ width: '100%' }} onClick={check} disabled={!!busy}>{busy === 'test' ? 'Проверяю…' : 'Проверить подключение'}</button>
          {test && <div className={`ad-verdict ${test.ok ? 'ok' : 'fail'}`}>{test.ok ? 'Всё в порядке' : 'Есть проблемы'}</div>}
          <Steps result={test} />
        </div>
      </aside>
    </div>
  );
}
