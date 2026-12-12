// Outreach → Settings: RawLeads' "Email Setup" (provider guide + SMTP form) for hello@humanstudios.co.
// An app password lets the app send through smtp.gmail.com and read replies through imap.gmail.com.
// "Sign in with Google" (the Gmail API walkthrough) stays available for Workspaces that block app passwords,
// and for hosts that block email ports (Railway, below its Pro plan): the page checks that up front.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, get } from '../../api.js';
import EmailSetup, { DnsChecks } from '../../components/EmailSetup.jsx';
import { timeAgo } from '../../format.js';

const ADMIN_2SV = 'https://admin.google.com/ac/security/2sv';
const ADMIN_IMAP = 'https://admin.google.com/ac/apps/gmail/enduseraccess';

function workspaceGuide(email) {
  return {
    id: 'gmail', name: 'Google Workspace', icon: 'G',
    host: 'smtp.gmail.com', port: 587, secure: '0',
    userLabel: 'Gmail address', userPH: email,
    passLabel: 'App password', passPH: '16-character app password',
    steps: [
      { t: `Sign in to Google as ${email} and open the security page`, link: 'https://myaccount.google.com/security', lt: 'myaccount.google.com → Security' },
      { t: 'Under “How you sign in to Google”, make sure 2-Step Verification is ON (app passwords need it)' },
      { t: 'Click App passwords. You may need to search for it in the search bar', link: 'https://myaccount.google.com/apppasswords', lt: 'Open App Passwords ↗' },
      { t: 'Name it “Human Studios Outreach” and click Create' },
      { t: 'Copy the 16-character password shown, paste it in the App password field below and click Save Settings' },
    ],
  };
}

const lbl = { fontSize: 11, color: 'var(--muted)', fontWeight: 700, letterSpacing: '.05em' };
const col = { display: 'flex', flexDirection: 'column', gap: 5 };

