import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, notifyChange, safe, toast } from './api.js';
import { useDirectories } from './directories.jsx';
import { useNotifications } from './NotificationCenter.jsx';
import { Field, Modal, useData } from './ui.jsx';
import SearchSelect, { departmentOptions, peopleOptions, planOptions } from './SearchSelect.jsx';

const KEYS = ['q', 'status', 'type', 'assignee', 'plan', 'department', 'due_from', 'due_to', 'mine', 'reported', 'overdue', 'due_soon', 'blocked', 'colleagues'];
const BOARD_KEYS = [...KEYS.filter((key) => key !== 'status'), 'team'];
const SCOPES = ['mine', 'colleagues', 'reported', 'team'];
const DEADLINES = ['overdue', 'due_soon'];

export function useTaskFilters({ defaultOpen = false, board = false } = {}) {
  const [params, setParams] = useSearchParams();
  const keys = board ? BOARD_KEYS : KEYS;
  const query = new URLSearchParams([...params].filter(([key]) => keys.includes(key)));
  const filters = Object.fromEntries(query);
  const period = useNotifications().data?.deadlines;
  const deadlineKey = filters.overdue === '1' ? period?.today
    : filters.due_soon === '1' ? `${period?.today}/${period?.through}` : undefined;
  const apiQuery = new URLSearchParams(query);
  if (filters.status === 'all') apiQuery.delete('status');
  if (filters.status === 'open' || (!filters.status && defaultOpen)) {
    apiQuery.delete('status');
    apiQuery.set('open', '1');
  }
  const set = (key, value) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    if (value) next.set(key, value);
    else next.delete(key);
    return next;
  }, { replace: key === 'q' });
  const replace = (value) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    for (const key of keys) next.delete(key);
    for (const [key, v] of new URLSearchParams(value)) if (keys.includes(key)) next.set(key, v);
    return next;
  });
  return { filters, apiQuery, query, set, replace, defaultOpen, deadlineKey };
}

export default function TaskFilters({ controls, path, requester = false, list = false, board = false }) {
  const { filters: f, query, set, replace, defaultOpen } = controls;
  const { labels, departments } = useDirectories();
  const [name, setName] = useState(null);
  const users = useData(() => requester ? Promise.resolve([]) : api.get('/api/users'), [requester]);
  const plans = useData(() => requester ? Promise.resolve([]) : api.get('/api/plan/options'), [requester]);
  const { data } = useData(() => api.get('/api/workspace/views'), []);
  const views = (data || []).filter((v) => v.path === path);
  const saved = views.find((v) => v.query === query.toString());
  const quick = [
    ['mine', 'Мои'], ...(board ? [['team', 'Моё подразделение']] : []),
    ['reported', 'Созданные мной'], ['overdue', 'Просроченные'], ['due_soon', 'Срок подходит'],
    ...(!requester ? [['colleagues', 'Коллеги'], ['assignee', 'Без исполнителя', 'none'], ['blocked', 'Заблокированные']] : []),
  ];
  const save = async (e) => {
    e.preventDefault();
    if (await safe(api.post('/api/workspace/views', { name, path, query: query.toString() }))) {
      setName(null);
      notifyChange();
    }
  };
  const copy = async () => {
    try {
      const url = new URL('/tasks', window.location.origin);
      url.search = query.toString();
      if (board) url.searchParams.set('view', 'board');
      await navigator.clipboard.writeText(url.href);
      toast('Ссылка скопирована', 'ok');
    } catch { toast('Ссылку на текущий вид можно скопировать из адресной строки'); }
  };
  return (
    <div className="task-filters">
      <div className="filters">
        <input type="search" aria-label="Поиск задач" placeholder="Поиск или #номер" value={f.q || ''} onChange={(e) => set('q', e.target.value)} />
        {list && <select aria-label="Статус" value={f.status || (defaultOpen ? 'open' : 'all')} onChange={(e) => set('status', e.target.value)}>
          <option value="all">Все статусы</option><option value="open">Открытые</option>
          {Object.entries(labels.task_status).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select>}
        {!requester && <>
          <SearchSelect label="Исполнитель" emptyLabel="Все исполнители" value={f.assignee || ''}
            options={[{ value: 'none', label: 'Без исполнителя' }, ...peopleOptions((users.data || []).filter((u) => u.role !== 'requester')).map((u) => ({ ...u, value: String(u.value) }))]}
            onChange={(value) => set('assignee', value)} />
          <SearchSelect label="Пункт плана" emptyLabel="Весь план" value={f.plan || ''}
            options={[{ value: 'none', label: 'Вне плана' }, ...planOptions(plans.data || []).map((p) => ({ ...p, value: String(p.value) }))]}
            onChange={(value) => set('plan', value)} />
          <SearchSelect label="Тип задачи" emptyLabel="Все типы" value={f.type || ''}
            options={Object.entries(labels.task_type).map(([value, label]) => ({ value, label }))} onChange={(value) => set('type', value)} />
        </>}
        <SearchSelect label="Подразделение" emptyLabel="Все подразделения" value={f.department || ''}
          options={departmentOptions([...new Set([...departments, ...(f.department ? [f.department] : [])])])} onChange={(v) => set('department', v)} />
      </div>
      <div className="filters">
        {quick.map(([key, label, value = '1']) => (
          <button type="button" key={key} className={`btn sm ${f[key] === value ? 'primary' : ''}`} aria-pressed={f[key] === value}
            onClick={() => {
              const group = SCOPES.includes(key) ? SCOPES : DEADLINES.includes(key) ? DEADLINES : null;
              if (group) {
                const next = new URLSearchParams(query);
                for (const filter of group) next.delete(filter);
                if (f[key] !== value) next.set(key, value);
                replace(next);
              } else set(key, f[key] === value ? '' : value);
            }}>{label}</button>
        ))}
        <label className="filter-date">Срок с <input type="date" value={f.due_from || ''} max={f.due_to || undefined} onChange={(e) => set('due_from', e.target.value)} /></label>
        <label className="filter-date">по <input type="date" value={f.due_to || ''} min={f.due_from || undefined} onChange={(e) => set('due_to', e.target.value)} /></label>
      </div>
      <div className="filters">
        {!!views.length && <select aria-label="Сохранённые виды" value={saved?.id || ''} onChange={(e) => {
          const view = views.find((v) => String(v.id) === e.target.value);
          if (view) replace(view.query);
        }}><option value="" disabled>Сохранённые виды</option>{views.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>}
        <button type="button" className="btn sm" onClick={() => setName(saved?.name || '')}>Сохранить вид</button>
        <button type="button" className="btn sm" onClick={copy}>Копировать ссылку</button>
        {saved && <button type="button" className="btn sm ghost" onClick={async () => {
          if (await safe(api.del(`/api/workspace/views/${saved.id}`))) notifyChange();
        }}>Удалить сохранённый вид</button>}
        {!!query.size && <button type="button" className="btn sm ghost" onClick={() => replace('')}>Сбросить</button>}
      </div>
      {name !== null && <Modal title="Сохранить вид" onClose={() => setName(null)}
        footer={<button className="btn primary" form="save-task-view" disabled={!name.trim()}>Сохранить</button>}>
        <form id="save-task-view" onSubmit={save}><Field label="Название"><input type="text" autoFocus required maxLength={100}
          value={name} onChange={(e) => setName(e.target.value)} /></Field></form>
      </Modal>}
    </div>
  );
}
