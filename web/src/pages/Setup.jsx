import { useState } from 'react';
import { api } from '../api.js';
import { Field, Icon } from '../ui.jsx';

/** Мастер первоначальной настройки: показывается, пока в новой базе нет ни одного пользователя. */
export default function Setup({ info, onDone }) {
  const [form, setForm] = useState({ code: '', name: '', email: info?.admin_email && info.admin_email !== 'admin@local' ? info.admin_email : '', department: '', password: '', repeat: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (form.password !== form.repeat) { setError('Пароли не совпадают'); return; }
    setBusy(true);
    try {
      const { repeat, ...body } = form;
      const r = await api.post('/api/setup', body);
      onDone(r.token, r.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit} style={{ width: 'min(520px, 100%)' }}>
        <div className="logo"><Icon n="logo" size={26} /></div>
        <h1>Первый запуск</h1>
        <p className="muted" style={{ marginTop: 0, marginBottom: 20 }}>
          Это новая установка TaskFlow. Создайте учётную запись администратора. Остальное (Active Directory, базу данных, справочники) можно настроить потом в разделе «Администрирование».
        </p>
        <Field label="Код настройки" hint="Напечатан в журнале сервера при запуске, например: docker compose logs app или journalctl -u taskflow">
          <input required autoFocus autoComplete="off" spellCheck={false} value={form.code} onChange={set('code')} placeholder="XXXX-XXXX-XXXX" style={{ fontFamily: 'var(--mono)', letterSpacing: '.05em' }} />
        </Field>
        <Field label="Имя администратора"><input required value={form.name} onChange={set('name')} placeholder="Иванов Иван" autoComplete="name" /></Field>
        <Field label="Email (логин для входа)"><input type="email" required value={form.email} onChange={set('email')} placeholder="admin@company.kz" autoComplete="username" /></Field>
        <Field label="Подразделение" hint="Необязательно. Попадёт в справочник подразделений."><input value={form.department} onChange={set('department')} placeholder="Управление цифровизации" /></Field>
        <Field label="Пароль" hint="Не менее 10 символов"><input type="password" required minLength={10} value={form.password} onChange={set('password')} autoComplete="new-password" /></Field>
        <Field label="Пароль ещё раз"><input type="password" required minLength={10} value={form.repeat} onChange={set('repeat')} autoComplete="new-password" /></Field>
        {!info?.secret_from_env && (
          <p className="muted small" style={{ marginTop: 0 }}>JWT_SECRET не задан в окружении: сервер сгенерировал его сам и хранит в каталоге вложений. Для боевой установки лучше задать его в .env.</p>
        )}
        {error && <div className="badge bad" style={{ marginBottom: 12 }}>{error}</div>}
        <button className="btn primary" style={{ width: '100%', padding: '11px 14px' }} disabled={busy}>Создать администратора и войти <Icon n="arrow" size={16} /></button>
      </form>
    </div>
  );
}