export default function OutreachSettings({ smtp, setSmtp }) {
  const [params] = useSearchParams();
  const email = smtp?.expected_email || 'hello@humanstudios.co';
  const domain = email.split('@')[1];
  const guide = workspaceGuide(email);
  const [provider, setProvider] = useState(() => (params.get('gmail') || (smtp?.active === 'gmail_api' && !smtp?.configured) ? 'google' : 'gmail'));
  const [form, setForm] = useState({
    smtp_host: smtp?.smtp_host || guide.host,
    smtp_port: smtp?.smtp_port || guide.port,
    smtp_secure: smtp?.smtp_secure ? '1' : '0',
    smtp_user: smtp?.smtp_user || email,
    smtp_pass: '',
    smtp_from_name: smtp?.smtp_from_name || '',
    smtp_from_email: smtp?.smtp_from_email || email,
  });
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [dns, setDns] = useState(null);
  const [checkingDns, setCheckingDns] = useState(false);
  // Can this server reach Gmail's sending server at all? Railway blocks email ports below Pro.
  const [reach, setReach] = useState(null);
  const [checkingReach, setCheckingReach] = useState(false);
  const [errBlocked, setErrBlocked] = useState(false);

  useEffect(() => { get('/gmail/dns').then(setDns).catch(() => setDns(null)); }, []);
  useEffect(() => { get('/outreach/smtp/reachability').then(setReach).catch(() => setReach(null)); }, []);

  async function recheckReach() {
    setCheckingReach(true);
    try { setReach(await get('/outreach/smtp/reachability?fresh=1')); } catch { /* keep the last result */ }
    setCheckingReach(false);
  }
  function failed(ex, fallback) {
    setErr(ex.message || fallback);
    setErrBlocked(Boolean(ex.data?.smtp_blocked));
    if (ex.data?.smtp_blocked) recheckReach();
  }

  function selectProvider(id) {
    setProvider(id); setMsg(''); setErr(''); setErrBlocked(false);
    if (id === 'gmail') setForm((f) => ({ ...f, smtp_host: guide.host, smtp_port: guide.port, smtp_secure: guide.secure }));
  }
  function upd(k, v) { setForm((f) => ({ ...f, [k]: v })); }

  async function save(e) {
    e.preventDefault(); setSaving(true); setMsg(''); setErr(''); setErrBlocked(false);
    try {
      const res = await api('/outreach/smtp', { method: 'POST', body: form });
      setSmtp(res); setMsg(res.message || '✓ Settings saved successfully!'); upd('smtp_pass', '');
    } catch (ex) { failed(ex, 'Save failed'); }
    setSaving(false);
  }
  async function testConn() {
    setTesting(true); setMsg(''); setErr(''); setErrBlocked(false);
    try {
      const res = await api('/outreach/smtp/test', { method: 'POST', body: form });
      setMsg(res.message || '✓ Connection successful!');
      if (res.saved) setSmtp(await get('/outreach/smtp'));
    } catch (ex) { failed(ex, 'Connection failed — check your credentials and try again'); }
    setTesting(false);
  }
  async function disconnect() {
    if (!window.confirm(`Disconnect ${email}? Queued emails wait until you connect again.`)) return;
    setMsg(''); setErr('');
    try { setSmtp(await api('/outreach/smtp', { method: 'DELETE' })); setMsg('Disconnected. The app password was deleted from the app; you can also revoke it in your Google Account.'); } catch (ex) { setErr(ex.message); }
  }
  async function recheckDns() {
    setCheckingDns(true);
    try { setDns(await get('/gmail/dns?fresh=1')); } catch { /* keep the last result */ }
    setCheckingDns(false);
  }

  const viaApi = smtp?.active === 'gmail_api';
  const smtpBroken = smtp?.configured && smtp?.status === 'error';
  const smtpBlocked = Boolean(reach && !reach.reachable);

  return (
    <div style={{ maxWidth: provider === 'google' ? 920 : 600 }}>
      <h3 style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)', marginBottom: 4 }}>Email Setup</h3>
      <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 24, lineHeight: 1.5 }}>
        Connect {email} so Human Studios Outreach can send outreach on your behalf and spot replies. Select your provider below for a step-by-step guide.
      </p>

      {/* Connection status */}
      {(smtp?.configured || viaApi) && (
        <div className="glass" style={{ padding: '12px 16px', marginBottom: 24, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span style={{
            width: 9, height: 9, borderRadius: '50%', flexShrink: 0,
            background: smtp.ready ? 'radial-gradient(circle at 38% 30%,#ffdcb8,#e0793f 46%,#b5501f)' : '#d05050',
            boxShadow: smtp.ready ? '0 0 7px 1px rgba(224,121,63,.75)' : '0 0 7px rgba(208,80,80,.7)',
          }} />
          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>
              {smtp.mailbox_email || email} <span style={{ fontWeight: 400, color: 'var(--muted)' }}>· {smtp.ready ? 'connected' : 'not working'}{viaApi ? ' with Google sign-in' : ' with an app password'}</span>
            </div>
            <div style={{ fontSize: 12, color: smtpBroken || smtp.sync_error ? '#e07b3f' : 'var(--muted)', marginTop: 2, lineHeight: 1.5 }}>
              {smtpBroken
                ? `Google stopped accepting the app password: ${smtp.last_error || 'sign-in failed'}. Paste a new one below.`
                : smtp.sync_error
                  ? `Sending works, but replies can’t be read: ${smtp.sync_error}`
                  : `Replies checked ${smtp.last_sync_at ? timeAgo(smtp.last_sync_at) : 'soon'} · replies, bounces and opt-outs stop follow-ups`}
            </div>
          </div>
          {smtp.configured && !viaApi && <button type="button" className="btn btn-sm" style={{ color: '#f87171' }} onClick={disconnect}>Disconnect</button>}
        </div>
      )}

      {/* This server can't reach Gmail's sending server: an app password can't work here */}
      {smtpBlocked && !viaApi && (
        <div role="status" style={{ background: 'rgba(224,123,63,.08)', border: '1px solid rgba(224,123,63,.4)', borderRadius: 12, padding: '14px 18px', marginBottom: 24, fontSize: 13, color: 'var(--text)', lineHeight: 1.55 }}>
          <div style={{ fontWeight: 700, marginBottom: 4, color: '#e07b3f' }}>Email ports are blocked on this server</div>
          Gmail’s sending server ({reach.host}) didn’t answer on port {reach.ports.map((p) => p.port).join(' or ')}: {reach.reasonText}.
          {reach.railway ? ' Railway blocks these ports on its Free, Trial and Hobby plans,' : ' The network this app runs on blocks them,'} so an app password can’t send email from here, even the right one.
          {' '}Use <b>Sign in with Google</b> instead: emails go out through the Gmail API over HTTPS, which isn’t blocked, and replies are read the same way.
          {reach.railway && ' Or upgrade Railway to the Pro plan and redeploy; then app passwords work too.'}
          <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            {provider !== 'google' && <button type="button" className="btn-teal btn-sm" onClick={() => selectProvider('google')}>Set up Sign in with Google</button>}
            <button type="button" className="btn btn-ghost btn-sm" onClick={recheckReach} disabled={checkingReach}>{checkingReach ? 'Checking…' : 'Check again'}</button>
          </div>
        </div>
      )}

      {/* Provider selector */}
      <div style={{ marginBottom: 24 }}>
        <label htmlFor="provider" style={{ ...lbl, letterSpacing: '.06em', display: 'block', marginBottom: 8 }}>SELECT YOUR EMAIL PROVIDER</label>
        <select id="provider" style={{ width: '100%', fontSize: 14 }} value={provider} onChange={(e) => selectProvider(e.target.value)}>
          <option value="" disabled>— Choose your email provider —</option>
          <optgroup label={`Google Workspace (${domain})`}>
            <option value="gmail">{smtpBlocked ? 'Gmail — app password (blocked on this server)' : 'Gmail — app password  ✓ Recommended'}</option>
            <option value="google">{smtpBlocked ? 'Gmail — sign in with Google (Gmail API)  ✓ Recommended' : 'Gmail — sign in with Google (Gmail API)'}</option>
          </optgroup>
        </select>
      </div>

      {provider === 'google' ? (
        <>
          <div style={{ background: 'rgba(216,108,45,.06)', border: '1px solid rgba(216,108,45,.2)', borderRadius: 12, padding: '14px 18px', marginBottom: 24, fontSize: 13, color: 'var(--text)', lineHeight: 1.55 }}>
            Use this if your Google Workspace doesn’t allow app passwords, or if this server can’t reach Gmail’s email ports (Railway blocks them on its Free, Trial and Hobby plans).
            It takes about 10 minutes: you create a small Google Cloud app once, then sign in as {email}.
            Emails then go out through the Gmail API instead of SMTP; everything else works the same.
          </div>
          <EmailSetup />
        </>
      ) : (
        <>
          {/* Step-by-step guide */}
          <div style={{ background: 'rgba(216,108,45,.06)', border: '1px solid rgba(216,108,45,.2)', borderRadius: 12, padding: '18px 20px', marginBottom: 24 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
              <div style={{ width: 32, height: 32, borderRadius: 8, background: 'linear-gradient(155deg,#ef985a,#cf6630 48%,#9f4720)', border: '1px solid rgba(120,55,22,.6)', boxShadow: 'inset 0 1px 0 rgba(255,231,200,.6),inset 0 -2px 3px rgba(0,0,0,.42),0 2px 5px rgba(0,0,0,.45),0 0 13px rgba(224,121,63,.42)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, fontSize: 15, color: '#1a0d04', textShadow: '0 1px 0 rgba(255,214,170,.4)', flexShrink: 0 }}>{guide.icon}</div>
              <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>How to get your {guide.name} app password</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {guide.steps.map((step, i) => (
                <div key={step.t} style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                  <div style={{ width: 22, height: 22, borderRadius: '50%', background: 'rgba(216,108,45,.15)', color: 'var(--teal)', fontSize: 11, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, marginTop: 1 }}>{i + 1}</div>
                  <div style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.55 }}>
                    {step.t}{' '}
                    {step.link && <a href={step.link} target="_blank" rel="noreferrer" style={{ color: 'var(--teal)', fontWeight: 600, textDecoration: 'none' }}>{step.lt}</a>}
                  </div>
                </div>
              ))}
            </div>
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid rgba(216,108,45,.15)', fontSize: 12, color: 'var(--muted)', lineHeight: 1.6 }}>
              ⚠ Use the app password, not your normal Google password — only the app password works here.
              {' '}No “App passwords” option? A Workspace admin needs to allow 2-Step Verification
              {' '}(<a href={ADMIN_2SV} target="_blank" rel="noreferrer" style={{ color: 'var(--teal)', textDecoration: 'none' }}>Admin console → 2-Step Verification ↗</a>),
              {' '}or use “sign in with Google” in the list above.
              {' '}Replies are read over IMAP; if the test says they can’t be, turn IMAP on in{' '}
              <a href={ADMIN_IMAP} target="_blank" rel="noreferrer" style={{ color: 'var(--teal)', textDecoration: 'none' }}>Admin console → Gmail → End user access ↗</a>.
            </div>
          </div>

          {/* Status banners */}
          {msg && <div style={{ background: 'rgba(216,108,45,.1)', border: '1px solid var(--accent)', color: 'var(--accent)', borderRadius: 8, padding: '10px 14px', marginBottom: 16, fontSize: 13 }}>{msg}</div>}
          {err && (
            <div className="err-bar" style={{ marginBottom: 16, lineHeight: 1.55 }}>
              {err}
              {errBlocked && (
                <div style={{ marginTop: 10 }}>
                  <button type="button" className="btn-teal btn-sm" onClick={() => selectProvider('google')}>Use Sign in with Google instead</button>
                </div>
              )}
            </div>
          )}

          {/* SMTP form */}
          <form onSubmit={save}>
            <div className="smtp-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 130px 120px', gap: 12, marginBottom: 14 }}>
              <div style={col}>
                <label htmlFor="smtp_host" style={lbl}>SMTP HOST</label>
                <input id="smtp_host" placeholder="smtp.gmail.com" value={form.smtp_host} onChange={(e) => upd('smtp_host', e.target.value)} required />
              </div>
              <div style={col}>
                <label htmlFor="smtp_port" style={lbl}>PORT</label>
                <input id="smtp_port" type="number" value={form.smtp_port} onChange={(e) => upd('smtp_port', e.target.value)} required />
              </div>
              <div style={col}>
                <label htmlFor="smtp_secure" style={lbl}>ENCRYPTION</label>
                <select id="smtp_secure" value={form.smtp_secure} onChange={(e) => upd('smtp_secure', e.target.value)}>
                  <option value="0">STARTTLS</option>
                  <option value="1">SSL / TLS</option>
                </select>
              </div>
            </div>

            <div style={{ ...col, marginBottom: 14 }}>
              <label htmlFor="smtp_user" style={lbl}>{guide.userLabel.toUpperCase()}</label>
              <input id="smtp_user" type="email" placeholder={guide.userPH} value={form.smtp_user} onChange={(e) => upd('smtp_user', e.target.value)} required autoComplete="username" />
            </div>

            <div style={{ ...col, marginBottom: 14 }}>
              <label htmlFor="smtp_pass" style={lbl}>{guide.passLabel.toUpperCase()}</label>
              <input id="smtp_pass" type="password" autoComplete="new-password" placeholder={smtp?.configured ? 'Leave blank to keep existing password' : guide.passPH}
                value={form.smtp_pass} onChange={(e) => upd('smtp_pass', e.target.value)} />
            </div>

            <div className="smtp-pair" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 24 }}>
              <div style={col}>
                <label htmlFor="smtp_from_name" style={lbl}>FROM NAME</label>
                <input id="smtp_from_name" placeholder="e.g. Alex at Human Studios" value={form.smtp_from_name} onChange={(e) => upd('smtp_from_name', e.target.value)} />
              </div>
              <div style={col}>
                <label htmlFor="smtp_from_email" style={lbl}>FROM EMAIL</label>
                <input id="smtp_from_email" type="email" placeholder={email} value={form.smtp_from_email} onChange={(e) => upd('smtp_from_email', e.target.value)} />
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button type="submit" className="btn btn-teal" disabled={saving}>{saving ? 'Saving…' : 'Save Settings'}</button>
              <button type="button" className="btn btn-ghost" onClick={testConn} disabled={testing || !form.smtp_host}>{testing ? 'Testing…' : 'Test Connection'}</button>
            </div>
          </form>

          {/* Domain authentication */}
          <div className="glass" style={{ padding: '16px 18px', marginTop: 32, fontSize: 13, lineHeight: 1.55 }}>
            <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.1em', color: 'var(--muted)', marginBottom: 10 }}>{domain.toUpperCase()} · SPF · DKIM · DMARC</div>
            <DnsChecks dns={dns} loading={checkingDns} onRecheck={recheckDns} />
          </div>
          <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 16, lineHeight: 1.6 }}>
            Sending hours, the daily limit and warm-up are in <Link to="/settings/sending" className="link">⚙ Settings → Sending</Link>; your signature in <Link to="/settings/sender" className="link">Sender &amp; signature</Link> and the opt-out line in <Link to="/settings/compliance" className="link">Compliance</Link>.
          </p>
        </>
      )}
    </div>
  );
}
