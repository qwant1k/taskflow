import { useTaskNavigation } from '../task-display.js';
import { api, notifyChange, safe } from '../api.js';
import { BOARD_COLUMNS, Badge, Empty, fmtDate, hrs, useData, Count, Icon } from '../ui.jsx';
import { canChangeTaskStatus, Chips, openNewTask, startTimer } from '../components.jsx';
import { useAuth } from '../auth.js';
import SearchSelect, { peopleOptions } from '../SearchSelect.jsx';
import { useDirectories } from '../directories.jsx';

function MiniTable({ tasks, onOpen, onStart, extra, empty }) {
  const { labels } = useDirectories();
  if (!tasks.length) return <Empty>{empty}</Empty>;
  return (
    <table>
      <tbody>
        {tasks.map((t) => (
          <tr key={t.id} className="click" onClick={() => onOpen(t.id)}>
            <td className="muted" style={{ width: 50 }}>#{t.id}</td>
            <td>
              <div>{t.title}</div>
              <div className="row wrap" style={{ gap: 4, marginTop: 2 }}><Chips t={t} /></div>
            </td>
            <td><Badge tone={t.status === 'in_progress' ? 'info' : 'muted'}>{labels.task_status[t.status]}</Badge></td>
            <td className="nowrap">{extra ? extra(t) : null}{onStart && !t.timer_users?.length && (
              <button className="btn sm" onClick={(e) => { e.stopPropagation(); onStart(t.id); }}><Icon n="play" size={11} fill /> Старт</button>
            )}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const { labels } = useDirectories();
  const { openTask: open } = useTaskNavigation();
  const { data, error } = useData(() => api.get('/api/reports/dashboard'), []);
  const usersQ = useData(() => api.get('/api/users'), []);
  const lead = ['admin', 'manager'].includes(user.role);

  const assign = async (t, assignee_ids) => {
    if (!assignee_ids.length) return;
    const patch = { assignee_ids };
    if (t.status === 'new' && canChangeTaskStatus(user, t)) patch.status = 'todo';
    await safe(api.patch(`/api/tasks/${t.id}`, patch));
    notifyChange();
  };

  if (error) return <div className="badge bad">{error}</div>;
  if (!data) return null;
  const s = data.by_status;
  const people = (usersQ.data || []).filter((u) => u.active && u.role !== 'requester');

  return (
    <>
      <div className="page-head"><h1>Мой день</h1><span className="muted">{new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
        <div className="spacer" /><button className="btn primary" onClick={() => openNewTask({ type: 'request', assignee_ids: [user.id] })}>+ Заявка себе</button></div>
      <div className="tiles">
        <div className="tile"><div className="num"><Count>{data.my_tasks.length}</Count></div><div className="lbl">моих открытых задач</div></div>
        <div className="tile"><div className="num"><Count>{data.my_tasks.filter((t) => t.status === 'in_progress').length}</Count></div><div className="lbl">в работе сейчас</div></div>
        <div className="tile"><div className="num"><Count>{hrs(data.my_week_hours * 3600)}</Count></div><div className="lbl">часов за 7 дней</div></div>
        <div className="tile"><div className="num" style={{ color: data.overdue.length ? 'var(--bad)' : undefined }}><Count>{data.overdue.length}</Count></div><div className="lbl">просрочено {lead ? '(у команды)' : ''}</div></div>
        {lead && <div className="tile"><div className="num"><Count>{s.new}</Count></div><div className="lbl">входящих заявок</div></div>}
      </div>

      {BOARD_COLUMNS.slice(0, 4).some((k) => s[k] > 0) && (
        <>
          <h2>Поток подразделения</h2>
          <div className="flow">
            {BOARD_COLUMNS.slice(0, 4).filter((k) => s[k] > 0).map((k) => (
              <div key={k} className={`f-${k}`} style={{ flexGrow: s[k] }} title={`${labels.task_status[k]}: ${s[k]}`}><b>{s[k]}</b>{labels.task_status[k]}</div>
            ))}
          </div>
        </>
      )}

      <div className="grid2">
        <div className="card flush">
          <div style={{ padding: '12px 14px 0' }}><h2>Мои задачи</h2></div>
          <MiniTable tasks={data.my_tasks} onOpen={open} onStart={startTimer} empty="Нет назначенных задач" />
        </div>

        {lead ? (
          <div className="card flush">
            <div style={{ padding: '12px 14px 0' }}><h2>Без исполнителя</h2></div>
            <MiniTable
              tasks={data.unassigned} onOpen={open} empty="Все задачи распределены"
              extra={(t) => (
                <SearchSelect className="quick-assign" label="Назначить исполнителей" placeholder="Назначить…"
                  multiple deferred value={t.assignee_ids} options={peopleOptions(people)} onChange={(ids) => assign(t, ids)} />
              )}
            />
          </div>
        ) : (
          <div className="card flush">
            <div style={{ padding: '12px 14px 0' }}><h2>Просроченные</h2></div>
            <MiniTable tasks={data.overdue} onOpen={open} empty="Просрочек нет" />
          </div>
        )}
      </div>

      {lead && data.overdue.length > 0 && (
        <div className="card flush" style={{ marginTop: 16 }}>
          <div style={{ padding: '12px 14px 0' }}><h2>Просрочено по срокам</h2></div>
          <MiniTable tasks={data.overdue} onOpen={open} extra={(t) => <span className="muted small" style={{ marginRight: 8 }}>до {fmtDate(t.due_date)} · {t.assignees.map((u) => u.name).join(', ') || 'без исполнителя'}</span>} />
        </div>
      )}
    </>
  );
}
