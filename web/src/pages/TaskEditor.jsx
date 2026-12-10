import { useCallback, useEffect, useRef, useState } from 'react';
import { api, fileUrl, notifyChange, safe, toast } from '../api.js';
import {
  Avatar, Badge, Empty, Field, Modal, Progress,
  fmtDate, fmtDateTime, fmtDuration, hrs, isoDate, Icon } from '../ui.jsx';
import { AssigneeAvatars, canChangeTaskStatus, startTimer, stopTimer, openNewTask } from '../components.jsx';
import { TaskDeadlineBanner } from '../DeadlineWarnings.jsx';
import { useAuth } from '../auth.js';
import SearchSelect, { departmentOptions, peopleOptions, planOptions } from '../SearchSelect.jsx';
import { useDirectories } from '../directories.jsx';
import TaskStatusSwitch from '../TaskStatusSwitch.jsx';
import TaskAnalysis, { AppliedTaskReview, reviewRange } from '../TaskAnalysis.jsx';
import { TRIAGE_LABEL, useTaskNavigation } from '../task-display.js';

const ACTION_TEXT = {
  created: 'создал(а) задачу', comment: 'оставил(а) комментарий', attachment: 'добавил(а) вложения',
  merged: 'объединил(а) задачи', link: 'добавил(а) связь',
};
const FIELD_LABEL = {
  title: 'название', description: 'описание', type: 'тип', priority: 'приоритет', assignee_id: 'исполнитель', assignee_ids: 'исполнители',
  plan_item_id: 'пункт плана', parent_id: 'родитель', estimate_hours: 'оценка', complexity: 'сложность',
  due_date: 'срок', requester_department: 'заказчик', work_result: 'результат', form_values: 'поля заявки',
  applied_ai_review_id: 'принятая оценка ИИ',
};

function activityText(a, statuses) {
  if (a.action === 'triage') return [TRIAGE_LABEL[a.details.state], a.details.reason].filter(Boolean).join(' · ');
  if (a.action === 'status') return `статус: ${statuses[a.details.from] || a.details.from} → ${statuses[a.details.to] || a.details.to}`;
  if (a.action === 'updated') return `изменил(а): ${Object.keys(a.details).map((k) => FIELD_LABEL[k] || k).join(', ')}`;
  if (a.action === 'time') {
    const d = a.details;
    if (d.action === 'start') return 'запустил(а) таймер';
    if (d.action === 'stop') return `остановил(а) таймер (${fmtDuration(d.seconds)})`;
    return `списал(а) время вручную (${fmtDuration(d.seconds)})`;
  }
  if (a.action === 'merged') return a.details.into ? `задача объединена с #${a.details.into}` : `в эту задачу влита #${a.details.from}`;
  return ACTION_TEXT[a.action] || a.action;
}

function WorkResult({ initial, save }) {
  const [value, setValue] = useState(initial || '');
  const [busy, setBusy] = useState(false);
  return <form className="card" onSubmit={async (e) => {
    e.preventDefault();
    setBusy(true);
    try { await save(value); } finally { setBusy(false); }
  }}>
    <Field label="Что выполнено" hint="Укажите результат и как его можно проверить. ИИ сопоставит его с заявкой после закрытия.">
      <textarea value={value} maxLength={12000} onChange={(e) => setValue(e.target.value)} />
    </Field>
    <button className="btn sm" disabled={busy || value.trim() === (initial || '')}>Сохранить результат</button>
  </form>;
}

function TemplateValues({ fields, values, save }) {
  const [draft, setDraft] = useState(values);
  const [busy, setBusy] = useState(false);
  return <form className="card task-template-fields" onSubmit={async (e) => {
    e.preventDefault();
    setBusy(true);
    try { await save(draft); } finally { setBusy(false); }
  }}>
    <h2>Поля заявки</h2>
    {fields.map(({ id, label, required }) => <Field key={id} label={`${label}${required ? ' *' : ''}`}>
      <textarea value={draft[id] || ''} required={required} maxLength={5000}
        onChange={(e) => setDraft((next) => ({ ...next, [id]: e.target.value }))} />
    </Field>)}
    <button className="btn sm" disabled={busy || fields.every(({ id }) => (draft[id] || '').trim() === (values[id] || ''))}>Сохранить поля</button>
  </form>;
}

