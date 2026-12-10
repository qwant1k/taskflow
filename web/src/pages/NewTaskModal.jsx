import { useEffect, useState } from 'react';
import { api, safe } from '../api.js';
import { Field, Modal } from '../ui.jsx';
import { useAuth } from '../auth.js';
import SearchSelect, { departmentOptions, peopleOptions, planOptions } from '../SearchSelect.jsx';
import { useDirectories } from '../directories.jsx';

export default function NewTaskModal({ preset = {}, onClose, onCreated }) {
  const { user } = useAuth();
  const { departments, types, labels, own_department, templates = {} } = useDirectories();
  const staff = user.role !== 'requester';
  const [f, setF] = useState({
    title: '', description: '', type: staff ? 'task' : 'request', priority: 'normal', due_date: '',
    plan_item_id: '', estimate_hours: '',
    parent_id: '', template_type: '', form_values: {}, primary_assignee_id: '', ...preset,
    assignee_ids: preset.assignee_ids ?? (preset.assignee_id ? [Number(preset.assignee_id)] : []),
  });
  const [users, setUsers] = useState([]);
  const [plans, setPlans] = useState([]);
  const [busy, setBusy] = useState(false);
  const select = (k) => (value) => setF((x) => ({ ...x, [k]: value }));
  const set = (k) => (e) => select(k)(e.target.value);
  const category = f.type === 'request' ? f.template_type || 'request' : f.type;
  const fields = templates[category] || [];

  useEffect(() => {
    if (staff) {
      api.get('/api/users').then((u) => setUsers(u.filter((x) => x.active && x.role !== 'requester'))).catch(() => {});
      api.get('/api/plan/options').then(setPlans).catch(() => {});
    }
  }, [staff]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    const body = { ...f };
    body.template_type = category;
    body.primary_assignee_id = f.assignee_ids.includes(f.primary_assignee_id) ? f.primary_assignee_id : undefined;
    delete body.assignee_id;
    for (const k of ['plan_item_id', 'estimate_hours', 'parent_id', 'due_date']) if (body[k] === '') delete body[k];
    const r = await safe(api.post('/api/tasks', body));
    setBusy(false);
    if (r) onCreated(r);
  };

  return (
    <Modal
      title={f.type === 'request' ? 'Новая заявка' : f.parent_id ? `Новая подзадача к #${f.parent_id}` : 'Новая задача'}
      onClose={onClose}
      wide
      footer={<>
        <button type="button" className="btn" onClick={onClose}>Отмена</button>
        <button className="btn primary" form="new-task" disabled={busy || !f.title.trim()}>Создать</button>
      </>}
    >
      <form id="new-task" onSubmit={submit}>
        <Field label="Что нужно сделать"><input type="text" autoFocus required maxLength={300} value={f.title} onChange={set('title')} placeholder="Например: изменить контакты на странице «О фонде»" /></Field>
        <Field label="Описание" hint="Чем подробнее описание, тем точнее потом оценка сложности и отчёт">
          <textarea value={f.description} onChange={set('description')} />
        </Field>
        <div className="form-grid">
          <Field label="Приоритет">
            <select value={f.priority} onChange={set('priority')}>
              {Object.entries(labels.priority).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Срок (если есть)"><input type="date" value={f.due_date} onChange={set('due_date')} /></Field>
          <SearchSelect field freeText label="Подразделение-заказчик" placeholder="Найти или ввести подразделение"
            value={f.requester_department ?? own_department ?? user.department ?? ''}
            options={departmentOptions(departments)} onChange={select('requester_department')} />
          {staff && <SearchSelect field label="Тип" value={f.type} options={types.map((code) => ({ value: code, label: labels.task_type[code] }))}
            onChange={(type) => setF((v) => ({ ...v, type, template_type: '', form_values: {} }))} />}
          {f.type === 'request' && <SearchSelect field label="Шаблон заявки" emptyLabel="Обычная заявка" value={f.template_type}
            options={types.filter((code) => code !== 'request' && templates[code]?.length).map((code) => ({ value: code, label: labels.task_type[code] }))}
            onChange={(template_type) => setF((v) => ({ ...v, template_type, form_values: {} }))} />}
          {staff && (
            <SearchSelect field multiple label="Исполнители" placeholder="Найти сотрудников"
              value={f.assignee_ids} options={peopleOptions(users)} onChange={select('assignee_ids')} />
          )}
          {staff && f.assignee_ids.length > 1 && <SearchSelect field label="Ответственный"
            value={f.assignee_ids.includes(f.primary_assignee_id) ? f.primary_assignee_id : f.assignee_ids[0]}
            options={peopleOptions(users.filter((u) => f.assignee_ids.includes(u.id)))} onChange={select('primary_assignee_id')} />}
          {staff && (
            <SearchSelect field label="Пункт плана на год" emptyLabel="— вне плана —"
              value={f.plan_item_id === '' ? '' : Number(f.plan_item_id)} options={planOptions(plans)} onChange={select('plan_item_id')} />
          )}
          {staff && <Field label="Оценка, часов"><input type="number" min="0" step="0.5" value={f.estimate_hours} onChange={set('estimate_hours')} /></Field>}
        </div>
        {!!fields.length && <div className="task-template-fields">
          {fields.map((field) => <Field key={field.id} label={`${field.label}${field.required ? ' *' : ''}`}>
            <textarea required={field.required} maxLength={5000} value={f.form_values[field.id] || ''}
              onChange={(e) => setF((v) => ({ ...v, form_values: { ...v.form_values, [field.id]: e.target.value } }))} />
          </Field>)}
        </div>}
      </form>
    </Modal>
  );
}
