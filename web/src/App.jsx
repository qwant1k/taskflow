import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api, getToken, setToken, notifyChange, safe } from './api.js';
import { flushSync } from 'react-dom';
import { Toasts, Avatar, Icon, ROLE_LABEL, fmtClock } from './ui.jsx';
import { AuthCtx, useAuth } from './auth.js';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import TaskList from './pages/TaskList.jsx';
import Tasks from './pages/Tasks.jsx';
import Plan from './pages/Plan.jsx';
import Reports from './pages/Reports.jsx';
import Admin from './pages/Admin.jsx';
import NewTaskModal from './pages/NewTaskModal.jsx';
import { DirectoryProvider } from './directories.jsx';
import NotificationCenter, { NotificationProvider } from './NotificationCenter.jsx';
import { GlobalDeadlineBanner } from './DeadlineWarnings.jsx';
import TaskOverview from './pages/TaskOverview.jsx';
import { useTaskNavigation } from './task-display.js';

function TimerWidget() {
  const [active, setActive] = useState(null);
  const [tick, setTick] = useState(0);
  const { from } = useTaskNavigation();

  const load = useCallback(() => api.get('/api/time/active').then(setActive).catch(() => {}), []);
  useEffect(() => {
    load();
    const poll = setInterval(load, 30000);
    window.addEventListener('tf-timer', load);
    return () => { clearInterval(poll); window.removeEventListener('tf-timer', load); };
  }, [load]);
  useEffect(() => {
    if (!active) return undefined;
    const i = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(i);
  }, [active]);

  if (!active) return null;
  const elapsed = (Date.now() - Date.parse(active.started_at)) / 1000 + tick * 0;
  const stop = async () => {
    const r = await safe(api.post('/api/time/stop', {}));
    if (r) { setActive(null); notifyChange(); }
  };
  return (
    <div className="timer">
      <span className="pulse" />
      <Link to={`/tasks/${active.task_id}`} state={{ from }} title={active.task?.title}>
        #{active.task_id}
      </Link>
      <span className="clock">{fmtClock(elapsed)}</span>
      <button className="btn sm danger" onClick={stop}><Icon n="stop" size={10} fill /> Стоп</button>
    </div>
  );
}

function ThemeToggle() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || '');
  const dark = theme ? theme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  const flip = (e) => {
    const next = dark ? 'light' : 'dark';
    const apply = () => {
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('tf-theme', next); } catch { /* ignore */ }
      setTheme(next);
    };
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!document.startViewTransition || reduce) { apply(); return; }
    const { clientX: x, clientY: y } = e;
    const r = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    document.startViewTransition(() => flushSync(apply)).ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
        { duration: 700, easing: 'cubic-bezier(.4,0,.2,1)', pseudoElement: '::view-transition-new(root)' },
      );
    }).catch(() => {});
  };
  return <button className="btn theme-btn" onClick={flip} title={dark ? 'Светлая тема' : 'Тёмная тема'} aria-label="Сменить тему"><Icon n={dark ? 'sun' : 'moon'} size={17} /></button>;
}

