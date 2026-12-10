import { useState } from 'react';
import { api, toast } from '../api.js';
import { useAuth } from '../auth.js';
import { Badge, Field, Modal, useData } from '../ui.jsx';

const ENDPOINT = '/api/admin/database';
const ENGINES = {
  'better-sqlite3': { label: 'SQLite' },
  pg: { label: 'PostgreSQL', port: 5432 },
  mssql: { label: 'SQL Server', port: 1433 },
};

function connectionPreview(form, includePassword) {
  if (!form.name) return '';
  const name = encodeURIComponent(form.name.trim());
  if (form.engine === 'better-sqlite3') {
    const file = name.replace(/\.sqlite$/i, '');
    return `sqlite:${file}.sqlite`;
  }
  if (!form.host || !form.port || !form.user) return '';
  try {
    const url = new URL(`${form.engine === 'pg' ? 'postgresql' : 'mssql'}://${form.host.trim()}:${form.port}/`);
    url.username = encodeURIComponent(form.user.trim());
    url.password = includePassword ? encodeURIComponent(form.password) : '********';
    url.pathname = `/${name}`;
    if (form.engine === 'pg' && form.requireTls) url.searchParams.set('sslmode', 'verify-full');
    if (form.engine === 'mssql' && form.trustServerCertificate) url.searchParams.set('trustServerCertificate', 'true');
    return url.href;
  } catch { return ''; }
}

function DatabaseForm({ settings }) {
  const { user, logout } = useAuth();
  const [form, setForm] = useState({
    engine: settings.current.engine, name: '', host: settings.current.host || 'localhost',
    port: settings.current.port || '', user: settings.current.user || '', password: '',
    requireTls: true, trustServerCertificate: false, adminEmail: user.email, adminPassword: '',
  });
  const [mode, setMode] = useState('create');
  const [confirm, setConfirm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const sqlite = form.engine === 'better-sqlite3';
  const preview = connectionPreview(form, false);
  const engine = ENGINES[form.engine];
  const set = (key, value) => setForm((previous) => ({ ...previous, [key]: value }));
  const field = (key) => ({
    value: form[key],
    onChange: (event) => set(key, event.target.value),
  });
  const changeEngine = (value) => setForm((previous) => ({
    ...previous, engine: value, port: ENGINES[value].port || '', password: '',
  }));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(connectionPreview(form, true));
      toast('Строка подключения скопирована', 'ok');
    } catch { toast('Копирование недоступно в этом браузере'); }
  };
  const switchDatabase = async () => {
    setSaving(true);
    setError('');
    try {
      const result = await api.post(ENDPOINT, confirm === 'startup' ? { mode: confirm } : { ...form, mode: confirm });
      if (result.changed) logout();
      else { setConfirm(null); toast('Это подключение уже используется', 'ok'); }
    } catch (err) {
      setError(err.message);
    } finally { setSaving(false); }
  };
  const close = () => { if (!saving) { setConfirm(null); setError(''); } };
  const target = confirm === 'startup' ? settings.startup : { label: engine.label, name: form.name };

  return <>
    <section className="card database-current">
      <div><h2>Активная база</h2><div className="row wrap"><Badge tone="ok">{settings.current.label}</Badge>
        <b>{settings.current.name}</b>{settings.current.host && <span className="muted">{settings.current.host}:{settings.current.port}</span>}
      </div></div>
      {!settings.usingStartup && (
        <button type="button" className="btn" onClick={() => setConfirm('startup')}>Вернуть исходное подключение</button>
      )}
    </section>
    <form className="card database-form" onSubmit={(event) => { event.preventDefault(); setConfirm(mode); }}>
      <div className="form-grid">
        <Field label="Тип базы данных"><select value={form.engine} onChange={(event) => changeEngine(event.target.value)}>
          {Object.entries(ENGINES).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
        </select></Field>
        <Field label="Действие"><select value={mode} onChange={(event) => setMode(event.target.value)}>
          <option value="create">Создать новую базу</option>
          <option value="connect">Подключить существующую базу TaskFlow</option>
        </select></Field>
        <Field label="Имя базы" hint={sqlite ? 'SQLite хранится в файле на сервере TaskFlow.' : undefined}>
          <input required maxLength={sqlite ? 70 : 63} placeholder="taskflow" {...field('name')} />
        </Field>
        {!sqlite && <>
          <Field label="Сервер"><input required placeholder="localhost" {...field('host')} /></Field>
          <Field label="Порт"><input type="number" min="1" max="65535" required {...field('port')} /></Field>
          <Field label="Логин базы"><input required autoComplete="off" {...field('user')} /></Field>
          <Field label="Пароль базы"><input type="password" required autoComplete="new-password" {...field('password')} /></Field>
        </>}
      </div>
      {form.engine === 'pg' && <label className="database-check">
        <input type="checkbox" checked={form.requireTls} onChange={(event) => set('requireTls', event.target.checked)} /> Использовать TLS с проверкой сертификата
      </label>}
      {form.engine === 'mssql' && <label className="database-check">
        <input type="checkbox" checked={form.trustServerCertificate} onChange={(event) => set('trustServerCertificate', event.target.checked)} /> Доверять сертификату SQL Server (для тестовой среды)
      </label>}
      {preview && <div className="database-preview">
        <Field label={sqlite ? 'Файл подключения' : 'Строка подключения'}><input readOnly value={preview} /></Field>
        {!sqlite && <button type="button" className="btn" onClick={copy} disabled={!form.password}>Копировать с паролем</button>}
      </div>}
      {mode === 'create' && <>
        <h3>Администратор новой базы</h3>
        <div className="form-grid">
          <Field label="Email администратора"><input type="email" required autoComplete="off" {...field('adminEmail')} /></Field>
          <Field label="Пароль администратора"><input type="password" required minLength={8} autoComplete="new-password" {...field('adminPassword')} /></Field>
        </div>
        {!sqlite && <p className="muted small">Логину базы нужны права на создание базы и её таблиц.</p>}
      </>}
      <button className="btn primary" type="submit">{mode === 'create' ? 'Создать и подключиться' : 'Подключиться'}</button>
    </form>
    {confirm && <Modal title={confirm === 'create' ? 'Создание и подключение' : 'Смена базы данных'} onClose={close}
      footer={<>
        <button className="btn" disabled={saving} onClick={close}>Отмена</button>
        <button className="btn primary" disabled={saving} onClick={switchDatabase}>{saving ? 'Подключение…' : 'Подтвердить'}</button>
      </>}>
      <p><b>{target.label} · {target.name}</b></p>
      <p>Подключение меняется для всех пользователей. После переключения потребуется войти с учётной записью выбранной базы.</p>
      {confirm === 'create' && <p className="muted">Будет создана пустая база. Задачи и настройки останутся в прежней базе.</p>}
      {error && <p className="badge bad" role="alert">{error}</p>}
    </Modal>}
  </>;
}

export default function DatabaseSettings() {
  const { data, error } = useData(() => api.get(ENDPOINT), []);
  if (error) return <div className="badge bad" role="alert">{error}</div>;
  if (!data) return <div className="muted">Загрузка подключения…</div>;
  return <DatabaseForm settings={data} />;
}
