import { useMemo, useState } from 'react';
import { useTaskNavigation } from '../task-display.js';
import { api, csvUrl } from '../api.js';
import { Badge, Empty, VERDICT_LABEL, VERDICT_TONE, fmtDate, isoDate, useData, Count, Icon } from '../ui.jsx';
import SearchSelect, { peopleOptions } from '../SearchSelect.jsx';

const daysAgo = (n) => isoDate(new Date(Date.now() - n * 86400000));
const weekOf = (d) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().slice(0, 10);
};

function Group({ title, rows, label }) {
  return (
    <div className="card flush">
      <div style={{ padding: '12px 14px 0' }}><h2>{title}</h2></div>
      <table>
        <thead><tr><th>{label}</th><th className="num">Задач</th><th className="num">Часов</th><th className="num" title="Медиана времени «в работе»">В работе, ч</th><th className="num">Сложн.</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}><td>{r.key}</td><td className="num">{r.count}</td><td className="num">{r.logged_hours}</td><td className="num">{r.median_cycle_hours ?? '—'}</td><td className="num">{r.avg_complexity ?? '—'}</td></tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <Empty>Нет данных</Empty>}
    </div>
  );
}

function ClosedTab({ q, lead }) {
  const { openTask } = useTaskNavigation();
  const { data, error } = useData(() => api.get(`/api/reports/closed?${new URLSearchParams(q)}`), [JSON.stringify(q)]);
  if (error) return <div className="badge bad">{error}</div>;
  if (!data) return null;
  const T = data.totals;
  const maxC = Math.max(1, ...data.throughput.map((w) => w.count));
  return (
    <>
      <div className="tiles">
        <div className="tile"><div className="num"><Count>{T.closed}</Count></div><div className="lbl">закрыто задач</div></div>
        <div className="tile"><div className="num"><Count>{T.logged_hours}</Count></div><div className="lbl">часов затрачено</div></div>
        <div className="tile"><div className="num"><Count>{T.median_cycle_hours ?? '—'}</Count></div><div className="lbl">медиана «в работе», ч</div></div>
        <div className="tile"><div className="num"><Count>{T.median_lead_hours ?? '—'}</Count></div><div className="lbl">медиана от создания, ч</div></div>
        <div className="tile"><div className="num"><Count>{T.estimate_accuracy ?? '—'}</Count></div><div className="lbl">факт / оценка (1.0 = точно)</div></div>
        <div className="tile"><div className="num" style={{ color: T.flagged_by_ai ? 'var(--warn)' : undefined }}><Count>{T.flagged_by_ai}</Count></div><div className="lbl">отмечено ИИ к проверке</div></div>
      </div>
      <div className="grid2" style={{ marginBottom: 16 }}>
        <div className="card">
          <h2>Закрыто по неделям</h2>
          {data.throughput.length ? (
            <div className="bars">
              {data.throughput.map((w) => (
                <div className="bar" key={w.week} title={`${w.count} задач, ${w.logged_hours} ч`}>
                  <b className="small">{w.count}</b><div style={{ height: `${(w.count / maxC) * 100}px` }} /><span>{w.week.slice(5)}</span>
                </div>
              ))}
            </div>
          ) : <Empty>Нет закрытых задач за период</Empty>}
        </div>
        {lead && <Group title="По исполнителям" rows={data.by_assignee} label="Сотрудник" />}
      </div>
      <div className="grid2" style={{ marginBottom: 16 }}>
        <Group title="По пунктам плана" rows={data.by_plan} label="План" />
        <Group title="По подразделениям-заказчикам" rows={data.by_department} label="Подразделение" />
      </div>
      <div className="card flush">
        <div className="row" style={{ padding: '12px 14px 0' }}>
          <h2>Выполненные задачи</h2><div className="spacer" />
          <a className="btn sm" href={csvUrl(q)}><Icon n="download" size={13} /> CSV для Excel</a>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead><tr><th>№</th><th>Задача</th><th>Исполнители</th><th>Закрыта</th><th className="num">Оценка</th><th className="num">Факт</th><th className="num">Сложн.</th><th>Заключение ИИ</th></tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id} className="click" onClick={() => openTask(r.id)}>
                  <td className="muted">#{r.id}</td>
                  <td>{r.title}<div className="muted small">{r.plan !== '—' ? `◎ ${r.plan} · ` : ''}{r.department !== '—' ? r.department : ''}</div></td>
                  <td>{r.assignee}</td><td className="nowrap">{fmtDate(r.closed_at)}</td>
                  <td className="num">{r.estimate_hours ?? '—'}</td><td className="num">{r.logged_hours}</td><td className="num">{r.complexity ?? '—'}</td>
                  <td>{r.ai_verdict ? <Badge tone={VERDICT_TONE[r.ai_verdict]} title={r.ai_low !== null ? `ожидаемо ${r.ai_low}–${r.ai_high} ч` : ''}>{VERDICT_LABEL[r.ai_verdict]}</Badge> : <span className="muted small">не запрашивалось</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.rows.length && <Empty>За выбранный период закрытых задач нет</Empty>}
      </div>
    </>
  );
}

