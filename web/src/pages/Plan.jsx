import { Fragment, useEffect, useMemo, useState } from 'react';
import { useTaskNavigation } from '../task-display.js';
import { DeadlineBadge } from '../DeadlineWarnings.jsx';
import { api, notifyChange, safe, toast } from '../api.js';
import {
  Avatar, Badge, Empty, Field, HEALTH_LABEL, Modal, PLAN_STATUS_LABEL, Progress,
  fmtDate, hrs, isoDate, useData, Count, Icon } from '../ui.jsx';
import { AssigneeAvatars, openNewTask } from '../components.jsx';
import { useAuth } from '../auth.js';
import SearchSelect, { peopleOptions } from '../SearchSelect.jsx';
import { useDirectories } from '../directories.jsx';
import PlanImportModal from './PlanImportModal.jsx';

const HEALTH_TONE = { done: 'ok', on_track: 'ok', at_risk: 'warn', behind: 'bad', not_started: 'muted', on_hold: 'muted', cancelled: 'muted' };
const PLAN_STATUS_TONE = { planned: 'muted', in_progress: 'info', done: 'ok', on_hold: 'warn', cancelled: 'bad' };
const MONTHS = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];
const MODE_LABEL = { auto: 'по трудоёмкости (часам)', count: 'по количеству задач', manual: 'вручную' };
const COLUMN_LABELS = ['Инициатива / проект', 'Ответственный', 'Даты', 'Время, ч', 'Статус', 'Прогресс', 'Задачи', 'Действия'];

const initiativesFirst = (a, b) => Number(b.kind === 'initiative') - Number(a.kind === 'initiative');

function indexPlan(items) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const byParent = new Map();
  for (const item of items) {
    const parent = byId.has(item.parent_id) ? item.parent_id : null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(item);
  }
  for (const rows of byParent.values()) rows.sort(initiativesFirst);
  return { byId, byParent, roots: byParent.get(null) || [] };
}

