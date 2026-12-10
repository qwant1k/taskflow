import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, notifyChange, safe, toast } from '../api.js';
import { Badge, Empty, Field, Modal, ROLE_LABEL, fmtDateTime, useData } from '../ui.jsx';
import AdSettings from './AdSettings.jsx';
import DeadlineSettings from './DeadlineSettings.jsx';
import DatabaseSettings from './DatabaseSettings.jsx';
import SearchSelect, { departmentOptions } from '../SearchSelect.jsx';
import { useDirectories } from '../directories.jsx';

const SECTIONS = {
  department: { title: 'Подразделения', create: 'Добавить подразделение', name: 'Название подразделения' },
  task_type: { title: 'Типы задач', create: 'Добавить тип задачи', name: 'Название типа задачи' },
  priority: { title: 'Приоритеты', name: 'Название приоритета' },
  task_status: { title: 'Статусы задач', name: 'Название статуса' },
  users: { title: 'Пользователи' },
  deadlines: { title: 'Сроки и уведомления' },
  ad: { title: 'Active Directory' },
  database: { title: 'База данных' },
};

const STATE_LABEL = { active: 'В справочнике', pending: 'На проверке', archived: 'В архиве' };
const STATE_TONE = { active: 'ok', pending: 'warn', archived: 'muted' };
const searchKey = (text) => text.toLocaleLowerCase('ru').replaceAll('ё', 'е').trim();

function RecordModal({ title, formId, onClose, onSubmit, busy, valid, submitLabel, children }) {
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Отмена</button>
      <button className="btn primary" form={formId} disabled={busy || !valid}>{submitLabel}</button>
    </>}>
      <form id={formId} onSubmit={onSubmit}>{children}</form>
    </Modal>
  );
}

function UserModal({ record, onClose }) {
  const { departments } = useDirectories();
  const isNew = !record.id;
  const ad = record.auth_source === 'ldap';
  const [f, setF] = useState({ name: '', email: '', password: '', role: 'employee', department: '', ...record });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const availableDepartments = departments.includes(f.department) || !f.department
    ? departments : [f.department, ...departments];
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    const { name, role, department, email, password } = f;
    const result = await safe(isNew
      ? api.post('/api/users', { name, role, department, email, password })
      : api.patch(`/api/users/${record.id}`, ad ? { role } : { name, role, department, ...(password ? { password } : {}) }));
    setBusy(false);
    if (result) {
      toast(isNew ? 'Пользователь создан' : 'Пользователь обновлён', 'ok');
      notifyChange();
      onClose();
    }
  };
  return (
    <RecordModal title={isNew ? 'Новый пользователь' : 'Редактирование пользователя'} formId="user-form"
      onClose={onClose} onSubmit={save} busy={busy} valid={!!f.name.trim()} submitLabel={isNew ? 'Создать' : 'Сохранить'}>
      {ad && <p className="muted small" style={{ marginTop: 0 }}>Доменный пользователь ({f.username}): ФИО, подразделение и пароль берутся из Active Directory. Если роли назначаются группами AD, ручная смена роли перезапишется при следующем входе или синхронизации.</p>}
      <Field label="ФИО"><input type="text" required autoFocus maxLength={200} readOnly={ad} value={f.name} onChange={set('name')} /></Field>
      <Field label="Email (логин)"><input type="email" required readOnly={!isNew} maxLength={200} value={f.email} onChange={set('email')} /></Field>
      {!ad && <Field label={isNew ? 'Временный пароль' : 'Новый пароль'} hint={isNew ? 'Не менее 8 символов' : 'Оставьте пустым, чтобы сохранить текущий пароль'}>
        <input type="password" required={isNew} minLength={8} autoComplete="new-password" value={f.password} onChange={set('password')} />
      </Field>}
      <div className="form-grid">
        <Field label="Роль"><select value={f.role} onChange={set('role')}>{Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        {ad ? <Field label="Подразделение"><input type="text" readOnly value={f.department || '—'} /></Field> : <SearchSelect field label="Подразделение" emptyLabel="— без подразделения —" value={f.department || ''}
          options={departmentOptions(availableDepartments)} onChange={(department) => setF((x) => ({ ...x, department }))} />}
      </div>
    </RecordModal>
  );
}

