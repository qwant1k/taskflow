import { useState } from 'react';
import { api, notifyChange, safe, toast } from '../api.js';
import { Field, useData } from '../ui.jsx';

const ENDPOINT = '/api/workspace/deadline-settings';
const OPTIONS = [
  ['notify_soon', 'Уведомлять о приближении срока'],
  ['notify_overdue', 'Уведомлять о просрочке'],
  ['show_global_banner', 'Показывать сводку по моим задачам на всех страницах'],
  ['show_task_warnings', 'Показывать предупреждения рядом с задачами и в карточке'],
];

function DeadlineForm({ settings }) {
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setDraft((previous) => ({ ...previous, [key]: value }));
  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const saved = await safe(api.put(ENDPOINT, { ...draft, warning_days: Number(draft.warning_days) }));
      if (saved) {
        setDraft(saved);
        notifyChange();
        toast('Настройки сроков сохранены', 'ok');
      }
    } finally { setSaving(false); }
  };
  return <form className="card deadline-settings" onSubmit={save}>
    <Field label="За сколько календарных дней предупреждать" hint="Укажите 0, чтобы предупреждение появлялось только в день срока.">
      <input type="number" min="0" max="90" step="1" required disabled={saving} value={draft.warning_days}
        onChange={(event) => set('warning_days', event.target.value)} />
    </Field>
    <p className="muted small">Уведомления получают автор и исполнители открытой задачи.</p>
    <div className="deadline-options">
      {OPTIONS.map(([key, label]) => (
        <label key={key}><input type="checkbox" disabled={saving} checked={draft[key]} onChange={(event) => set(key, event.target.checked)} />{label}</label>
      ))}
    </div>
    <button className="btn primary" type="submit" disabled={saving}>{saving ? 'Сохранение…' : 'Сохранить настройки'}</button>
  </form>;
}

export default function DeadlineSettings() {
  const { data, error } = useData(() => api.get(ENDPOINT), []);
  if (error) return <div className="badge bad" role="alert">{error}</div>;
  if (!data) return <div className="muted">Загрузка настроек…</div>;
  return <DeadlineForm settings={data} />;
}
