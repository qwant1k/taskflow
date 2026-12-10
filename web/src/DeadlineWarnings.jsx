import { Link } from 'react-router-dom';
import { useNotifications } from './NotificationCenter.jsx';
import { Badge, fmtDate, Icon } from './ui.jsx';

function useDeadlineWarning(task) {
  const period = useNotifications().data?.deadlines;
  if (!period?.settings.show_task_warnings || !task.due_date || task.triage_state === 'rejected'
    || ['done', 'cancelled'].includes(task.status)) return null;
  if (task.due_date < period.today) return { tone: 'bad', text: 'Срок просрочен' };
  if (task.due_date === period.today) return { tone: 'warn', text: 'Срок сегодня' };
  if (task.due_date <= period.through) return { tone: 'warn', text: 'Срок приближается' };
  return null;
}

export function DeadlineBadge({ task, showDate = false }) {
  const warning = useDeadlineWarning(task);
  if (!task.due_date || (!warning && !showDate)) return null;
  return <Badge tone={warning?.tone || 'muted'} title="Срок">
    <Icon n="clock" size={12} />
    {warning ? warning.text : fmtDate(task.due_date)}
    {warning && showDate && <> · {fmtDate(task.due_date)}</>}
  </Badge>;
}

export function TaskDeadlineBanner({ task }) {
  const warning = useDeadlineWarning(task);
  if (!warning) return null;
  return <div className={`deadline-banner ${warning.tone}`}>
    <Icon n="clock" size={17} />
    <b>{warning.text}</b><span>{fmtDate(task.due_date)}</span>
  </div>;
}

export function GlobalDeadlineBanner() {
  const period = useNotifications().data?.deadlines;
  if (!period?.settings.show_global_banner || (!period.counts.overdue && !period.counts.soon)) return null;
  return <aside className="deadline-summary" aria-label="Сроки моих задач">
    {period.counts.overdue > 0 && <Link className="deadline-banner bad" to="/tasks?mine=1&overdue=1">
      <Icon n="clock" size={17} /><b>Просрочено задач: {period.counts.overdue}</b>
    </Link>}
    {period.counts.soon > 0 && <Link className="deadline-banner warn" to="/tasks?mine=1&due_soon=1">
      <Icon n="clock" size={17} /><b>Подходит срок: {period.counts.soon}</b>
    </Link>}
  </aside>;
}
