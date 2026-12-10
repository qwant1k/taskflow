import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, notifyChange, safe } from '../api.js';
import { Badge, Empty, Field, Modal, fmtDuration, useData } from '../ui.jsx';
import SearchSelect, { peopleOptions } from '../SearchSelect.jsx';
import { TRIAGE_LABEL, useTaskNavigation } from '../task-display.js';

const ACTIONS = { accept: 'Принять', clarify: 'Уточнить', reject: 'Отклонить' };

export default function Triage() {
  const { from } = useTaskNavigation();
  const { data, error } = useData(() => api.get('/api/tasks/triage'), []);
  const users = useData(() => api.get('/api/users'), []);
  const [decision, setDecision] = useState(null);
  const [reason, setReason] = useState('');
  const [assignees, setAssignees] = useState([]);
  const [busy, setBusy] = useState(false);
  const people = peopleOptions((users.data || []).filter((u) => u.active && u.role !== 'requester'));
  const decide = (task, action) => { setReason(''); setAssignees(task.assignee_ids); setDecision({ task, action }); };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    const result = await safe(api.post(`/api/tasks/${decision.task.id}/triage`, {
      action: decision.action, reason, assignee_ids: assignees,
    }));
    setBusy(false);
    if (result) { setDecision(null); notifyChange(); }
  };
  return <>
    <div className="page-head"><h1>Разбор заявок</h1></div>
    {error && <p role="alert">{error}</p>}
    {data && !data.length && <Empty>Нет заявок на разбор</Empty>}
    <div className="triage-list">
      {[...(data || [])].sort((a, b) => (a.triage_waiting_at || a.created_at).localeCompare(b.triage_waiting_at || b.created_at)).map((task) => (
        <article className="card triage-card" key={task.id}>
          <div className="row wrap">
            <Badge tone={task.triage_state === 'clarification' ? 'warn' : 'brand'}>{TRIAGE_LABEL[task.triage_state]}</Badge>
            <span className="muted small">С поступления · {fmtDuration((Date.now() - Date.parse(task.triage_waiting_at || task.created_at)) / 1000)}</span>
          </div>
          <h3><Link to={`/tasks/${task.id}`} state={{ from }}>#{task.id} · {task.title}</Link></h3>
          <div className="muted small">{[task.reporter_name, task.requester_department].filter(Boolean).join(' · ')}</div>
          {task.description && <p className="triage-preview">{task.description}</p>}
          <div className="row wrap">{Object.entries(ACTIONS).map(([action, label]) => (
            <button key={action} type="button" className={`btn sm ${action === 'accept' ? 'primary' : action === 'reject' ? 'danger' : ''}`}
              onClick={() => decide(task, action)}>{label}</button>
          ))}</div>
        </article>
      ))}
    </div>
    {decision && <Modal title={`${ACTIONS[decision.action]} заявку #${decision.task.id}`} onClose={() => setDecision(null)}
      footer={<><button className="btn" onClick={() => setDecision(null)}>Отмена</button>
        <button className="btn primary" form="triage-form" disabled={busy || (decision.action !== 'accept' && !reason.trim())}>{ACTIONS[decision.action]}</button></>}>
      <form id="triage-form" onSubmit={submit}>
        {decision.action === 'accept' && <SearchSelect field multiple label="Назначить исполнителей" value={assignees} options={people} onChange={setAssignees} />}
        <Field label={decision.action === 'clarify' ? 'Что нужно уточнить' : decision.action === 'reject' ? 'Причина отказа' : 'Комментарий заказчику'}>
          <textarea autoFocus value={reason} maxLength={2000} required={decision.action !== 'accept'} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </form>
    </Modal>}
  </>;
}
