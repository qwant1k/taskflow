import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Field, Icon } from '../ui.jsx';
import { useAuth } from '../auth.js';
import Setup from './Setup.jsx';

export default function Login() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [mode, setMode] = useState('local');
  const [setup, setSetup] = useState(null);
  useEffect(() => {
    api.get('/api/auth/config').then((c) => setMode(c.mode)).catch(() => {});
    api.get('/api/setup').then(setSetup).catch(() => setSetup({ needed: false }));
  }, []);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.post('/api/auth/login', { login: email, password });
      login(r.token, r.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (setup?.needed) return <Setup info={setup} onDone={login} />;

  return (
    <div className="login">
      <div className="login-orbs" aria-hidden="true"><i /><i /><i /></div>
      <form className="login-card" onSubmit={submit}>
        <div className="logo"><Icon n="logo" size={26} /></div>
        <h1>TaskFlow</h1>
        <p className="muted" style={{ marginTop: 0, marginBottom: 24 }}>Задачи, план года и учёт времени Управления цифровизации{mode !== 'local' && <><br />Вход под учётной записью Windows</>}</p>
        <Field label={mode === 'local' ? 'Email' : 'Логин'} hint={mode === 'local' ? null : 'Доменная учётная запись, как при входе в Windows: ivanov, KFGD\\ivanov или ivanov@kfgd.kz'}>
          <input type="text" name="login" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={mode === 'local' ? 'name@company.kz' : 'ivanov'} />
        </Field>
        <Field label="Пароль"><input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" /></Field>
        {error && <div className="badge bad" style={{ marginBottom: 12 }}>{error}</div>}
        <button className="btn primary" style={{ width: '100%', padding: '11px 14px' }} disabled={busy}>Войти <Icon n="arrow" size={16} /></button>
      </form>
    </div>
  );
}
