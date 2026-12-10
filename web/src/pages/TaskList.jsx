import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { Badge, Empty, fmtDate, hrs, useData } from '../ui.jsx';
import { AssigneeAvatars, Chips, openNewTask } from '../components.jsx';
import { useDirectories } from '../directories.jsx';
import TaskFilters, { useTaskFilters } from '../TaskFilters.jsx';
import { useTaskNavigation } from '../task-display.js';
import { DeadlineBadge } from '../DeadlineWarnings.jsx';

export default function TaskList({ requesterView = false }) {
  const { labels } = useDirectories();
  const { from, openTask } = useTaskNavigation();
  const controls = useTaskFilters({ defaultOpen: !requesterView });
  const query = controls.apiQuery.toString();
  const { data, error } = useData(() => api.get(`/api/tasks?${query}`), [query, controls.deadlineKey]);
  return (
    <>
      {requesterView && <div className="page-head">
        <h1>Мои заявки</h1><div className="spacer" />
        <button className="btn primary" onClick={() => openNewTask({})}>+ Новая заявка</button>
      </div>}
      <TaskFilters controls={controls} path="/tasks" requester={requesterView} list />
      {error && <div className="badge bad">{error}</div>}
      <div className="card flush admin-table">
        <table>
          <thead><tr><th>№</th><th>Задача</th><th>Статус</th>{!requesterView && <th>Исполнители</th>}<th>Срок</th>{!requesterView && <th className="num">Часы</th>}<th>Создана</th></tr></thead>
          <tbody>
            {(data || []).map((t) => (
              <tr key={t.id} className="click" onClick={() => openTask(t.id)}>
                <td className="muted">#{t.id}</td>
                <td><Link to={`/tasks/${t.id}`} state={{ from }} onClick={(e) => e.stopPropagation()}>{t.title}</Link>
                  <div className="row wrap" style={{ gap: 4, marginTop: 2 }}><Chips t={t} showDeadline={false} /></div></td>
                <td><Badge tone={t.status === 'done' ? 'ok' : t.status === 'in_progress' ? 'info' : 'brand'}>{labels.task_status[t.status]}</Badge></td>
                {!requesterView && <td><AssigneeAvatars task={t} names /></td>}
                <td className="nowrap">{fmtDate(t.due_date)}<div className="deadline-cell"><DeadlineBadge task={t} /></div></td>
                {!requesterView && <td className="num">{hrs(t.logged_seconds)}{t.estimate_hours ? ` / ${t.estimate_hours}` : ''}</td>}
                <td className="muted nowrap">{fmtDate(t.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.length && <Empty>Ничего не найдено</Empty>}
      </div>
    </>
  );
}
