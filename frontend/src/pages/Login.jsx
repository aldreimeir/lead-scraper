import { useState } from 'react';
import { post } from '../api.js';
import { Button, Callout, Field, Input } from '../components/ui.jsx';

export default function Login({ onLogin, configured }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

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
    <div className="flex min-h-screen">
      <div className="relative hidden w-[46%] flex-col justify-between overflow-hidden bg-night p-12 text-night-text lg:flex">
        <div className="font-serif text-[15px] tracking-brand text-white">HUMAN STUDIOS</div>
        <div>
          <p className="max-w-md font-serif text-[34px] leading-snug text-white">
            Sydney’s fashion, beauty and fragrance houses, found and introduced, one considered email at a time.
          </p>
          <p className="mt-6 text-sm text-night-muted">Lead finding and Gmail outreach for hello@humanstudios.co</p>
        </div>
        <div className="text-[12px] uppercase tracking-[0.22em] text-night-muted">Outreach · Sydney</div>
        <div className="pointer-events-none absolute -right-24 top-1/3 h-80 w-80 rounded-full border border-gold/20" />
        <div className="pointer-events-none absolute -right-10 top-[42%] h-48 w-48 rounded-full border border-gold/30" />
      </div>
      <div className="flex flex-1 items-center justify-center px-6 py-16">
        <form onSubmit={submit} className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <div className="font-serif text-[15px] tracking-brand">HUMAN STUDIOS</div>
          </div>
          <h1 className="text-[32px]">Sign in</h1>
          <p className="mt-2 text-sm text-ink-muted">Use the username and password set on the server.</p>
          {!configured && (
            <Callout tone="warn" className="mt-6" title="Login isn’t set up yet">
              Set <code>AUTH_PASSWORD</code> (and <code>AUTH_USER</code>) in your hosting environment variables, then reload.
            </Callout>
          )}
          <div className="mt-8 space-y-4">
            <Field label="Username" htmlFor="u">
              <Input id="u" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
            </Field>
            <Field label="Password" htmlFor="p">
              <Input id="p" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            {error && <p className="text-sm text-bad">{error}</p>}
            <Button type="submit" variant="primary" className="w-full py-2.5" loading={busy} disabled={!username || !password}>Sign in</Button>
          </div>
        </form>
      </div>
    </div>
  );
}
