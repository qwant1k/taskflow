import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth.js';
import { openNewTask } from '../components.jsx';
import Board from './Board.jsx';
import TaskList from './TaskList.jsx';

export default function Tasks() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const board = params.get('view') === 'board';
  const switchView = (showBoard) => {
    if (showBoard === board) return;
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (showBoard) next.set('view', 'board');
      else {
        next.delete('view');
        next.delete('team');
      }
      return next;
    });
  };

  return <>
    <div className="page-head">
      <h1>Задачи</h1><div className="spacer" />
      <button className="btn primary" onClick={() => openNewTask({ type: 'request', assignee_ids: [user.id] })}>+ Заявка себе</button>
    </div>
    <div className="tabs" role="group" aria-label="Представление задач">
      <button type="button" className={board ? '' : 'active'} aria-pressed={!board} onClick={() => switchView(false)}>Список</button>
      <button type="button" className={board ? 'active' : ''} aria-pressed={board} onClick={() => switchView(true)}>Доска</button>
    </div>
    {board ? <Board /> : <TaskList />}
  </>;
}
