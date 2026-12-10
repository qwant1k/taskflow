import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, fileUrl, notifyChange, safe } from '../api.js';
import { Badge, Empty, fmtDate, fmtDateTime, hrs, Icon, useData } from '../ui.jsx';
import { useAuth } from '../auth.js';
import { useDirectories } from '../directories.jsx';
import { activityLabel, TRIAGE_LABEL } from '../task-display.js';
import { AssigneeAvatars } from '../components.jsx';
import TaskAnalysis, { AppliedTaskReview } from '../TaskAnalysis.jsx';
import TaskEditor from './TaskEditor.jsx';
import { TaskDeadlineBanner } from '../DeadlineWarnings.jsx';

const IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export default function TaskOverview() {
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const { labels } = useDirectories();
  const { data: task, error, reload } = useData(() => api.get(`/api/tasks/${id}`), [id]);
  const [busy, setBusy] = useState(false);
  const editButton = useRef(null);
  const wasEditing = useRef(false);
  const editing = params.get('edit') === '1' && task?.can_edit && String(task.id) === id;
  useEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus();
    wasEditing.current = !!editing;
  }, [editing]);
  const completion = task?.ai_reviews.find((item) => item.analysis?.phase === 'completion' && item.created_at >= task.closed_at);
  const awaitingReview = !!task?.ai_review_pending;
  useEffect(() => {
    if (!awaitingReview) return undefined;
    const interval = setInterval(reload, 4000);
    const timeout = setTimeout(() => clearInterval(interval), 96000);
    return () => { clearTimeout(timeout); clearInterval(interval); };
  }, [awaitingReview, reload, id]);
  if (error) return <div className="card" role="alert">{error}</div>;
  if (!task || String(task.id) !== id) return <Empty>Загрузка заявки…</Empty>;
  const decision = task.activity.find((entry) => entry.action === 'triage');
  const photos = task.attachments.filter((file) => IMAGES.has(file.mime));
  const files = task.attachments.filter((file) => !IMAGES.has(file.mime));
  const review = completion || task.ai_reviews[0];
  const run = async () => {
    setBusy(true);
    try { if (await safe(api.post(`/api/tasks/${id}/ai-review`, {}))) reload(); }
    finally { setBusy(false); }
  };
  const back = location.state?.from?.split('?')[0] === location.pathname ? null : location.state?.from;
  const editParams = new URLSearchParams(params);
  editParams.set('edit', '1');
  const closeEditor = () => {
    if (location.state?.editFromView) navigate(-1);
    else setParams((previous) => { const next = new URLSearchParams(previous); next.delete('edit'); return next; }, { replace: true });
  };
  const resubmit = async () => {
    if (await safe(api.post(`/api/tasks/${id}/triage`, { action: 'resubmit' }))) notifyChange();
  };
  const timeline = [
    ...task.activity.filter((entry) => entry.action !== 'comment').map((entry) => ({
      key: `entry-${entry.id}`, at: entry.created_at, actor: entry.user_name, label: activityLabel(entry, labels.task_status),
      body: entry.action === 'triage' ? entry.details.reason : '',
    })),
    ...task.comments.map((comment) => ({ key: `comment-${comment.id}`, at: comment.created_at, actor: comment.user_name,
      label: 'Комментарий', body: comment.body })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return <div className="task-overview">
    <div className="row wrap overview-nav">
      <Link to={back || (user.role === 'requester' ? '/' : '/tasks')}>← Назад к списку</Link>
      <div className="spacer" />
      {task.can_edit && <Link ref={editButton} to={`?${editParams}`} state={{ ...location.state, editFromView: true }} className="btn primary">
        <Icon n="edit" size={15} /> Редактировать
      </Link>}
    </div>
    <header className="card overview-hero">
      <div className="row wrap">
        <span className="muted">#{task.id}</span>
        <Badge tone="brand">{labels.task_type[task.type] || task.type}</Badge>
        <Badge tone={task.status === 'done' ? 'ok' : 'info'}>{labels.task_status[task.status]}</Badge>
        {task.triage_state && <Badge tone={task.triage_state === 'rejected' ? 'bad' : task.triage_state === 'clarification' ? 'warn' : 'muted'}>{TRIAGE_LABEL[task.triage_state]}</Badge>}
      </div>
      <h1>{task.title}</h1>
      <TaskDeadlineBanner task={task} />
      <div className="overview-meta">
        <div><span>Автор</span><b>{task.reporter_name || '—'}</b></div>
        <div><span>Подразделение-заказчик</span><b>{task.requester_department || '—'}</b></div>
        <div><span>Ответственный</span><b>{task.assignee_name || '—'}</b></div>
        <div><span>Срок</span><b>{fmtDate(task.due_date)}</b></div>
        <div><span>Приоритет</span><b>{labels.priority[task.priority]}</b></div>
        {task.plan_title && <div><span>Годовой план</span><b>{task.plan_title}</b></div>}
        <div><span>Затрачено</span><b>{hrs(task.logged_seconds)} ч</b></div>
      </div>
      {!!task.assignees.length && <div className="row wrap"><span className="muted small">Исполнители</span><AssigneeAvatars task={task} names /></div>}
      <AppliedTaskReview review={task.applied_ai_review} />
      {decision?.details.reason && task.triage_state === decision.details.state &&
        <div className="overview-decision"><b>{TRIAGE_LABEL[task.triage_state]}</b><p>{decision.details.reason}</p></div>}
      {user.id === task.reporter_id && task.triage_state === 'clarification' &&
        <button className="btn" onClick={resubmit}>Отправить уточнение на разбор</button>}
    </header>
    <div className="overview-layout">
      <div className="overview-column">
        <section className="card">
          <h2>Описание</h2>
          <p className="task-prose">{task.description || 'Описание не добавлено.'}</p>
          {!!task.template_fields.length && <dl className="overview-fields">{task.template_fields.map((field) =>
            <div key={field.id}><dt>{field.label}</dt><dd className="task-prose">{task.form_values[field.id] || '—'}</dd></div>)}</dl>}
          {task.work_result && <div className="overview-result"><h2>Что выполнено</h2><p className="task-prose">{task.work_result}</p></div>}
        </section>
        {(photos.length > 0 || files.length > 0) && <section className="card">
          <h2>Вложения</h2>
          {!!photos.length && <div className="overview-photos">{photos.map((file) => (
            <a key={file.id} href={fileUrl(file.id)} target="_blank" rel="noreferrer">
              <img src={fileUrl(file.id)} alt={file.filename} loading="lazy" />
              <span>{file.filename}</span>
            </a>))}</div>}
          {files.map((file) => <div key={file.id} className="list-item"><Icon n="download" />
            <a href={fileUrl(file.id)}>{file.filename}</a></div>)}
        </section>}
        <section className="card">
          <div className="row wrap overview-section-head"><h2>Анализ ИИ</h2><div className="spacer" />
            {task.can_edit && <button type="button" className="btn sm" disabled={busy || awaitingReview} onClick={run}>
              {busy || awaitingReview ? 'Анализирую…' : review ? 'Обновить' : 'Проанализировать'}
            </button>}</div>
          <TaskAnalysis review={review} showMetrics={review?.id !== task.applied_ai_review?.id} />
        </section>
      </div>
      <section className="card overview-timeline">
        <h2>Ход работы</h2>
        {timeline.map((event) => <article key={event.key}>
          <b>{event.label}</b><div className="muted small">{fmtDateTime(event.at)} · {event.actor}</div>
          {event.body && <p className="task-prose">{event.body}</p>}
        </article>)}
        {!timeline.length && <Empty>История пока пуста</Empty>}
      </section>
    </div>
    {editing && <TaskEditor key={id} id={Number(id)} onClose={closeEditor} />}
  </div>;
}
