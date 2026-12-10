import { useState } from 'react';
import { api, notifyChange, safe, toast } from '../api.js';
import { Badge, Field, Icon, Modal } from '../ui.jsx';
import SearchSelect, { peopleOptions } from '../SearchSelect.jsx';

export default function PlanImportModal({ year, people, onClose, onImported }) {
  const [file, setFile] = useState(null);
  const [baseYear, setBaseYear] = useState(String(year));
  const [preview, setPreview] = useState(null);
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(null);
  const [createTasks, setCreateTasks] = useState(false);
  const [expanded, setExpanded] = useState(null);
  const peopleList = peopleOptions(people);

  const read = async ({ sheet = '', ai = false, preserve = false } = {}) => {
    if (!file || !baseYear) return;
    setBusy(ai ? 'ai' : 'read');
    const query = new URLSearchParams({ year: baseYear, ...(sheet ? { sheet } : {}), ...(ai ? { ai: '1' } : {}) });
    try {
      const data = await safe(api.upload(`/api/plan/import/preview?${query}`, [file]));
      if (!data) return;
      const previous = preserve ? new Map(items.map((item) => [item.id, item])) : new Map();
      setPreview(data);
      setItems(data.items.map((item) => ({ ...item, included: true, create_task: createTasks, ...previous.get(item.id) })));
      setExpanded(null);
    } finally { setBusy(null); }
  };

  const change = (id, patch) => setItems((rows) => rows.map((row) => row.id === id ? { ...row, ...patch } : row));
  const toggleTasks = (enabled) => {
    setCreateTasks(enabled);
    setItems((rows) => rows.map((row) => ({ ...row, create_task: enabled })));
  };
  const included = items.filter((item) => item.included);
  const selectedIds = new Set(included.map((item) => item.id));
  const byId = new Map(items.map((item) => [item.id, item]));
  const parentsFor = (id) => items.filter((item) => {
    let current = item;
    while (current) {
      if (current.id === id) return false;
      current = byId.get(current.parent);
    }
    return true;
  }).map((item) => ({ value: item.id, label: item.code ? `${item.code} · ${item.title}` : item.title }));
  const years = new Set();
  for (const item of included) {
    const first = Number(item.start_date.slice(0, 4));
    const last = Number(item.end_date.slice(0, 4));
    for (let y = Math.max(2000, first); y <= Math.min(2100, last); y++) years.add(y);
  }
  const invalid = (item) => !item.title.trim() || !item.start_date || !item.end_date || item.start_date > item.end_date;
  const importPlan = async (e) => {
    e.preventDefault();
    const batch = included.map(({ id, parent, title, description, kind, start_date, end_date, due_known, assignee_ids, create_task }) => {
      while (parent && !selectedIds.has(parent)) parent = byId.get(parent)?.parent || '';
      return { id, parent, title, description, kind, start_date, end_date, due_known, assignee_ids, create_task };
    });
    const body = { fingerprint: preview.fingerprint, items: batch };
    if (new Blob([JSON.stringify(body)]).size > 1000 * 1024) {
      toast('Объём импорта слишком большой. Сократите описания или выберите меньше пунктов.');
      return;
    }
    setBusy('commit');
    try {
      const result = await safe(api.post('/api/plan/import/commit', body));
      if (!result) return;
      toast(result.duplicate ? 'Этот лист или документ уже импортирован' : `Создано пунктов: ${result.items}, задач: ${result.tasks}`, 'ok');
      notifyChange();
      onImported(result);
    } finally { setBusy(null); }
  };

  return (
    <Modal title="Импорт годового плана" onClose={busy ? () => {} : onClose} wide className="plan-import-modal"
      footer={<>
        <button className="btn" disabled={!!busy} onClick={onClose}>Отмена</button>
        <button className="btn primary" form="plan-import-form" disabled={!!busy || !file || !baseYear
          || (!!preview && (!included.length || included.some(invalid)))}>
          {busy === 'commit' ? 'Создаю план…' : preview ? `Импортировать (${included.length})` : busy ? 'Читаю документ…' : 'Предпросмотр'}
        </button>
      </>}>
      <form id="plan-import-form" onSubmit={preview ? importPlan : (e) => { e.preventDefault(); read(); }}>
        <div className="form-grid">
          <Field label="Файл Excel или Word" hint="Форматы .xlsx и .docx, до 5 МБ">
            <input type="file" accept=".xlsx,.docx" disabled={!!busy} onChange={(e) => {
              setFile(e.target.files[0] ?? null); setPreview(null); setItems([]);
            }} />
          </Field>
          <Field label="Год для пунктов без срока" hint="Даты из документа сохраняются">
            <input type="number" min="2000" max="2100" required value={baseYear} disabled={!!busy}
              onChange={(e) => { setBaseYear(e.target.value); setPreview(null); setItems([]); }} />
          </Field>
        </div>
        {preview && <>
          <div className="row wrap plan-import-tools">
            {preview.sheets.length > 0 && <label className="filter-date">Лист
              <select value={preview.sheet} disabled={!!busy} onChange={(e) => read({ sheet: e.target.value })}>
                {preview.sheets.map((name) => <option key={name}>{name}</option>)}
              </select>
            </label>}
            <button type="button" className="btn sm" disabled={!!busy} onClick={() => read({ sheet: preview.sheet, ai: true, preserve: true })}>
              <Icon n="spark" /> {busy === 'ai' ? 'Анализирую…' : 'Проанализировать ИИ'}
            </button>
            <label className="row"><input type="checkbox" checked={createTasks} disabled={!!busy}
              onChange={(e) => toggleTasks(e.target.checked)} />Создать задачи по пунктам</label>
          </div>
          {preview.analysis && <div className="card plan-import-analysis">
            <h2>Анализ документа</h2>
            {preview.analysis.error ? <div className="muted">{preview.analysis.error}</div> : <>
              {preview.analysis.summary && <p>{preview.analysis.summary}</p>}
              {!!preview.analysis.findings?.length && <ul>{preview.analysis.findings.map((item, i) => <li key={i}>{item}</li>)}</ul>}
            </>}
          </div>}
          <div className="row wrap plan-import-summary">
            <Badge tone="brand">Пунктов {included.length}</Badge>
            <Badge>Задач {included.filter((item) => item.create_task).length}</Badge>
            {!!years.size && <Badge>Годы {[...years].sort((a, b) => a - b).join(', ')}</Badge>}
            <span className="muted small">Проверьте условные сроки и исполнителей перед импортом.</span>
          </div>
          <div className="plan-import-list">
            {items.map((item) => {
              const title = item.code ? `Пункт ${item.code}` : item.title;
              return <div key={item.id} className={`plan-import-item ${item.parent ? 'nested' : ''}`}>
                <div className="plan-import-row">
                  <input type="checkbox" aria-label={`Импортировать: ${title}`} checked={item.included} disabled={!!busy}
                    onChange={(e) => change(item.id, { included: e.target.checked })} />
                  <div className="plan-import-name">
                    {item.code && <span className="muted small">{item.code}</span>}
                    {item.parent && <span className="muted small" aria-hidden="true">↳</span>}
                    <b>{item.title}</b>
                  </div>
                  <div className="plan-import-period muted small">{item.start_date} — {item.end_date}</div>
                  <button type="button" className="btn sm" disabled={!!busy} aria-expanded={expanded === item.id}
                    aria-label={`Настроить: ${title}`} onClick={() => setExpanded(expanded === item.id ? null : item.id)}>Настроить</button>
                </div>
                <div className="row wrap plan-import-tags">
                  {item.kind === 'initiative' && <Badge>Инициатива</Badge>}
                  {item.create_task && <Badge tone="info">{item.parent ? 'Задача / подзадача' : 'Основная задача'}</Badge>}
                  {item.date_note && <Badge tone="warn" title={item.date_note}>Условный срок</Badge>}
                  {!!item.unmatched?.length && <Badge tone="warn" title={item.unmatched.join(', ')}>Проверьте исполнителей</Badge>}
                  {invalid(item) && <Badge tone="bad">Проверьте даты и название</Badge>}
                </div>
                {expanded === item.id && <div className="plan-import-edit">
                  <Field label="Название пункта"><input type="text" maxLength={300} value={item.title}
                    onChange={(e) => change(item.id, { title: e.target.value })} /></Field>
                  <Field label="Описание"><textarea maxLength={20000} value={item.description}
                    onChange={(e) => change(item.id, { description: e.target.value })} /></Field>
                  {item.date_note && <p className="muted small">{item.date_note}</p>}
                  {!!item.unmatched?.length && <p className="muted small">Исходные исполнители: {item.unmatched.join(', ')}</p>}
                  <div className="form-grid">
                    <SearchSelect field label="Родительский пункт" emptyLabel="— верхний уровень —" value={item.parent}
                      options={parentsFor(item.id)} onChange={(parent) => change(item.id, { parent })} />
                    <Field label="Вид пункта"><select value={item.kind} onChange={(e) => change(item.id, { kind: e.target.value })}>
                      <option value="initiative">Инициатива</option><option value="project">Проект или мероприятие</option>
                    </select></Field>
                    <Field label="Начало"><input type="date" value={item.start_date} onChange={(e) => change(item.id, { start_date: e.target.value })} /></Field>
                    <Field label="Окончание"><input type="date" value={item.end_date}
                      onChange={(e) => change(item.id, { end_date: e.target.value, due_known: true, date_note: '' })} /></Field>
                    <SearchSelect field multiple label="Исполнители" value={item.assignee_ids} options={peopleList}
                      onChange={(assignee_ids) => change(item.id, { assignee_ids })} />
                    <label className="row"><input type="checkbox" checked={item.create_task}
                      onChange={(e) => change(item.id, { create_task: e.target.checked })} />Создать задачу по пункту</label>
                  </div>
                </div>}
              </div>;
            })}
          </div>
        </>}
      </form>
    </Modal>
  );
}
