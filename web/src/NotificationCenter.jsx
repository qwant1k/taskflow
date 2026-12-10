import { createContext, useContext, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, safe } from './api.js';
import { Empty, fmtDateTime, Icon, Modal, useData } from './ui.jsx';
import { useTaskNavigation } from './task-display.js';

const EVENTS = {
  assigned: 'Вас назначили исполнителем', responsible: 'Вы отвечаете за результат', comment: 'Новый комментарий',
  mentioned: 'Вас упомянули', deadline: 'Срок задачи приближается', deadline_overdue: 'Срок задачи истёк', accepted: 'Заявка принята',
  clarification: 'Заявка возвращена на уточнение', rejected: 'Заявка отклонена',
  resubmitted: 'Поступило уточнение', status: 'Изменился статус',
};

const NotificationContext = createContext({});
export const useNotifications = () => useContext(NotificationContext);

export function NotificationProvider({ children }) {
  const feed = useData(() => api.get('/api/workspace/notifications'), []);
  const { reload } = feed;
  useEffect(() => {
    const interval = setInterval(reload, 30000);
    const refresh = () => { if (!document.hidden) reload(); };
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', refresh); };
  }, [reload]);
  return <NotificationContext.Provider value={feed}>{children}</NotificationContext.Provider>;
}

export default function NotificationCenter() {
  const { from } = useTaskNavigation();
  const [open, setOpen] = useState(false);
  const { data, reload, error } = useNotifications();
  const unread = data?.unread || 0;
  const mark = async (id) => {
    if (await safe(api.patch('/api/workspace/notifications', id ? { id } : {}))) reload();
  };
  return (
    <>
      <button type="button" className="btn notification-button" aria-label={unread ? `Уведомления, непрочитанных: ${unread}` : 'Уведомления'}
        title="Уведомления" onClick={() => { setOpen(true); reload(); }}>
        <Icon n="bell" size={18} />
        {unread > 0 && <span className="notification-count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && <Modal title="Уведомления" onClose={() => setOpen(false)}
        footer={unread > 0 && <button className="btn" onClick={() => mark()}>Отметить все прочитанными</button>}>
        {error && <p role="alert">{error}</p>}
        {data?.items.map((item) => (
          <Link className={`notification-item ${item.read_at ? '' : 'unread'}`} to={`/tasks/${item.task_id}`} state={{ from }} key={item.id}
            onClick={() => { if (!item.read_at) mark(item.id); setOpen(false); }}>
            <b>{EVENTS[item.kind] || 'Обновление задачи'}</b>
            <span>#{item.task_id} · {item.title}</span>
            <span className="muted small">{[item.actor_name, fmtDateTime(item.created_at)].filter(Boolean).join(' · ')}</span>
          </Link>
        ))}
        {data && !data.items.length && <Empty>Уведомлений пока нет</Empty>}
      </Modal>}
    </>
  );
}