function MergeModal({ task, onClose, onDone }) {
  const { labels } = useDirectories();
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return undefined; }
    const h = setTimeout(() => api.get(`/api/tasks?q=${encodeURIComponent(q)}&limit=10`).then((r) => setFound(r.filter((t) => t.id !== task.id && !t.merged_into_id))).catch(() => {}), 250);
    return () => clearTimeout(h);
  }, [q, task.id]);
  const merge = async (target) => {
    if (!window.confirm(`Объединить #${task.id} в #${target.id}? Комментарии, вложения, время и подзадачи переедут в #${target.id}, а #${task.id} будет закрыта как дубликат.`)) return;
    const r = await safe(api.post(`/api/tasks/${task.id}/merge`, { target_id: target.id }));
    if (r) { toast('Задачи объединены', 'ok'); onDone(r.id); }
  };
  return (
    <Modal title={`Объединить #${task.id} с другой задачей`} onClose={onClose}>
      <p className="muted">Найдите основную задачу, в которую нужно влить текущую (дубликат).</p>
      <input type="search" autoFocus placeholder="Название или номер" value={q} onChange={(e) => setQ(e.target.value)} />
      <div style={{ marginTop: 10 }}>
        {found.map((t) => (
          <div key={t.id} className="list-item">
            <span className="muted">#{t.id}</span><div className="grow">{t.title}</div>
            <Badge>{labels.task_status[t.status]}</Badge>
            <button className="btn sm primary" onClick={() => merge(t)}>Влить сюда</button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

export default function TaskEditor({ id, onClose }) {
  const { user } = useAuth();
  const { departments, types, labels } = useDirectories();
  const staff = user.role !== 'requester';
  const lead = ['admin', 'manager'].includes(user.role);
  const [t, setT] = useState(null);
  const [error, setError] = useState('');
  const [users, setUsers] = useState([]);
  const [plans, setPlans] = useState([]);
  const [assigning, setAssigning] = useState(null);
  const [tab, setTab] = useState('comments');
  const [comment, setComment] = useState('');
  const [mentions, setMentions] = useState([]);
  const [mentionOptions, setMentionOptions] = useState([]);
  const [desc, setDesc] = useState('');
  const [manual, setManual] = useState({ minutes: '', date: isoDate(), note: '' });
  const [link, setLink] = useState({ to_id: '', type: 'relates' });
  const [merging, setMerging] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [applyingReview, setApplyingReview] = useState(false);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef(null);
  const { openTask: goTask } = useTaskNavigation();

  const load = useCallback(() => api.get(`/api/tasks/${id}`).then((d) => { setT(d); setDesc(d.description || ''); setError(''); }).catch((e) => setError(e.message)), [id]);
  useEffect(() => { setT(null); load(); }, [load]);
  useEffect(() => {
    if (t?.id === id && !t.can_edit) onClose();
  }, [t, id, onClose]);
  useEffect(() => {
    setMentions([]);
    setMentionOptions([]);
    let active = true;
    api.get(`/api/tasks/${id}/mentions`).then((people) => { if (active) setMentionOptions(peopleOptions(people)); }).catch(() => {});
    return () => { active = false; };
  }, [id]);
  useEffect(() => {
    if (!staff) return;
    api.get('/api/users').then((u) => setUsers(u.filter((x) => x.active && x.role !== 'requester'))).catch(() => {});
    api.get('/api/plan/options').then(setPlans).catch(() => {});
  }, [staff]);

  const apply = async (promise, okMsg) => {
    const r = await safe(promise);
    if (r) { setT(r.task || r); setDesc((r.task || r).description || ''); notifyChange(); if (okMsg) toast(okMsg, 'ok'); }
    return r;
  };
  const patch = (body) => apply(api.patch(`/api/tasks/${id}`, body));
  const changeStatus = async (taskId, status) => {
    const request = api.patch(`/api/tasks/${taskId}`, { status });
    const result = await apply(taskId === id ? request : request.then(() => api.get(`/api/tasks/${id}`)));
    if (result) window.dispatchEvent(new Event('tf-timer'));
  };
  const assign = async (assignee_ids) => {
    setAssigning(assignee_ids);
    try { await patch({ assignee_ids }); }
    finally { setAssigning(null); }
  };

  const upload = async (files) => {
    if (!files?.length) return;
    await apply(api.upload(`/api/tasks/${id}/attachments`, files), 'Файлы загружены');
  };
  const onPaste = (e) => {
    const imgs = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) return;
    e.preventDefault();
    upload(imgs.map((f, i) => new File([f], `screenshot-${Date.now()}-${i}.png`, { type: f.type })));
  };

  if (error) return <Modal title="Редактирование" onClose={onClose}><div className="badge bad" role="alert">{error}</div></Modal>;
  if (!t || t.id !== id) return <Modal title="Редактирование" onClose={onClose}><div className="muted">Загрузка…</div></Modal>;
  if (!t.can_edit) return null;

  const closed = ['done', 'cancelled'].includes(t.status);
  const canEditCore = staff || (t.reporter_id === user.id && (t.triage_state === 'clarification'
    || (t.triage_state === 'waiting' && t.status === 'new')));
  const canEditStatus = canChangeTaskStatus(user, t);
  const myTimer = t.timer_users?.includes(user.id);
  const logged = hrs(t.logged_seconds);
  const lastAi = t.ai_reviews?.[0];
  const appliedReview = t.applied_ai_review;
  const applyReview = async () => {
    setApplyingReview(true);
    try { await apply(api.post(`/api/tasks/${t.id}/ai-review/apply`, { review_id: lastAi.id }), 'Оценка ИИ применена'); }
    finally { setApplyingReview(false); }
  };
  const canSaveResult = staff && (canEditStatus || t.reporter_id === user.id);
  const canChooseResponsible = lead || t.reporter_id === user.id || t.assignee_id === user.id;
  const leadTime = t.closed_at ? (Date.parse(t.closed_at) - Date.parse(t.created_at)) / 3600000 : null;
  const cycleTime = t.started_at && t.closed_at ? (Date.parse(t.closed_at) - Date.parse(t.started_at)) / 3600000 : null;
  const people = new Map(t.assignees.map((u) => [u.id, u]));
  for (const u of users) if (lead || u.id === user.id || people.has(u.id)) people.set(u.id, u);
  const assigneeOptions = peopleOptions([...people.values()]).map((o) => ({ ...o, disabled: !lead && o.value !== user.id }));
  const taskPlans = planOptions(plans);
  if (t.plan_item_id && !plans.some((p) => p.id === t.plan_item_id)) {
    taskPlans.push({ value: t.plan_item_id, label: t.plan_title || `#${t.plan_item_id}` });
  }

  return (
    <Modal title={t.type === 'request' ? 'Редактирование заявки' : 'Редактирование задачи'} className="task-edit-modal" wide onClose={onClose}>
      <div onPaste={onPaste}>
        <div className="task-editor-head">
          <div className="row wrap">
            <span className="muted">#{t.id}</span>
            <Badge tone="brand">{labels.task_type[t.type] || t.type}</Badge>
            {t.triage_state && <Badge tone="muted">{TRIAGE_LABEL[t.triage_state]}</Badge>}
            {t.merged_into && <Badge tone="warn">объединена с <a href="#" onClick={(e) => { e.preventDefault(); goTask(t.merged_into.id); }}>#{t.merged_into.id}</a></Badge>}
            <div className="spacer" />
            {staff && !closed && (myTimer
              ? <button className="btn danger" onClick={() => stopTimer().then(load)}>■ Остановить таймер</button>
              : <button className="btn primary" onClick={() => startTimer(t.id).then(load)}><Icon n="play" size={12} fill /> {canEditStatus ? 'Начать работу' : 'Запустить таймер'}</button>)}
          </div>
          <input
            className="title-input" aria-label="Название" style={{ width: '100%' }} defaultValue={t.title} key={`${t.id}-${t.title}`} disabled={!canEditCore}
            onBlur={(e) => e.target.value.trim() && e.target.value !== t.title && patch({ title: e.target.value })}
          />
          <TaskDeadlineBanner task={t} />
        </div>

        <div className="task-editor-body">
          <div className="card">
            <TaskStatusSwitch key={t.id} value={t.status} editable={canEditStatus} onChange={(status) => changeStatus(t.id, status)} />
            <div className="props">
              <Field label="Приоритет">
                <select value={t.priority} disabled={!staff} onChange={(e) => patch({ priority: e.target.value })}>
                  {Object.entries(labels.priority).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </Field>
              <SearchSelect field label="Тип" disabled={!staff} value={t.type}
                options={[...new Set([t.type, ...types])].map((code) => ({ value: code, label: labels.task_type[code] || code }))}
                onChange={(type) => type !== t.type && patch({ type })} />
              <SearchSelect field multiple deferred label="Исполнители" placeholder="Найти сотрудников" disabled={!staff || assigning !== null}
                value={assigning ?? t.assignee_ids} options={assigneeOptions} onChange={assign} />
              {staff && t.assignees.length > 1 && <SearchSelect field label="Ответственный"
                disabled={!canChooseResponsible} value={t.assignee_id} options={peopleOptions(t.assignees)}
                onChange={(primary_assignee_id) => patch({ primary_assignee_id })} />}
              <SearchSelect field label="Пункт плана на год" emptyLabel="— вне плана —" disabled={!staff}
                value={t.plan_item_id || ''} options={taskPlans} onChange={(value) => patch({ plan_item_id: value || null })} />
              <Field label="Срок">
                <input type="date" defaultValue={t.due_date || ''} key={`d${t.due_date}`} disabled={!canEditCore} onBlur={(e) => (e.target.value || null) !== t.due_date && patch({ due_date: e.target.value || null })} />
              </Field>
              {staff && (
                <>
                  <Field label={appliedReview ? 'Расчётная оценка для плана, часов' : 'Оценка, часов'}
                    hint={appliedReview ? 'Середина принятого диапазона' : undefined}>
                    <input type="number" min="0" step="0.1" defaultValue={t.estimate_hours ?? ''} key={`e${t.estimate_hours}`} onBlur={(e) => {
                      const estimate_hours = e.target.value === '' ? null : Number(e.target.value);
                      if (estimate_hours !== t.estimate_hours) patch({ estimate_hours });
                    }} />
                  </Field>
                  <Field label="Сложность (1–5)">
                    <select value={t.complexity || ''} onChange={(e) => patch({ complexity: e.target.value || null })}>
                      <option value="">—</option>
                      {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </Field>
                  <SearchSelect field freeText deferred label="Подразделение-заказчик" placeholder="Найти или ввести подразделение"
                    value={t.requester_department || ''} options={departmentOptions(departments)}
                    onChange={(value) => patch({ requester_department: value })} />
                </>
              )}
            </div>
            <div className="row wrap small muted" style={{ gap: 14 }}>
              <span>Создана: {fmtDateTime(t.created_at)} · {t.reporter_name || '—'}</span>
              <span>В работе с: {fmtDateTime(t.started_at)}</span>
              {t.closed_at && <span>Закрыта: {fmtDateTime(t.closed_at)}</span>}
              {leadTime !== null && <span>Срок от создания: {Math.round(leadTime * 10) / 10} ч</span>}
              {cycleTime !== null && <span>В работе: {Math.round(cycleTime * 10) / 10} ч</span>}
            </div>
            {staff && (t.estimate_hours > 0 || logged > 0) && (
              <div className="row" style={{ marginTop: 10 }}>
                <span className="small">Затрачено {logged} ч{appliedReview ? ` · оценка ${reviewRange(appliedReview)} ч` : t.estimate_hours ? ` из ${t.estimate_hours} ч` : ''}</span>
                <div className="grow"><Progress value={t.estimate_hours ? (logged / t.estimate_hours) * 100 : 100} tone={t.estimate_hours && logged > t.estimate_hours * 1.25 ? 'bad' : undefined} /></div>
              </div>
            )}
            <AppliedTaskReview review={appliedReview} />
          </div>

          <div className="card">
            <div className="section-title">Описание</div>
            <textarea
              value={desc} onChange={(e) => setDesc(e.target.value)} disabled={!canEditCore} placeholder="Что нужно сделать, критерии готовности, ссылки…"
              onBlur={() => desc !== (t.description || '') && patch({ description: desc })} style={{ minHeight: 120 }}
            />
          </div>

          {!!t.template_fields.length && canEditCore && <TemplateValues key={t.id} fields={t.template_fields}
            values={t.form_values} save={(form_values) => patch({ form_values })} />}
          {canSaveResult && <WorkResult key={t.id} initial={t.work_result} save={(work_result) => patch({ work_result })} />}
          {t.reporter_id === user.id && t.triage_state === 'clarification' && (
            <div className="card"><button className="btn" onClick={() => apply(api.post(`/api/tasks/${id}/triage`, { action: 'resubmit' }))}>
              Отправить уточнение на разбор
            </button></div>
          )}
          {staff && (
            <div className="card">
              <div className="section-title">
                <span>Подзадачи {t.subtasks.total > 0 && <span className="muted">({t.subtasks.done}/{t.subtasks.total})</span>}</span>
                <button className="btn sm" onClick={() => openNewTask({
                  parent_id: t.id, plan_item_id: t.plan_item_id || '', requester_department: t.requester_department,
                })}>+ Подзадача</button>
              </div>
              {t.subtask_list.map((s) => (
                <div className="list-item" key={s.id}>
                  <input type="checkbox" aria-label={`Готово: ${s.title}`} checked={s.status === 'done'} disabled={!canChangeTaskStatus(user, s)}
                    onChange={(e) => changeStatus(s.id, e.target.checked ? 'done' : 'todo')} />
                  <a href="#" className="grow" onClick={(e) => { e.preventDefault(); goTask(s.id); }}>#{s.id} {s.title}</a>
                  <AssigneeAvatars task={s} /><Badge>{labels.task_status[s.status]}</Badge>
                </div>
              ))}
              {!t.subtask_list.length && <div className="muted small">Нет подзадач. Разбейте большую задачу на части — прогресс плана считается по ним.</div>}
            </div>
          )}

          {staff && (
            <div className="card">
              <div className="section-title">
                <span>Связи</span>
                <button className="btn sm" onClick={() => setMerging(true)} disabled={!lead || !canEditStatus || !!t.merged_into_id}>Объединить с дубликатом…</button>
              </div>
              {t.links.map((l) => (
                <div className="list-item" key={l.id}>
                  <Badge tone="info">{{ relates: 'связана', blocks: l.direction === 'out' ? 'блокирует' : 'блокируется', duplicates: l.direction === 'out' ? 'дублирует' : 'дублируется' }[l.type]}</Badge>
                  <a href="#" className="grow" onClick={(e) => { e.preventDefault(); goTask(l.task_id); }}>#{l.task_id} {l.title}</a>
                  <Badge>{labels.task_status[l.status]}</Badge>
                  <button className="icon-btn" title="Убрать связь" onClick={() => apply(api.del(`/api/tasks/${t.id}/links/${l.id}`))}>✕</button>
                </div>
              ))}
              {t.merged_sources?.length > 0 && <div className="small muted" style={{ marginTop: 6 }}>Влиты дубликаты: {t.merged_sources.map((m) => `#${m.id}`).join(', ')}</div>}
              <form className="row" style={{ marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); apply(api.post(`/api/tasks/${t.id}/links`, link)).then(() => setLink({ ...link, to_id: '' })); }}>
                <select style={{ width: 150 }} value={link.type} onChange={(e) => setLink({ ...link, type: e.target.value })}>
                  <option value="relates">связана с</option><option value="blocks">блокирует</option><option value="duplicates">дублирует</option>
                </select>
                <input type="number" placeholder="№ задачи" style={{ width: 120 }} value={link.to_id} onChange={(e) => setLink({ ...link, to_id: e.target.value })} />
                <button className="btn sm" disabled={!link.to_id}>Связать</button>
              </form>
            </div>
          )}

          <div className="card">
            <div className="section-title">Вложения и скриншоты</div>
            <div className="attach-grid">
              {t.attachments.map((a) => {
                const img = /^image\/(png|jpe?g|gif|webp)$/.test(a.mime);
                return (
                  <div className="attach" key={a.id}>
                    {img && <a href={fileUrl(a.id)} target="_blank" rel="noreferrer"><img src={fileUrl(a.id)} alt={a.filename} /></a>}
                    <a href={fileUrl(a.id)} target="_blank" rel="noreferrer" style={{ wordBreak: 'break-all' }}>{img ? '' : ''}{a.filename}</a>
                    <div className="muted">{Math.round(a.size / 1024)} КБ · {a.user_name}</div>
                    {(a.user_id === user.id || lead) && <button className="btn sm ghost danger" onClick={() => window.confirm('Удалить файл?') && apply(api.del(`/api/tasks/${t.id}/attachments/${a.id}`))}>Удалить</button>}
                  </div>
                );
              })}
            </div>
            <div
              className={`dropzone ${drag ? 'over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); upload([...e.dataTransfer.files]); }}
            >
              Перетащите файлы сюда, нажмите <a href="#" onClick={(e) => { e.preventDefault(); fileRef.current.click(); }}>выбрать</a> или вставьте скриншот из буфера (Ctrl+V)
              <input ref={fileRef} type="file" multiple hidden onChange={(e) => { upload([...e.target.files]); e.target.value = ''; }} />
            </div>
          </div>

          {staff && (
            <div className="card">
              <div className="section-title">
                <span>Учёт времени · {fmtDuration(t.logged_seconds)}</span>
              </div>
              <form className="row wrap" onSubmit={(e) => { e.preventDefault(); apply(api.post('/api/time/manual', { task_id: t.id, ...manual }), 'Время добавлено').then((r) => r && setManual({ ...manual, minutes: '', note: '' })); }}>
                <input type="number" min="1" placeholder="минут" style={{ width: 100 }} value={manual.minutes} onChange={(e) => setManual({ ...manual, minutes: e.target.value })} />
                <input type="date" max={isoDate()} style={{ width: 150 }} value={manual.date} onChange={(e) => setManual({ ...manual, date: e.target.value })} />
                <input type="text" placeholder="Что делали (необязательно)" className="grow" value={manual.note} onChange={(e) => setManual({ ...manual, note: e.target.value })} />
                <button className="btn sm" disabled={!manual.minutes}>+ Списать время</button>
              </form>
              <div style={{ marginTop: 8 }}>
                {t.time_entries.map((e) => (
                  <div className="list-item small" key={e.id}>
                    <Avatar name={e.user_name} size={20} />
                    <span className="nowrap">{fmtDateTime(e.started_at)}</span>
                    <b className="nowrap">{e.running ? '⏺ идёт' : fmtDuration(e.seconds)}</b>
                    <Badge>{e.source === 'timer' ? 'таймер' : 'вручную'}</Badge>
                    <span className="muted grow">{e.note}</span>
                    {!e.running && (e.user_id === user.id || lead) && <button className="icon-btn" title="Удалить запись" onClick={async () => { if (window.confirm('Удалить запись времени?')) { await safe(api.del(`/api/time/${e.id}`)); load(); notifyChange(); } }}>✕</button>}
                  </div>
                ))}
                {!t.time_entries.length && <div className="muted small">Времени пока не списано</div>}
              </div>
            </div>
          )}

          {staff && (
            <div className="card">
              <div className="section-title">
                <span>✦ ИИ-анализ сложности и затрат</span>
                <button className="btn sm primary" disabled={aiBusy} onClick={async () => { setAiBusy(true); await apply(api.post(`/api/tasks/${t.id}/ai-review`, {})); setAiBusy(false); }}>
                  {aiBusy ? 'Анализирую…' : lastAi ? 'Обновить заключение' : 'Оценить'}
                </button>
              </div>
              {!lastAi && <div className="muted small">Модель оценит сложность по описанию и истории похожих закрытых задач и сопоставит с реально списанным временем.</div>}
              {lastAi && (
                <div>
                  <TaskAnalysis review={lastAi} showMetrics={lastAi.id !== appliedReview?.id} />
                  {lastAi.id !== appliedReview?.id && <div className="row" style={{ marginTop: 8 }}>
                    <div className="spacer" />
                    <button className="btn sm" disabled={applyingReview} onClick={applyReview}>Принять сложность и оценку</button>
                  </div>}
                </div>
              )}
            </div>
          )}

          <div className="card">
            <div className="tabs">
              <button className={tab === 'comments' ? 'active' : ''} onClick={() => setTab('comments')}>Обсуждение ({t.comments.length})</button>
              <button className={tab === 'activity' ? 'active' : ''} onClick={() => setTab('activity')}>История ({t.activity.length})</button>
            </div>
            {tab === 'comments' ? (
              <>
                {t.comments.map((c) => (
                  <div className="comment" key={c.id}>
                    <div className="row small muted"><Avatar name={c.user_name} size={20} /><b style={{ color: 'var(--text)' }}>{c.user_name}</b><span>{fmtDateTime(c.created_at)}</span>
                      {(c.user_id === user.id || lead) && <button className="icon-btn" style={{ marginLeft: 'auto' }} onClick={() => apply(api.del(`/api/tasks/${t.id}/comments/${c.id}`))}>✕</button>}
                    </div>
                    <div className="body">{c.body}</div>
                  </div>
                ))}
                <form style={{ marginTop: 10 }} onSubmit={async (e) => {
                  e.preventDefault();
                  if (comment.trim() && await apply(api.post(`/api/tasks/${t.id}/comments`, { body: comment, mentions }))) {
                    setComment(''); setMentions([]);
                  }
                }}>
                  <textarea style={{ minHeight: 70 }} placeholder="Комментарий…" value={comment} onChange={(e) => setComment(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.currentTarget.form.requestSubmit(); } }} />
                  {!!mentionOptions.length && <SearchSelect field multiple label="Упомянуть" value={mentions} options={mentionOptions}
                    onChange={setMentions} placeholder="Найти коллегу" />}
                  <div className="row" style={{ marginTop: 6 }}><span className="muted small">Ctrl+Enter — отправить</span><div className="spacer" /><button className="btn primary sm" disabled={!comment.trim()}>Отправить</button></div>
                </form>
              </>
            ) : (
              <>
                {t.activity.map((a) => (
                  <div className="list-item small" key={a.id}><span className="muted nowrap">{fmtDateTime(a.created_at)}</span><b>{a.user_name}</b><span>{activityText(a, labels.task_status)}</span></div>
                ))}
                {!t.activity.length && <Empty>Нет записей</Empty>}
              </>
            )}
          </div>
        </div>
      </div>
      {merging && <MergeModal task={t} onClose={() => setMerging(false)} onDone={(target) => { setMerging(false); notifyChange(); goTask(target); }} />}
    </Modal>
  );
}