function TimeTab({ q }) {
  const { data, error } = useData(() => api.get(`/api/reports/time?${new URLSearchParams({ from: q.from, to: q.to, ...(q.assignee ? { assignee: q.assignee } : {}) })}`), [JSON.stringify(q)]);
  const cols = useMemo(() => {
    const days = [];
    for (let t = Date.parse(q.from); t <= Date.parse(q.to); t += 86400000) days.push(isoDate(new Date(t)));
    if (days.length <= 31) return days.map((d) => ({ key: d, label: d.slice(8) + '.' + d.slice(5, 7), days: [d], norm: 8 }));
    const weeks = new Map();
    for (const d of days) { const w = weekOf(d); weeks.set(w, [...(weeks.get(w) || []), d]); }
    return [...weeks.entries()].map(([w, ds]) => ({ key: w, label: w.slice(8) + '.' + w.slice(5, 7), days: ds, norm: 40 }));
  }, [q.from, q.to]);
  if (error) return <div className="badge bad">{error}</div>;
  if (!data) return null;
  const cell = (u, c) => c.days.reduce((s, d) => s + (u.days[d] || 0), 0);
  const heat = (h, norm) => (h ? `color-mix(in srgb, var(--sig) ${Math.round(Math.min(80, 10 + (h / norm) * 60))}%, transparent)` : 'transparent');
  return (
    <>
      <div className="card flush" style={{ overflowX: 'auto', marginBottom: 16 }}>
        <table className="heat">
          <thead><tr><th style={{ textAlign: 'left' }}>Сотрудник</th>{cols.map((c) => <th key={c.key}>{c.label}</th>)}<th>Всего, ч</th></tr></thead>
          <tbody>
            {data.users.map((u) => (
              <tr key={u.user_id}>
                <td style={{ textAlign: 'left' }}>{u.name}</td>
                {cols.map((c) => { const h = Math.round(cell(u, c) * 10) / 10; return <td key={c.key} style={{ background: heat(h, c.norm) }}>{h || ''}</td>; })}
                <td><b>{u.total_hours}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.users.length && <Empty>За период нет списаний времени</Empty>}
      </div>
      <div className="card flush">
        <div style={{ padding: '12px 14px 0' }}><h2>На что ушло больше всего времени</h2></div>
        <table><tbody>{data.top_tasks.map((t) => <tr key={t.task_id}><td className="muted" style={{ width: 60 }}>#{t.task_id}</td><td>{t.title}</td><td className="num"><b>{t.hours}</b> ч</td></tr>)}</tbody></table>
      </div>
    </>
  );
}

export default function Reports({ lead }) {
  const [tab, setTab] = useState('closed');
  const [range, setRange] = useState({ from: daysAgo(29), to: isoDate() });
  const [assignee, setAssignee] = useState('');
  const usersQ = useData(() => (lead ? api.get('/api/users') : Promise.resolve([])), [lead]);
  const q = { from: range.from, to: range.to, ...(assignee ? { assignee } : {}) };
  const preset = (n) => setRange({ from: daysAgo(n - 1), to: isoDate() });
  return (
    <>
      <div className="page-head">
        <h1>Отчёты</h1>
        <div className="filters">
          <button className="btn sm" onClick={() => preset(7)}>7 дн.</button>
          <button className="btn sm" onClick={() => preset(30)}>30 дн.</button>
          <button className="btn sm" onClick={() => preset(90)}>90 дн.</button>
          <button className="btn sm" onClick={() => setRange({ from: `${new Date().getFullYear()}-01-01`, to: isoDate() })}>С начала года</button>
          <input type="date" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} />
          <span>—</span>
          <input type="date" value={range.to} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} />
          {lead && (
            <SearchSelect label="Сотрудник" emptyLabel="Все сотрудники" value={assignee}
              options={peopleOptions((usersQ.data || []).filter((u) => u.role !== 'requester'))} onChange={setAssignee} />
          )}
        </div>
      </div>
      {!lead && <p className="muted small">Показаны только ваши данные.</p>}
      <div className="tabs">
        <button className={tab === 'closed' ? 'active' : ''} onClick={() => setTab('closed')}>Выполненные задачи</button>
        <button className={tab === 'time' ? 'active' : ''} onClick={() => setTab('time')}>Учёт рабочего времени</button>
      </div>
      {tab === 'closed' ? <ClosedTab q={q} lead={lead} /> : <TimeTab q={q} />}
    </>
  );
}