function PlanModal({ item, year, items, users, onClose }) {
  const { labels } = useDirectories();
  const isNew = !item.id;
  const [f, setF] = useState({
    title: '', description: '', kind: 'project', parent_id: '', owner_id: '', start_date: `${year}-01-01`, end_date: `${year}-12-31`,
    status: 'planned', priority: 'normal', planned_hours: '', progress_mode: 'auto', manual_progress: '', ...item,
  });
  for (const k of Object.keys(f)) if (f[k] === null) f[k] = '';
  const { byId } = indexPlan(items);
  const parents = items.filter((candidate) => {
    let parent = candidate;
    const seen = new Set();
    while (parent && !seen.has(parent.id)) {
      if (parent.id === item.id) return false;
      seen.add(parent.id);
      parent = byId.get(parent.parent_id);
    }
    return true;
  }).sort(initiativesFirst);
  const select = (k) => (value) => setF((x) => ({ ...x, [k]: value }));
  const set = (k) => (e) => select(k)(e.target.value);

  const save = async (e) => {
    e.preventDefault();
    const body = {
      title: f.title, description: f.description, kind: f.kind, status: f.status, priority: f.priority, progress_mode: f.progress_mode,
      parent_id: f.parent_id || null, owner_id: f.owner_id || null, start_date: f.start_date, end_date: f.end_date,
      planned_hours: f.planned_hours === '' ? null : f.planned_hours, manual_progress: f.manual_progress === '' ? null : f.manual_progress,
    };
    const r = await safe(isNew ? api.post('/api/plan', { ...body, year }) : api.patch(`/api/plan/${item.id}`, body));
    if (r) { notifyChange(); onClose(); }
  };
  const remove = async () => {
    if (!window.confirm('Удалить пункт плана? Привязанные задачи останутся, но «выпадут» из плана.')) return;
    if (await safe(api.del(`/api/plan/${item.id}`))) { notifyChange(); onClose(); }
  };

  return (
    <Modal title={isNew ? 'Новый пункт плана' : 'Пункт плана'} wide onClose={onClose} footer={<>
      {!isNew && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={remove}>Удалить</button>}
      <button className="btn" onClick={onClose}>Отмена</button>
      <button className="btn primary" form="plan-form" disabled={!f.title.trim()}>Сохранить</button>
    </>}>
      <form id="plan-form" onSubmit={save}>
        <Field label="Название"><input type="text" autoFocus required value={f.title} onChange={set('title')} placeholder="Например: Внедрение ЭПВ второй очереди" /></Field>
        <Field label="Описание и ожидаемый результат"><textarea value={f.description} onChange={set('description')} /></Field>
        <div className="form-grid">
          <Field label="Вид"><select value={f.kind} onChange={set('kind')}><option value="initiative">Инициатива (крупная цель)</option><option value="project">Проект / задача</option></select></Field>
          <SearchSelect field label="Родительская инициатива или проект" emptyLabel="— верхний уровень —" value={f.parent_id}
            options={parents.map((i) => ({ value: i.id, label: i.title, keywords: i.kind === 'initiative' ? 'инициатива' : 'проект' }))}
            onChange={select('parent_id')} />
          <SearchSelect field label="Ответственный" emptyLabel="—" value={f.owner_id}
            options={peopleOptions(users)} onChange={select('owner_id')} />
          <Field label="Приоритет"><select value={f.priority} onChange={set('priority')}>{Object.entries(labels.priority).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Начало"><input type="date" value={f.start_date} onChange={set('start_date')} required /></Field>
          <Field label="Окончание"><input type="date" value={f.end_date} onChange={set('end_date')} required /></Field>
          <Field label="Статус"><select value={f.status} onChange={set('status')}>{Object.entries(PLAN_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Плановая трудоёмкость, часов" hint="Если указано больше суммы оценок задач — остаток считается невыполненным, и % отражает прогресс относительно плана">
            <input type="number" min="0" step="1" value={f.planned_hours} onChange={set('planned_hours')} />
          </Field>
          <Field label="Как считать % выполнения"><select value={f.progress_mode} onChange={set('progress_mode')}>{Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          {f.progress_mode === 'manual' && <Field label="Выполнено, %"><input type="number" min="0" max="100" value={f.manual_progress} onChange={set('manual_progress')} /></Field>}
        </div>
      </form>
    </Modal>
  );
}

function AttachTaskModal({ item, onClose }) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [asSubtask, setAsSubtask] = useState(!!item.root_task_id);
  const [busy, setBusy] = useState(false);
  const { data } = useData(() => api.get(`/api/tasks?${new URLSearchParams({ q: query, limit: '70' })}`), [query]);
  const tasks = (data || []).filter((task) => task.can_edit && task.id !== item.root_task_id
    && (task.plan_item_id !== item.id || (asSubtask && task.parent_id !== item.root_task_id)));
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (await safe(api.post(`/api/plan/${item.id}/attach`, { task_id: selected, as_subtask: asSubtask }))) {
        toast('Задача привязана', 'ok'); notifyChange(); onClose();
      }
    } finally { setBusy(false); }
  };
  return <Modal title="Привязать существующую задачу" onClose={onClose}
    footer={<button className="btn primary" form="attach-task-form" disabled={busy || !tasks.some((t) => t.id === selected)}>Привязать</button>}>
    <form id="attach-task-form" onSubmit={save}>
      <Field label="Название или номер задачи"><input type="search" autoFocus value={query}
        onChange={(e) => { setQuery(e.target.value); setSelected(''); }} /></Field>
      <SearchSelect field label="Задача" value={selected} options={tasks.map((t) => ({
        value: t.id, label: `#${t.id} · ${t.title}${t.plan_title ? ` · текущий план: ${t.plan_title}` : ''}`,
      }))} onChange={setSelected} />
      {!!item.root_task_id && <label className="row"><input type="checkbox" checked={asSubtask}
        onChange={(e) => setAsSubtask(e.target.checked)} />Как подзадачу основной задачи</label>}
    </form>
  </Modal>;
}

function Detail({ id, year, lead, onEdit, openTask }) {
  const { labels } = useDirectories();
  const { data, error } = useData(() => api.get(`/api/plan/${id}?year=${year}`), [id, year]);
  const [attaching, setAttaching] = useState(false);
  const [creatingRoot, setCreatingRoot] = useState(false);
  if (error) return <div className="plan-detail" role="alert">{error}</div>;
  if (!data) return <div className="plan-detail muted">Загрузка…</div>;
  const { item, tasks } = data;
  const root = tasks.find((task) => task.id === item.root_task_id);
  const createRoot = async () => {
    setCreatingRoot(true);
    try {
      const result = await safe(api.post(`/api/plan/${id}/root-task`, {}));
      if (result) { toast('Основная задача создана', 'ok'); notifyChange(); }
    } finally { setCreatingRoot(false); }
  };
  return (
    <div className="plan-detail">
      {item.description && <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}>{item.description}</p>}
      <div className="row wrap small muted" style={{ gap: 14, marginBottom: 8 }}>
        <span>Расчёт: {MODE_LABEL[item.progress_mode]}</span>
        {item.planned_hours > 0 && <span>План: {item.planned_hours} ч</span>}
        <span>Оценки задач: {item.estimate_hours} ч</span>
        <span>Затрачено: {item.logged_hours} ч</span>
        <span>Вес выполненного: {item.weight_done} из {item.weight_total}</span>
      </div>
      <div className="row wrap" style={{ marginBottom: 6 }}>
        <button className="btn sm primary" onClick={() => openNewTask({ plan_item_id: id, ...(root ? { parent_id: root.id } : {}) })}>
          {root ? '+ Подзадача' : '+ Задача в этот пункт'}
        </button>
        <button className="btn sm" onClick={() => setAttaching(true)}>Привязать задачу</button>
        {lead && !item.root_task_id && <button className="btn sm" disabled={creatingRoot} onClick={createRoot}>Создать основную задачу</button>}
        {root && <button className="btn sm" onClick={() => openTask(root.id)}>Открыть основную задачу</button>}
        {lead && <button className="btn sm" onClick={() => onEdit({ parent_id: id, year: item.year, kind: 'project' })}>+ Вложенный пункт</button>}
        {lead && <button className="btn sm" onClick={() => onEdit(item)}>Изменить</button>}
      </div>
      {tasks.length ? (
        <table aria-label="Задачи пункта">
          <thead><tr>{['№', 'Задача', 'Исполнители', 'Статус', 'Время, ч'].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>
            {tasks.map((t) => (
              <tr key={t.id} className="click" onClick={() => openTask(t.id)}>
                <td className="muted nowrap" style={{ width: 60 }}>#{t.id}</td>
                <td>{t.title}{t.id === item.root_task_id && <> <Badge tone="brand">Основная</Badge></>}
                  {t.subtasks.total > 0 && <span className="muted small"> · подзадач {t.subtasks.done}/{t.subtasks.total}</span>}
                  <div className="deadline-cell"><DeadlineBadge task={t} /></div>
                </td>
                <td><AssigneeAvatars task={t} /></td>
                <td><Badge tone={t.status === 'done' ? 'ok' : t.status === 'in_progress' ? 'info' : 'muted'}>{labels.task_status[t.status]}</Badge></td>
                <td className="num small">{hrs(t.logged_seconds)}{t.estimate_hours ? ` / ${t.estimate_hours}` : ''} ч</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <div className="muted small">Пока нет задач. Добавляйте мелкие задачи по мере появления — % выполнения пересчитается автоматически.</div>}
      {attaching && <AttachTaskModal item={{ ...item, root_task_id: root?.id }} onClose={() => setAttaching(false)} />}
    </div>
  );
}

function PlanRow({ item, depth, childrenCount, isExpanded, toggleExpanded, detailsOpen, toggleDetails }) {
  const { labels } = useDirectories();
  const initiative = item.kind === 'initiative';
  const branch = childrenCount > 0;
  const hours = item.planned_hours ?? (item.estimate_hours > 0 ? item.estimate_hours : null);
  const toggleTitle = branch ? toggleExpanded : toggleDetails;
  return <tr id={`plan-row-${item.id}`} className={`plan-row ${initiative ? 'plan-initiative' : ''} ${depth ? 'plan-subitem' : ''}`}>
    <th scope="row" className="plan-item-cell">
      <div className="plan-item-name" style={{ '--plan-depth': Math.min(depth, 5) }}>
        <button type="button" className="plan-item-toggle" aria-expanded={branch ? isExpanded : detailsOpen}
          aria-controls={branch ? undefined : `plan-details-${item.id}`} onClick={toggleTitle}>
          <span className="plan-chevron" aria-hidden="true" /><span>{item.title}</span>
        </button>
        <div className="row wrap plan-item-tags">
          <Badge tone={initiative ? 'brand' : 'muted'}>{initiative ? 'Инициатива' : 'Проект / задача'}</Badge>
          {branch && <span className="muted small">Подпунктов {childrenCount}</span>}
          {(item.priority === 'high' || item.priority === 'urgent') && <Badge tone={item.priority}>{labels.priority[item.priority]}</Badge>}
        </div>
      </div>
    </th>
    <td>{item.owner_name ? <div className="row"><Avatar name={item.owner_name} size={20} /><span>{item.owner_name}</span></div> : <span className="muted">—</span>}</td>
    <td className="plan-date">
      <time dateTime={item.start_date} aria-label={`Начало: ${fmtDate(item.start_date)}`}>{fmtDate(item.start_date)}</time>
      <time dateTime={item.end_date} className="muted" aria-label={`Окончание: ${fmtDate(item.end_date)}`}>{fmtDate(item.end_date)}</time>
    </td>
    <td className="plan-time"><b>{item.logged_hours}</b><div className="small muted">{item.planned_hours != null ? 'план' : 'оценка'} {hours ?? '—'}</div></td>
    <td><Badge tone={PLAN_STATUS_TONE[item.status]}>{PLAN_STATUS_LABEL[item.status]}</Badge></td>
    <td>
      <div className="row plan-progress"><Progress value={item.progress} expected={item.expected} tone={HEALTH_TONE[item.health] === 'muted' ? '' : HEALTH_TONE[item.health]} />
        <b>{item.progress}%</b></div>
      <div className="muted small" title={`По плану ${item.expected}%`}>{HEALTH_LABEL[item.health]}</div>
    </td>
    <td className="plan-task-count" title="Выполненные задачи / всего">{item.tasks_done} / {item.tasks_total}</td>
    <td><button type="button" className="btn sm" aria-expanded={detailsOpen} aria-controls={`plan-details-${item.id}`}
      aria-label={`Детали: ${item.title}`} onClick={toggleDetails}>Детали</button></td>
  </tr>;
}

function Timeline({ tree, year, onOpen }) {
  const y0 = Date.parse(`${year}-01-01`);
  const y1 = Date.parse(`${year + 1}-01-01`);
  const pos = (d) => Math.min(100, Math.max(0, ((Date.parse(d) - y0) / (y1 - y0)) * 100));
  const todayPos = pos(isoDate());
  const showToday = isoDate().startsWith(String(year));
  const ordered = [];
  const append = (it, depth) => {
    if (depth >= 8) return;
    ordered.push({ it, depth });
    for (const child of tree.byParent.get(it.id) || []) append(child, depth + 1);
  };
  for (const top of tree.roots) append(top, 0);
  return (
    <div className="card flush gantt">
      <div className="gantt-months"><div>Инициатива / проект</div> {MONTHS.map((m) => <div key={m}>{m}</div>)}</div>
      {ordered.map(({ it, depth }) => {
        const l = pos(it.start_date);
        const w = Math.max(1.2, pos(it.end_date) - l);
        return (
          <div className="gantt-row" key={it.id}>
            <div className="gantt-label" style={{ paddingLeft: 10 + Math.min(depth, 4) * 16, fontWeight: depth ? 400 : 600 }} title={it.title}>{it.title}</div>
            <div className="gantt-track">
              {showToday && <div className="gantt-today" style={{ left: `${todayPos}%` }} />}
              <button type="button" className={`gantt-bar ${HEALTH_TONE[it.health] === 'muted' ? '' : HEALTH_TONE[it.health]}`} style={{ left: `${l}%`, width: `${w}%` }} onClick={() => onOpen(it)} title={`${it.title}: ${it.progress}% (по плану ${it.expected}%)`} aria-label={`Детали: ${it.title}`}>
                <span style={{ width: `${it.progress}%` }} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function Plan() {
  const { user } = useAuth();
  const lead = ['admin', 'manager'].includes(user.role);
  const { openTask } = useTaskNavigation();
  const [year, setYear] = useState(new Date().getFullYear());
  const [view, setView] = useState('list');
  const [expanded, setExpanded] = useState({});
  const [details, setDetails] = useState({});
  const [editing, setEditing] = useState(null);
  const [importing, setImporting] = useState(false);
  const yearsQ = useData(() => api.get('/api/plan/years'), []);
  const planQ = useData(() => api.get(`/api/plan?year=${year}`), [year]);
  const usersQ = useData(() => api.get('/api/users'), []);
  const data = planQ.data?.year === year ? planQ.data : null;
  const items = data?.items || [];
  const sum = data?.summary;
  const people = useMemo(() => (usersQ.data || []).filter((u) => u.active && u.role !== 'requester'), [usersQ.data]);
  useEffect(() => { if (planQ.error) toast(planQ.error); }, [planQ.error]);
  const years = [...new Set([...(yearsQ.data || []), year])].sort((a, b) => b - a);
  const tree = indexPlan(items);
  const showFromTimeline = (item) => {
    const ancestors = {};
    let parent = tree.byId.get(item.parent_id);
    while (parent && !ancestors[parent.id]) {
      ancestors[parent.id] = true;
      parent = tree.byId.get(parent.parent_id);
    }
    setExpanded((state) => ({ ...state, ...ancestors }));
    setDetails((state) => ({ ...state, [item.id]: true }));
    setView('list');
    requestAnimationFrame(() => document.getElementById(`plan-row-${item.id}`)?.scrollIntoView({ block: 'nearest' }));
  };
  const renderTree = (item, depth = 0) => {
    const children = depth < 7 ? tree.byParent.get(item.id) || [] : [];
    return <Fragment key={item.id}>
      <PlanRow item={item} depth={depth} childrenCount={children.length} isExpanded={!!expanded[item.id]} detailsOpen={!!details[item.id]}
        toggleExpanded={() => setExpanded((state) => ({ ...state, [item.id]: !state[item.id] }))}
        toggleDetails={() => setDetails((state) => ({ ...state, [item.id]: !state[item.id] }))} />
      {details[item.id] && <tr className="plan-details-row" id={`plan-details-${item.id}`}><td colSpan={COLUMN_LABELS.length}>
        <Detail id={item.id} year={year} lead={lead} onEdit={setEditing} openTask={openTask} />
      </td></tr>}
      {expanded[item.id] && children.map((child) => renderTree(child, depth + 1))}
    </Fragment>;
  };

  return (
    <>
      <div className="page-head">
        <h1>План на год</h1>
        <select aria-label="Год плана" style={{ width: 100 }} value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {[...years, Math.max(...years) + 1].filter((v, i, a) => a.indexOf(v) === i).map((y) => <option key={y}>{y}</option>)}
        </select>
        <div className="tabs" style={{ margin: 0, border: 0 }}>
          <button className={view === 'list' ? 'active' : ''} onClick={() => setView('list')}>Список</button>
          <button className={view === 'timeline' ? 'active' : ''} onClick={() => setView('timeline')}>Таймлайн</button>
        </div>
        <div className="spacer" />
        {lead && <button className="btn" onClick={() => setImporting(true)}><Icon n="download" /> Импорт Excel / Word</button>}
        {lead && <button className="btn primary" onClick={() => setEditing({ year })}>+ Пункт плана</button>}
      </div>

      {sum && (
        <div className="tiles">
          <div className="tile"><div className="num"><Count>{sum.overall_progress}%</Count></div><div className="lbl">выполнение плана {year}</div><div style={{ marginTop: 6 }}><Progress value={sum.overall_progress} /></div></div>
          <div className="tile"><div className="num"><Count>{sum.total}</Count></div><div className="lbl">пунктов верхнего уровня</div></div>
          <div className="tile"><div className="num" style={{ color: 'var(--ok)' }}><Count>{sum.on_track + sum.done}</Count></div><div className="lbl">по плану / выполнено</div></div>
          <div className="tile"><div className="num" style={{ color: 'var(--warn)' }}><Count>{sum.at_risk}</Count></div><div className="lbl">есть риск</div></div>
          <div className="tile"><div className="num" style={{ color: 'var(--bad)' }}><Count>{sum.behind}</Count></div><div className="lbl">отстают</div></div>
        </div>
      )}

      {!data && !planQ.error ? <Empty>Загрузка плана…</Empty> : view === 'timeline' ? (
        items.length ? <Timeline tree={tree} year={year} onOpen={showFromTimeline} /> : <Empty>План на {year} год пуст</Empty>
      ) : (
        <div className="card flush plan-table-scroller" role="region" aria-label="Список пунктов плана" tabIndex={0}>
          <table className="plan-table" aria-label={`План на ${year} год`}>
            <colgroup><col className="plan-title-col" /><col className="plan-owner-col" /><col className="plan-date-col" />
              <col className="plan-hours-col" /><col className="plan-status-col" /><col className="plan-progress-col" />
              <col className="plan-count-col" /><col className="plan-actions-col" /></colgroup>
            <thead><tr>{COLUMN_LABELS.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{tree.roots.map((item) => renderTree(item))}
              {!tree.roots.length && <tr><td colSpan={COLUMN_LABELS.length}><Empty>План на {year} год пуст</Empty></td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">Вертикальная отметка на полосе — где должен быть прогресс на сегодня по срокам пункта. Процент считается по выполненным задачам, привязанным к пункту (вес — оценка в часах или сложность).</p>
      {editing && <PlanModal item={editing} year={editing.year || year} items={items} users={people} onClose={() => setEditing(null)} />}
      {importing && <PlanImportModal year={year} people={people} onClose={() => setImporting(false)} onImported={(result) => {
        if (result.years?.length && !result.years.includes(year)) setYear(result.years[0]);
        setView('list'); setImporting(false);
      }} />}
    </>
  );
}
