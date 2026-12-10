import { useId, useState } from 'react';
import { useDirectories } from './directories.jsx';
import { Icon } from './ui.jsx';

const STATUS_ICONS = {
  new: 'list', todo: 'clock', in_progress: 'play', review: 'target', done: 'check', cancelled: 'x',
};
const STATUSES = Object.keys(STATUS_ICONS);

export default function TaskStatusSwitch({ value, editable, onChange }) {
  const { labels } = useDirectories();
  const labelId = useId();
  const [pending, setPending] = useState(null);
  const index = STATUSES.indexOf(value);

  const choose = async (status) => {
    if (pending || status === value) return;
    setPending(status);
    try { await onChange(status); }
    finally { setPending(null); }
  };

  return (
    <div className="field task-status">
      <span id={labelId} className="field-label">Статус задачи</span>
      {editable ? (
        <div className="status-switch" role="group" aria-labelledby={labelId} aria-busy={!!pending}
          style={{ '--status-index': index, '--status-column': index % 3, '--status-row': Math.floor(index / 3) }}>
          <span className="status-switch-marker" aria-hidden="true" />
          {STATUSES.map((status) => (
            <button key={status} type="button" className="status-switch-option" data-status={status}
              aria-pressed={status === value} aria-disabled={pending ? true : undefined}
              title={labels.task_status[status]} onClick={() => choose(status)}>
              {status === pending ? <span className="status-switch-spinner" aria-hidden="true" /> : <Icon n={STATUS_ICONS[status]} />}
              <span className="status-switch-label">{labels.task_status[status]}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="status-readonly">
          <span className="status-readonly-value" data-status={value}><Icon n={STATUS_ICONS[value]} />{labels.task_status[value]}</span>
          <span className="hint">Статус могут менять администратор и назначенные исполнители.</span>
        </div>
      )}
    </div>
  );
}
