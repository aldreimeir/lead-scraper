import { useState } from 'react';
import { post } from '../api.js';
import { usePageTitle } from '../hooks.js';
import { Button, Callout, Field, Input, Led, ThemeSwitch } from '../components/ui.jsx';

export default function Login({ onLogin, configured }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  usePageTitle('Sign in');

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await post('/auth/login', { username, password });
      onLogin(r.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap flex-col gap-6">
      <form onSubmit={submit} className="auth-card" aria-label="Sign in">
        <h1 className="sr-only">Sign in to Human Studios Outreach</h1>
        <div className="auth-logo">human studios</div>
        <div className="mb-7 flex items-center justify-center gap-2.5">
          <Led tone={configured ? 'done' : 'warn'} small />
          <span className="cap">Outreach · Sydney</span>
        </div>
        {!configured && (
          <Callout tone="warn" className="mb-6" title="Login isn’t set up yet">
            Set <code className="kbd">AUTH_PASSWORD</code> (and <code className="kbd">AUTH_USER</code>) in your hosting environment variables, then reload.
          </Callout>
        )}
        <div className="space-y-4">
          <Field label="Username" htmlFor="u">
            <Input id="u" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
          </Field>
          <Field label="Password" htmlFor="p">
            <Input id="p" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {error && <div className="err-bar !mb-0" role="alert">{error}</div>}
          <Button type="submit" variant="primary" className="!mt-6 w-full justify-center py-3" loading={busy} disabled={!username || !password}>Sign in</Button>
        </div>
        <p className="fhint mt-6 text-center">Lead finding and Gmail outreach for hello@humanstudios.co. Use the username and password set on the server.</p>
      </form>
      <ThemeSwitch />
    </div>
  );
}
