import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { IconLeaf } from '../components/icons';

export default function Login() {
  const { user, signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to="/" replace />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await signIn(email.trim(), password);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <section className="login-art">
        <div className="brand" style={{ padding: 0 }}>
          <span className="brand-mark">
            <IconLeaf />
          </span>
          <span>
            <div className="brand-name">ECO COMMUTE</div>
            <div className="brand-sub">Shuttle admin</div>
          </span>
        </div>
        <div>
          <h1>Every shuttle, seat and safety alert in one place.</h1>
          <p>
            Watch live trips on the map, respond to SOS and route-deviation alerts, and manage your fleet, trips
            and employees.
          </p>
        </div>
        <p className="small">Admin accounts only. Employees use the ECO COMMUTE mobile app.</p>
      </section>

      <div className="login-form-wrap">
        <form className="login-form" onSubmit={submit}>
          <h2 className="page-title">Sign in</h2>
          <p className="page-sub" style={{ marginTop: -6 }}>
            Use your corporate email and password.
          </p>
          {error ? <div className="error-box">{error}</div> : null}
          <label>
            Email
            <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <label>
            Password
            <input
              className="input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          <button className="btn primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  );
}
