import { useState } from 'react';
import { api, notifyChange, safe } from '../api.js';
import { BOARD_COLUMNS, useData } from '../ui.jsx';
import { TaskCard, canChangeTaskStatus, startTimer } from '../components.jsx';
import { useAuth } from '../auth.js';
import { useDirectories } from '../directories.jsx';
import TaskFilters, { useTaskFilters } from '../TaskFilters.jsx';
import { useTaskNavigation } from '../task-display.js';

export default function Board() {
  const { user } = useAuth();
  const { labels } = useDirectories();
  const { openTask } = useTaskNavigation();
  const [over, setOver] = useState(null);
  const controls = useTaskFilters({ board: true });
  const query = controls.apiQuery.toString();
  const tasksQ = useData(() => api.get(`/api/tasks?board=1&parent=none&${query}`), [query, controls.deadlineKey]);

  const move = async (id, status) => {
    const task = tasksQ.data?.find((t) => t.id === id);
    if (!task || task.status === status || !canChangeTaskStatus(user, task)) return;
    tasksQ.setData((rows) => rows.map((row) => row.id === id ? { ...row, status } : row));
    if (await safe(api.patch(`/api/tasks/${id}`, { status }))) window.dispatchEvent(new Event('tf-timer'));
    notifyChange();
  };

  return (
    <>
      <TaskFilters controls={controls} path="/board" board />
      {tasksQ.error && <div className="badge bad">{tasksQ.error}</div>}
      <div className="board">
        {BOARD_COLUMNS.map((status) => {
          const col = (tasksQ.data || []).filter((t) => t.status === status);
          return (
            <div key={status} className={`column c-${status} ${over === status ? 'over' : ''}`}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes('application/x-taskflow-task')) return;
                e.preventDefault();
                setOver(status);
              }}
              onDragLeave={() => setOver((o) => o === status ? null : o)}
              onDrop={(e) => { e.preventDefault(); setOver(null); move(Number(e.dataTransfer.getData('application/x-taskflow-task')), status); }}>
              <div className="column-head"><span>{labels.task_status[status]}</span><span className="count">{col.length}</span></div>
              {col.map((t) => <TaskCard key={t.id} t={t} myId={user.id} draggable={canChangeTaskStatus(user, t)}
                onOpen={openTask} onStart={t.can_edit ? startTimer : undefined} />)}
              {!col.length && <div className="empty small">Нет задач</div>}
            </div>
          );
        })}
      </div>
      <p className="muted small">Завершённые задачи показываются 14 дней. Администратор и исполнители могут перетаскивать карточки.</p>
    </>
  );
}