function UserAdmin() {
  const { data, error } = useData(() => api.get('/api/users'), []);
  const [editing, setEditing] = useState(null);
  const [query, setQuery] = useState('');
  const term = searchKey(query);
  const users = (data || []).filter((u) => searchKey(`${u.name} ${u.email} ${u.department || ''} ${u.username || ''} ${u.title || ''}`).includes(term));
  const toggle = async (u) => {
    if (await safe(api.patch(`/api/users/${u.id}`, { active: !u.active }))) notifyChange();
  };
  return (
    <>
      <div className="admin-tools">
        <input type="search" aria-label="Поиск пользователей" placeholder="Имя, email или подразделение" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn primary" onClick={() => setEditing({})}>Добавить пользователя</button>
      </div>
      {error && <div className="badge bad" role="alert">{error}</div>}
      <div className="card flush admin-table">
        <table>
          <thead><tr><th scope="col">ФИО и email</th><th scope="col">Подразделение</th><th scope="col">Вход</th><th scope="col">Роль</th><th scope="col">Статус</th><th scope="col" aria-label="Действия" /></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td><b>{u.name}</b><div className="muted small">{u.title ? `${u.title} · ` : ''}{u.email}</div></td>
                <td>{u.department || '—'}{u.manager_name && <div className="muted small">рук.: {u.manager_name}</div>}</td>
                <td>{u.auth_source === 'ldap'
                  ? <Badge tone="info" title={`Данные из AD, синхронизация: ${fmtDateTime(u.last_sync_at)}`}>AD · {u.username}</Badge>
                  : <Badge>локальный</Badge>}
                  <div className="muted small">{u.last_login_at ? `вход ${fmtDateTime(u.last_login_at)}` : 'не входил'}</div></td>
                <td>{ROLE_LABEL[u.role]}</td>
                <td>{u.ad_disabled ? <Badge tone="bad" title="Отключён, удалён или исключён из групп в AD">Отключён в AD</Badge>
                  : u.active ? <Badge tone="ok">Активен</Badge> : <Badge>Отключён</Badge>}</td>
                <td><div className="admin-actions">
                  <button className="btn sm" onClick={() => setEditing(u)}>Изменить</button>
                  <button className="btn sm" onClick={() => toggle(u)}>{u.active ? 'Отключить' : 'Включить'}</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !users.length && <Empty>Пользователи не найдены</Empty>}
      </div>
      {editing && <UserModal record={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function EntryModal({ section, kind, record, onClose }) {
  const [name, setName] = useState(record.name || '');
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    const result = await safe(record.id
      ? api.patch(`/api/directories/${kind}/${record.id}`, { name })
      : api.post(`/api/directories/${kind}`, { name }));
    setBusy(false);
    if (result) {
      toast('Запись сохранена', 'ok');
      notifyChange();
      onClose();
    }
  };
  return (
    <RecordModal title={record.id ? 'Изменить название' : section.create} formId="directory-form"
      onClose={onClose} onSubmit={save} busy={busy} valid={!!name.trim()} submitLabel="Сохранить">
      <Field label={section.name}><input type="text" required autoFocus maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></Field>
    </RecordModal>
  );
}

function TemplateModal({ entry, onClose }) {
  const { templates = {} } = useDirectories();
  const [fields, setFields] = useState(templates[entry.code] || []);
  const [busy, setBusy] = useState(false);
  const change = (id, patch) => setFields((rows) => rows.map((row) => row.id === id ? { ...row, ...patch } : row));
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    const result = await safe(api.put(`/api/workspace/templates/${entry.code}`, { fields }));
    setBusy(false);
    if (result) { notifyChange(); onClose(); }
  };
  return <RecordModal title={`Шаблон · ${entry.name}`} formId="template-form" onClose={onClose}
    onSubmit={save} busy={busy} valid={fields.every((field) => field.label.trim())} submitLabel="Сохранить">
    {fields.map((field, i) => <div className="template-editor-row" key={field.id}>
      <Field label={`Название поля ${i + 1}`}><input type="text" maxLength={100} required
        value={field.label} onChange={(e) => change(field.id, { label: e.target.value })} /></Field>
      <label className="row"><input type="checkbox" checked={field.required}
        onChange={(e) => change(field.id, { required: e.target.checked })} />Обязательное</label>
      <button type="button" className="btn sm" onClick={() => setFields((rows) => rows.filter((row) => row.id !== field.id))}>Убрать</button>
    </div>)}
    <button type="button" className="btn sm" disabled={fields.length >= 12} onClick={() => setFields((rows) => [
      ...rows, { id: `field-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, label: '', required: false },
    ])}>Добавить поле</button>
  </RecordModal>;
}

function DirectoryAdmin({ kind }) {
  const section = SECTIONS[kind];
  const { data, error } = useData(() => api.get('/api/directories'), []);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(null);
  const [template, setTemplate] = useState(null);
  const [saving, setSaving] = useState(false);
  const term = searchKey(query);
  const entries = (data || []).filter((e) => e.kind === kind && searchKey(e.name).includes(term));
  const directory = kind === 'department' || kind === 'task_type';
  const setState = async (entry, state) => {
    setSaving(true);
    const result = await safe(api.patch(`/api/directories/${kind}/${entry.id}`, { state }));
    setSaving(false);
    if (result) {
      toast(state === 'active' ? 'Запись добавлена в справочник' : 'Запись в архиве', 'ok');
      notifyChange();
    }
  };
  return (
    <>
      {kind === 'department' && <p className="muted">Подразделения, введённые вручную в задачах, появляются здесь со статусом «На проверке».</p>}
      <div className="admin-tools">
        <input type="search" aria-label="Поиск по справочнику" placeholder="Поиск по названию" value={query} onChange={(e) => setQuery(e.target.value)} />
        {section.create && <button className="btn primary" onClick={() => setEditing({})}>{section.create}</button>}
      </div>
      {error && <div className="badge bad" role="alert">{error}</div>}
      <div className="card flush admin-table">
        <table>
          <thead><tr><th scope="col">Название</th>{directory && <th scope="col">Статус</th>}<th scope="col" aria-label="Действия" /></tr></thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td><b>{entry.name}</b></td>
                {directory && <td><Badge tone={STATE_TONE[entry.state]}>{STATE_LABEL[entry.state]}</Badge></td>}
                <td><div className="admin-actions">
                  <button className="btn sm" onClick={() => setEditing(entry)}>Переименовать</button>
                  {kind === 'task_type' && <button className="btn sm" onClick={() => setTemplate(entry)}>Поля шаблона</button>}
                  {!entry.fixed && entry.state !== 'active' &&
                    <button className="btn sm" disabled={saving} onClick={() => setState(entry, 'active')}>В справочник</button>}
                  {!entry.fixed && entry.state !== 'archived' &&
                    <button className="btn sm" disabled={saving} onClick={() => setState(entry, 'archived')}>В архив</button>}
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !entries.length && <Empty>{query ? 'Записи не найдены' : 'Справочник пока пуст'}</Empty>}
      </div>
      {editing && <EntryModal section={section} kind={kind} record={editing} onClose={() => setEditing(null)} />}
      {template && <TemplateModal entry={template} onClose={() => setTemplate(null)} />}
    </>
  );
}

export default function Admin() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('section');
  const kind = Object.hasOwn(SECTIONS, requested) ? requested : 'department';
  const show = (section) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    next.set('section', section);
    return next;
  });
  return (
    <>
      <div className="page-head"><h1>Администрирование</h1></div>
      <div className="tabs admin-tabs" role="group" aria-label="Разделы администрирования">
        {Object.entries(SECTIONS).map(([key, section]) => (
          <button key={key} className={kind === key ? 'active' : ''} aria-pressed={kind === key} onClick={() => show(key)}>{section.title}</button>
        ))}
        <Link className="btn ghost" to="/plan">Пункты годового плана</Link>
      </div>
      {kind === 'users' && <UserAdmin />}
      {kind === 'ad' && <AdSettings />}
      {kind === 'deadlines' && <DeadlineSettings />}
      {kind === 'database' && <DatabaseSettings />}
      {SECTIONS[kind].name && <DirectoryAdmin key={kind} kind={kind} />}
    </>
  );
}
