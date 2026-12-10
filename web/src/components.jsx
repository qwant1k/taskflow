import { api, notifyChange, safe } from './api.js';
import { Avatar, Badge, Icon, VERDICT_LABEL, VERDICT_TONE, hrs } from './ui.jsx';
import { useDirectories } from './directories.jsx';
import { reviewRange } from './TaskAnalysis.jsx';
import { DeadlineBadge } from './DeadlineWarnings.jsx';

export async function startTimer(taskId) {
  const r = await safe(api.post('/api/time/start', { task_id: taskId }));
  if (r) { window.dispatchEvent(new Event('tf-timer')); notifyChange(); }
  return r;
}

export async function stopTimer() {
  const r = await safe(api.post('/api/time/stop', {}));
  if (r) { window.dispatchEvent(new Event('tf-timer')); notifyChange(); }
  return r;
}

export const openNewTask = (preset = {}) => window.dispatchEvent(new CustomEvent('tf-new-task', { detail: preset }));

export const canChangeTaskStatus = (user, task) =>
  user.role === 'admin' || (user.role !== 'requester' && task.assignee_ids.includes(user.id));

export function AssigneeAvatars({ task, names = false }) {
  if (!task.assignees.length) return names ? <span className="muted">—</span> : <Avatar />;
  return (
    <span className="row wrap">
      {task.assignees.map((u) => (
        <span key={u.id} className={`row ${task.assignees.length > 1 && u.id === task.assignee_id ? 'responsible-avatar' : ''}`}
          title={task.assignees.length > 1 && u.id === task.assignee_id ? `Ответственный: ${u.name}` : undefined}>
          <Avatar name={u.name} />{names && u.name}
        </span>
      ))}
    </span>
  );
}

export function Chips({ t, showDeadline = true }) {
  const { labels } = useDirectories();
  return (
    <>
      {t.type !== 'task' && <Badge tone="brand">{labels.task_type[t.type] || t.type}</Badge>}
      {(t.priority === 'high' || t.priority === 'urgent') && <Badge tone={t.priority}>{labels.priority[t.priority]}</Badge>}
      {showDeadline && <DeadlineBadge task={t} showDate />}
      {t.plan_title && <Badge tone="info" title="Пункт годового плана"><Icon n="target" size={12} /> {t.plan_title}</Badge>}
      {t.subtasks?.total > 0 && <Badge title="Подзадачи"><Icon n="check" size={12} /> {t.subtasks.done}/{t.subtasks.total}</Badge>}
      {t.blocked && <Badge tone="warn">Заблокирована</Badge>}
      {(t.applied_ai_review || t.estimate_hours || t.logged_seconds > 0) && (
        <Badge tone={t.estimate_hours && hrs(t.logged_seconds) > t.estimate_hours * 1.25 ? 'warn' : 'muted'} title="Затрачено / оценка">
          <Icon n="timer" size={12} /> {hrs(t.logged_seconds)}{t.applied_ai_review ? ` / ${reviewRange(t.applied_ai_review)}` : t.estimate_hours ? ` / ${t.estimate_hours}` : ''} ч
        </Badge>
      )}
      {['higher_than_expected', 'lower_than_expected'].includes(t.ai_verdict) && (
        <Badge tone={VERDICT_TONE[t.ai_verdict]} title={VERDICT_LABEL[t.ai_verdict]}><Icon n="spark" size={12} /> проверить</Badge>
      )}
    </>
  );
}

export function TaskCard({ t, onOpen, onStart, draggable = true, myId }) {
  const running = t.timer_users?.includes(myId);
  const canStart = onStart && !['done', 'cancelled'].includes(t.status);
  return (
    <div
      className={`tcard p-${t.priority} s-${t.status}`}
      draggable={draggable}
      onDragStart={(e) => {
        if (!draggable) { e.preventDefault(); return; }
        e.dataTransfer.setData('application/x-taskflow-task', String(t.id));
        e.dataTransfer.effectAllowed = 'move';
        e.currentTarget.classList.add('dragging');
      }}
      onDragEnd={(e) => e.currentTarget.classList.remove('dragging')}
      onClick={() => onOpen(t.id)}
    >
      <div className="row">
        <span className="id">#{t.id}</span>
        {t.timer_users?.length > 0 && <span className="pulse" title="Идёт учёт времени" />}
        <div className="spacer" />
        {canStart && !running && (
          <button className="icon-btn" title="Запустить таймер" onClick={(e) => { e.stopPropagation(); onStart(t.id); }}><Icon n="play" size={13} fill /></button>
        )}
        <AssigneeAvatars task={t} />
      </div>
      <div className="title">{t.title}</div>
      <div className="meta"><Chips t={t} /></div>
    </div>
  );
}
