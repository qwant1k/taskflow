import { Children, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { bus } from './api.js';

export const STATUS_LABEL = {
  new: 'Входящие', todo: 'К выполнению', in_progress: 'В работе', review: 'На проверке', done: 'Готово', cancelled: 'Отменена',
};
export const BOARD_COLUMNS = ['new', 'todo', 'in_progress', 'review', 'done'];
export const PRIORITY_LABEL = { low: 'Низкий', normal: 'Обычный', high: 'Высокий', urgent: 'Срочный' };
export const TYPE_LABEL = { request: 'Заявка', task: 'Задача', bug: 'Ошибка', improvement: 'Улучшение' };
export const ROLE_LABEL = { admin: 'Администратор', manager: 'Руководитель', employee: 'Сотрудник', requester: 'Заказчик' };
export const HEALTH_LABEL = {
  done: 'Выполнено', on_track: 'По плану', at_risk: 'Есть риск', behind: 'Отстаёт',
  not_started: 'Не начато', on_hold: 'Пауза', cancelled: 'Отменено',
};
export const PLAN_STATUS_LABEL = { planned: 'Запланировано', in_progress: 'В работе', done: 'Завершено', on_hold: 'Пауза', cancelled: 'Отменено' };
export const VERDICT_LABEL = {
  consistent: 'Затраты соответствуют сложности',
  higher_than_expected: 'Затрачено больше ожидаемого',
  lower_than_expected: 'Затрачено меньше ожидаемого',
  insufficient_data: 'Недостаточно данных о времени',
  estimate_only: 'Предварительная оценка',
};
export const VERDICT_TONE = {
  consistent: 'ok', higher_than_expected: 'warn', lower_than_expected: 'info', insufficient_data: 'muted', estimate_only: 'muted',
};

export const isoDate = (d = new Date()) => d.toISOString().slice(0, 10);
export const fmtDate = (s) => (s ? new Date(s.length === 10 ? `${s}T00:00:00` : s).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');
export const fmtDateTime = (s) => (s ? new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
export function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (!h && !m) return s ? '<1 м' : '0';
  return h ? `${h} ч ${m ? `${m} м` : ''}`.trim() : `${m} м`;
}
export const fmtClock = (seconds) => {
  const s = Math.max(0, Math.floor(seconds));
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
};
export const hrs = (seconds) => Math.round(((seconds || 0) / 3600) * 10) / 10;
export const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';

export function Avatar({ name, size = 24 }) {
  if (!name) return <span className="avatar empty" style={{ width: size, height: size }} title="Не назначен">?</span>;
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return (
    <span className="avatar" title={name} style={{ width: size, height: size, background: `hsl(${192 + h % 36} 63% ${30 + h % 8}%)`, fontSize: size * 0.4 }}>
      {initials(name)}
    </span>
  );
}

export const Badge = ({ tone = 'muted', children, title, stamp }) => <span className={`badge ${tone}${stamp ? ' stamp' : ''}`} title={title}>{children}</span>;

export function Progress({ value, expected, tone }) {
  const v = Math.max(0, Math.min(100, value || 0));
  return (
    <div className="progress" title={expected !== undefined ? `Факт ${v}% · по плану ${expected}%` : `${v}%`}>
      <div className={`progress-fill ${tone || ''}`} style={{ width: `${v}%` }} />
      {expected !== undefined && <div className="progress-expected" style={{ left: `${Math.min(100, expected)}%` }} />}
    </div>
  );
}

export function Modal({ title, onClose, children, wide, footer, className = '' }) {
  const backdrop = useRef(null);
  useEffect(() => {
    const h = (e) => {
      const modals = document.querySelectorAll('.modal-backdrop');
      if (modals[modals.length - 1] !== backdrop.current) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
      if (e.key === 'Tab') {
        const stops = [...backdrop.current.querySelectorAll('button, input, textarea, select, a[href], [tabindex]')]
          .filter((el) => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length);
        if (!stops.length) return;
        const first = stops[0];
        const last = stops.at(-1);
        if (!backdrop.current.contains(document.activeElement) || (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return createPortal(
    <div ref={backdrop} className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''} ${className}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Закрыть"><Icon n="x" size={18} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>, document.body,
  );
}

export const Field = ({ label, children, hint }) => (
  <label className="field">
    <span className="field-label">{label}</span>
    {children}
    {hint && <span className="hint">{hint}</span>}
  </label>
);

export const Empty = ({ children }) => <div className="empty">{children}</div>;

/** Загрузка данных с автоперезагрузкой при изменениях (шина событий). */
export function useData(fn, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const request = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(() => {
    const version = ++request.current;
    return fn().then((d) => {
      if (version === request.current) { setData(d); setError(null); }
    }).catch((e) => {
      if (version === request.current) setError(e.message);
    }).finally(() => {
      if (version === request.current) setLoading(false);
    });
  }, deps);
  useEffect(() => { setLoading(true); load(); }, [load]);
  useEffect(() => {
    bus.addEventListener('change', load);
    return () => bus.removeEventListener('change', load);
  }, [load]);
  return { data, error, loading, reload: load, setData };
}

export function Toasts() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const h = (e) => {
      const id = Math.random();
      setItems((x) => [...x, { id, ...e.detail }]);
      setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 5000);
    };
    window.addEventListener('tf-toast', h);
    return () => window.removeEventListener('tf-toast', h);
  }, []);
  return (
    <div className="toasts">
      {items.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.message}</div>)}
    </div>
  );
}

const ICONS = {
  home: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  board: 'M4 4h4v16H4z M10 4h4v10h-4z M16 4h4v13h-4z',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  chart: 'M3 3v18h18 M8 17v-5 M13 17V7 M18 17v-9',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
  plus: 'M12 5v14M5 12h14',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z M12 1v2 M12 21v2 M4.2 4.2l1.4 1.4 M18.4 18.4l1.4 1.4 M1 12h2 M21 12h2 M4.2 19.8l1.4-1.4 M18.4 5.6l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2',
  check: 'M9 11l3 3L22 4 M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11',
  timer: 'M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M12 9v4l2 2 M9 2h6',
  spark: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z M19 16l.9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9z',
  play: 'M7 4l13 8-13 8z', stop: 'M6 6h12v12H6z',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5 M12 15V3',
  x: 'M18 6L6 18M6 6l12 12',
  bell: 'M18 8a6 6 0 0 0-12 0c0 6-3 7-3 9h18c0-2-3-3-3-9M10 21h4',
  edit: 'M15 5l4 4M4 20l5-1L20 8a2 2 0 0 0-4-4L5 15l-1 5z',
  logo: 'M5 13l4 4L19 7',
};
export function Icon({ n, size = 16, fill, className = '' }) {
  return (
    <svg className={`ico ${className}`} width={size} height={size} viewBox="0 0 24 24" fill={fill ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={n === 'logo' ? 3 : 2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[n]} />
    </svg>
  );
}

/** Число, которое плавно «досчитывается» до значения (для плиток-показателей). */
export function Count({ children }) {
  const text = Children.toArray(children).join('');
  const m = /^(-?\d+(?:\.\d+)?)(.*)$/.exec(text);
  const target = m ? Number(m[1]) : null;
  const [v, setV] = useState(0);
  const cur = useRef(0);
  useEffect(() => {
    if (target === null) return undefined;
    const from = cur.current;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { cur.current = target; setV(target); return undefined; }
    let raf; let t0;
    const step = (t) => {
      t0 ??= t;
      const p = Math.min(1, (t - t0) / 1000);
      cur.current = from + (target - from) * (1 - (1 - p) ** 4);
      setV(cur.current);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  if (!m) return text;
  const dec = (m[1].split('.')[1] || '').length;
  return <>{v.toFixed(dec)}{m[2]}</>;
}
