import { useLocation, useNavigate } from 'react-router-dom';

export function useTaskNavigation() {
  const location = useLocation();
  const navigate = useNavigate();
  const search = new URLSearchParams(location.search);
  search.delete('edit');
  const from = location.state?.from ?? location.pathname + (search.size ? `?${search}` : '');
  return { from, openTask: (id) => navigate(`/tasks/${id}`, { state: { from } }) };
}

export const TRIAGE_LABEL = {
  waiting: 'Ждёт разбора', accepted: 'Принята', clarification: 'На уточнении', rejected: 'Отклонена',
};

export function activityLabel(activity, statuses) {
  const details = activity.details;
  if (activity.action === 'status') {
    return `${statuses[details.from] || details.from} → ${statuses[details.to] || details.to}`;
  }
  if (activity.action === 'triage') return TRIAGE_LABEL[details.state] || 'Обновлено решение по заявке';
  return {
    created: 'Создание задачи', comment: 'Новый комментарий', attachment: 'Добавлены вложения',
    merged: 'Объединены задачи', link: 'Добавлена связь', time: 'Обновлён учёт времени', updated: 'Обновлена задача',
  }[activity.action] || activity.action;
}