function NavBar({ items }) {
  const ref = useRef(null);
  const [ind, setInd] = useState({ x: 0, w: 0 });
  const loc = useLocation();
  const measure = useCallback(() => {
    const a = ref.current?.querySelector('a.active');
    if (a) setInd({ x: a.offsetLeft, w: a.offsetWidth });
  }, []);
  useLayoutEffect(measure, [loc.pathname, items.length, measure]);
  useEffect(() => {
    window.addEventListener('resize', measure);
    document.fonts?.ready.then(measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);
  return (
    <nav className="nav" ref={ref}>
      <span className="nav-ind" style={{ transform: `translateX(${ind.x}px)`, width: ind.w, opacity: ind.w ? 1 : 0 }} />
      {items.map(([to, label, icon, end]) => (
        <NavLink key={to} to={to} end={end} className={({ isActive }) => (isActive ? 'active' : '')}><Icon n={icon} size={16} /><span className="label">{label}</span></NavLink>
      ))}
    </nav>
  );
}

function BoardRedirect() {
  const [params] = useSearchParams();
  const search = new URLSearchParams(params);
  search.set('view', 'board');
  return <Navigate to={{ pathname: '/tasks', search: `?${search}` }} replace />;
}

function Shell() {
  const { user, logout } = useAuth();
  const [params] = useSearchParams();
  const [creating, setCreating] = useState(null);
  const legacyTask = params.get('task');
  const staff = user.role !== 'requester';
  const lead = ['admin', 'manager'].includes(user.role);

  useEffect(() => {
    const h = (e) => setCreating(e.detail || {});
    window.addEventListener('tf-new-task', h);
    return () => window.removeEventListener('tf-new-task', h);
  }, []);

  const navigate = useNavigate();
  const location = useLocation();
  const { openTask } = useTaskNavigation();
  const content = useRef(null);
  useLayoutEffect(() => { if (content.current) content.current.scrollTop = 0; }, [location.pathname]);

  if (/^[1-9]\d*$/.test(legacyTask || '')) {
    const back = new URLSearchParams(params);
    back.delete('task');
    back.delete('edit');
    const from = location.pathname + (back.size ? `?${back}` : '');
    return <Navigate to={`/tasks/${legacyTask}`} state={location.state || { from }} replace />;
  }

  const items = staff
    ? [['/', 'Мой день', 'home', true], ['/tasks', 'Задачи', 'list'],
      ['/plan', 'План на год', 'target'], ['/reports', 'Отчёты', 'chart'],
      ...(user.role === 'admin' ? [['/admin', 'Администрирование', 'users']] : [])]
    : [['/', 'Мои заявки', 'list', true]];

  return (
    <div className="app">
      <header className="mast">
        <div className="topbar">
          <a className="wordmark" href="/" onClick={(e) => { e.preventDefault(); navigate('/'); }}><i><Icon n="logo" size={18} /></i>TaskFlow</a>
          <NavBar items={items} />
          {staff && <TimerWidget />}
          <NotificationCenter />
          <ThemeToggle />
          <button className="btn primary" onClick={() => setCreating({})}><Icon n="plus" size={16} /> {staff ? 'Задача' : 'Новая заявка'}</button>
          <div className="who">
            <Avatar name={user.name} size={32} />
            <div><b>{user.name}</b><span>{ROLE_LABEL[user.role]}</span></div>
            <button className="icon-btn" onClick={logout} title="Выйти" aria-label="Выйти"><Icon n="logout" size={17} /></button>
          </div>
        </div>
        <GlobalDeadlineBanner />
      </header>
      <div className="main">
        <div className="content" ref={content}>
          <div className="sheet">
          <Routes>
            <Route path="/tasks/:id" element={<TaskOverview />} />
            {staff ? (
              <>
                <Route path="/" element={<Dashboard />} />
                <Route path="/board" element={<BoardRedirect />} />
                <Route path="/tasks" element={<Tasks />} />
                <Route path="/plan" element={<Plan />} />
                <Route path="/triage" element={<Navigate to="/tasks" replace />} />
                <Route path="/reports" element={<Reports lead={lead} />} />
                <Route path="/admin" element={user.role === 'admin' ? <Admin /> : <Navigate to="/" />} />
              </>
            ) : (
              <><Route path="/" element={<TaskList requesterView />} /><Route path="/tasks" element={<TaskList requesterView />} /></>
            )}
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
          </div>
        </div>
      </div>
      {creating && (
        <NewTaskModal
          preset={creating}
          onClose={() => setCreating(null)}
          onCreated={(t) => {
            setCreating(null);
            notifyChange();
            openTask(t.id);
          }}
        />
      )}
      <Toasts />
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(!getToken());
  const navigate = useNavigate();

  useEffect(() => {
    if (getToken()) api.get('/api/auth/me').then((r) => setUser(r.user)).catch(() => setToken(null)).finally(() => setReady(true));
    const out = () => { setUser(null); };
    window.addEventListener('tf-logout', out);
    return () => window.removeEventListener('tf-logout', out);
  }, []);

  const value = {
    user,
    login: (token, u) => { setToken(token); setUser(u); },
    logout: () => { setToken(null); setUser(null); navigate('/'); },
  };
  if (!ready) return null;
  return <AuthCtx.Provider value={value}>{user ? <DirectoryProvider><NotificationProvider><Shell /></NotificationProvider></DirectoryProvider> : <Login />}</AuthCtx.Provider>;
}
