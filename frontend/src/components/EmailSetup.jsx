// Settings → Email: step-by-step walkthrough to connect hello@humanstudios.co (Google Workspace)
// through the Gmail API, check the domain's DNS, and send a test.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { del, get, post } from '../api.js';
import { useApi } from '../hooks.js';
import {
  Badge, Button, Callout, ConfirmButton, CopyField, Dot, Field, Input, Loading, cx, useAction, useToast,
} from './ui.jsx';
import { IconCheck, IconExternal, IconChevron } from './Icons.jsx';
import { fmtDate, timeAgo } from '../format.js';

const CONSOLE = 'https://console.cloud.google.com';
const ext = (href, text) => <a href={href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1">{text}<IconExternal size={13} /></a>;

function Step({ n, title, done, open, onToggle, children, optional }) {
  return (
    <li className={cx('card overflow-hidden', open && 'ring-1 ring-ink/10')}>
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-4 px-5 py-4 text-left">
        <span className={cx('flex h-8 w-8 shrink-0 items-center justify-center rounded-full border font-serif text-[14px]', done ? 'border-good bg-good text-white' : 'border-line-strong text-ink')}>
          {done ? <IconCheck size={16} /> : n}
        </span>
        <span className="flex-1">
          <span className="text-[15px] font-medium">{title}</span>
          {optional && <span className="ml-2 text-xs text-ink-muted">optional</span>}
        </span>
        {done && <Badge tone="good">Done</Badge>}
        <IconChevron className={cx('text-ink-faint transition', open && 'rotate-90')} />
      </button>
      {open && <div className="border-t border-line px-5 pb-5 pt-4 text-[13.5px] leading-relaxed text-ink-soft">{children}</div>}
    </li>
  );
}

function Instructions({ items }) {
  return (
    <ol className="list-decimal space-y-2 pl-5 marker:text-ink-faint">
      {items.map((it, i) => <li key={i} className="pl-1">{it}</li>)}
    </ol>
  );
}

function DnsChecks({ dns, loading, onRecheck }) {
  const tone = { pass: 'good', warn: 'warn', fail: 'bad', unknown: 'neutral' };
  return (
    <div className="space-y-3">
      <p>
        Gmail decides between Primary, Promotions and spam partly by checking that mail claiming to be from <b>{dns?.domain || 'your domain'}</b> is really
        authorised. These four DNS records are the foundation; fix any red ones before sending a single campaign email.
      </p>
      {!dns ? <Loading label="Checking DNS…" /> : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-white">
          {dns.checks.map((c) => (
            <li key={c.key} className="px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2 font-medium text-ink"><Dot tone={tone[c.status]} /> {c.label}</span>
                <Badge tone={tone[c.status]}>{{ pass: 'OK', warn: 'Check', fail: 'Fix', unknown: 'Unknown' }[c.status]}</Badge>
              </div>
              <p className="mt-1 text-[13px]">{c.message}</p>
              {c.found && c.found !== '—' && <p className="mt-1 break-all font-mono text-[11.5px] text-ink-muted">{c.found}</p>}
              {c.fix && <div className="mt-2 rounded-md bg-paper px-3 py-2 text-[12.5px] text-ink"><span className="font-medium">How to fix: </span>{c.fix}</div>}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" loading={loading} onClick={onRecheck}>Check again</Button>
        {dns?.checkedAt && <span className="text-xs text-ink-muted">Checked {timeAgo(dns.checkedAt)}. DNS changes can take up to a few hours to appear.</span>}
      </div>
    </div>
  );
}

export default function EmailSetup() {
  const [params, setParams] = useSearchParams();
  const { data: status, reload } = useApi('/gmail/status');
  const [dns, setDns] = useState(null);
  const [openStep, setOpenStep] = useState(null);
  const [client, setClient] = useState({ client_id: '', client_secret: '' });
  const [testTo, setTestTo] = useState('');
  const [returnError, setReturnError] = useState('');
  const [busy, run] = useAction();
  const toast = useToast();

  // Back from Google's consent screen.
  useEffect(() => {
    const result = params.get('gmail');
    if (!result) return;
    if (result === 'connected') toast(`Connected ${params.get('email') || 'Gmail'}. You’re ready to send.`);
    else setReturnError(params.get('message') || 'Google sign-in didn’t complete.');
    setParams({}, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { get('/gmail/dns').then(setDns).catch(() => setDns(null)); }, []);

  useEffect(() => {
    if (!status || openStep !== null) return;
    if (!status.clientConfigured) setOpenStep(dns && !dns.ok ? 1 : 2);
    else if (!status.connected) setOpenStep(6);
    else setOpenStep(-1);
  }, [status, dns, openStep]);

  if (!status) return <Loading />;
  const toggle = (k) => setOpenStep(openStep === k ? -1 : k);

  const recheckDns = () => run('dns', async () => setDns(await get('/gmail/dns?fresh=1')));
  const saveClient = () => run('client', async () => {
    await post('/gmail/client', client);
    setClient({ client_id: '', client_secret: '' });
    await reload({ quiet: true });
    setOpenStep(6);
  }, { success: 'OAuth client saved (the secret is stored encrypted).' });
  const connect = () => run('connect', async () => {
    const r = await post('/gmail/connect');
    window.location.assign(r.url);
  });
  const sendTest = () => run('test', async () => {
    const r = await post('/gmail/test', { to: testTo || status.email });
    return r;
  }, { success: (r) => `Test sent to ${r.to}. Check it arrived in Primary, then use “Show original” to confirm SPF, DKIM and DMARC pass.` });
  const disconnect = () => run('disconnect', async () => { await post('/gmail/disconnect'); await reload({ quiet: true }); }, { success: 'Gmail disconnected and access revoked.' });

  return (
    <div className="space-y-6">
      {returnError && (
        <Callout tone="bad" title="Gmail wasn’t connected" action={<Button size="sm" onClick={() => setReturnError('')}>Dismiss</Button>}>{returnError}</Callout>
      )}

      <section className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="eyebrow">Sending account</div>
            <div className="mt-2 flex items-center gap-2.5">
              <Dot tone={status.connected ? 'good' : status.status === 'error' ? 'bad' : 'neutral'} />
              <span className="font-serif text-2xl">{status.connected ? status.email : status.expectedEmail}</span>
            </div>
            <p className="mt-1 text-[13px] text-ink-muted">
              {status.connected
                ? `Connected ${fmtDate(status.connectedAt)} · inbox last checked ${status.lastSyncAt ? timeAgo(status.lastSyncAt) : 'not yet'}`
                : status.status === 'error' ? 'Google stopped accepting the saved access. Reconnect below.' : 'Not connected yet. Follow the steps below; it takes about 10 minutes.'}
            </p>
            {status.lastError && <p className="mt-2 text-[13px] text-bad">{status.lastError}</p>}
          </div>
          {status.connected && (
            <div className="flex flex-wrap items-center gap-2">
              <Button loading={busy === 'connect'} onClick={connect}>Reconnect</Button>
              <ConfirmButton confirmText="Disconnect Gmail?" onConfirm={disconnect}>Disconnect</ConfirmButton>
            </div>
          )}
        </div>
        {status.connected && (
          <div className="mt-5 flex flex-wrap items-end gap-3 border-t border-line pt-5">
            <Field label="Send a test email" hint="Best to a personal Gmail address, to see which tab it lands in." className="min-w-[260px] flex-1">
              <Input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder={status.email} />
            </Field>
            <Button variant="primary" loading={busy === 'test'} onClick={sendTest}>Send test</Button>
          </div>
        )}
      </section>

      {!status.httpsOk && (
        <Callout tone="warn" title="This app isn’t on an https address yet">
          Google only accepts https redirect addresses (except localhost). Deploy the app (e.g. on Railway) and set <code>PUBLIC_BASE_URL</code> to its https URL before connecting.
        </Callout>
      )}
      {status.httpsOk && !status.publicBaseUrlSet && (
        <Callout tone="gold" title="Tip: set PUBLIC_BASE_URL">
          The redirect address below comes from the URL you’re using right now. Set <code>PUBLIC_BASE_URL</code> on the server to this exact URL so it never changes
          (it’s also used for one-click unsubscribe links).
        </Callout>
      )}

      <div>
        <h2 className="mb-1 text-2xl">Connect Gmail, step by step</h2>
        <p className="mb-4 text-[13.5px] text-ink-muted">
          Emails go out through the Gmail API as {status.expectedEmail}, so they’re signed by Google with your domain, appear in your Sent folder and replies arrive in your inbox.
          You only do this once.
        </p>
        <ol className="space-y-3">
          <Step n={1} title={`Check ${status.expectedDomain}’s email authentication (SPF, DKIM, DMARC)`} done={dns?.ok} open={openStep === 1} onToggle={() => toggle(1)}>
            <DnsChecks dns={dns} loading={busy === 'dns'} onRecheck={recheckDns} />
          </Step>

          <Step n={2} title="Create a Google Cloud project" done={status.clientConfigured} open={openStep === 2} onToggle={() => toggle(2)}>
            <Instructions items={[
              <>Open {ext(`${CONSOLE}/projectcreate`, 'Google Cloud → New project')} and sign in as <b>{status.expectedEmail}</b>.</>,
              <>Name it <b>Human Studios Outreach</b>. Under <b>Organisation / Location</b>, choose <b>{status.expectedDomain}</b> (this is what lets you pick “Internal” in step 4).</>,
              <>Click <b>Create</b>, and make sure the new project is selected in the top bar.</>,
            ]} />
            <p className="mt-3 text-xs text-ink-muted">No billing account is needed for the Gmail API.</p>
          </Step>

          <Step n={3} title="Turn on the Gmail API" done={status.clientConfigured} open={openStep === 3} onToggle={() => toggle(3)}>
            <Instructions items={[
              <>Open {ext(`${CONSOLE}/apis/library/gmail.googleapis.com`, 'APIs & Services → Gmail API')}.</>,
              <>Click <b>Enable</b>.</>,
            ]} />
          </Step>

          <Step n={4} title="Set up the consent screen as “Internal”" done={status.clientConfigured} open={openStep === 4} onToggle={() => toggle(4)}>
            <Instructions items={[
              <>Open {ext(`${CONSOLE}/auth/overview`, 'Google Auth Platform')} and click <b>Get started</b> (older consoles call this “OAuth consent screen”).</>,
              <><b>App information:</b> app name <b>Human Studios Outreach</b>, user support email <b>{status.expectedEmail}</b>.</>,
              <><b>Audience:</b> choose <b>Internal</b>. Only {status.expectedDomain} accounts can use the app, and Google doesn’t need to review it.</>,
              <><b>Contact information:</b> {status.expectedEmail}. Agree to the policy and click <b>Create</b>.</>,
            ]} />
            <Callout tone="info" className="mt-4" title="“Internal” is greyed out?">
              The project isn’t inside the {status.expectedDomain} organisation. Create it again while signed in as {status.expectedEmail}, choosing {status.expectedDomain} as the location.
              Don’t use “External”: it would need Google’s security review for Gmail access.
            </Callout>
          </Step>

          <Step n={5} title="Create the OAuth client and paste it here" done={status.clientConfigured} open={openStep === 5} onToggle={() => toggle(5)}>
            <Instructions items={[
              <>Open {ext(`${CONSOLE}/auth/clients`, 'Google Auth Platform → Clients')} and click <b>Create client</b>.</>,
              <>Application type: <b>Web application</b>. Name: <b>Outreach app</b>.</>,
              <>Under <b>Authorised JavaScript origins</b>, add:<CopyField className="mt-1.5" value={status.origin} /></>,
              <>Under <b>Authorised redirect URIs</b>, add exactly:<CopyField className="mt-1.5" value={status.redirectUri} /></>,
              <>Click <b>Create</b>. Copy the <b>Client ID</b> and <b>Client secret</b> into the boxes below.</>,
            ]} />
            <div className="mt-5 rounded-lg border border-line bg-paper/60 p-4">
              {status.clientFromEnv ? (
                <p className="text-[13px]"><Badge tone="good">Set</Badge> The client is set with <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> on the server.</p>
              ) : status.clientConfigured ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[13px]"><Badge tone="good">Saved</Badge> OAuth client saved in the app (secret encrypted).</p>
                  <ConfirmButton size="sm" confirmText="Remove client?" onConfirm={() => run('rmclient', async () => { await del('/gmail/client'); await reload({ quiet: true }); })}>Replace</ConfirmButton>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Client ID"><Input value={client.client_id} onChange={(e) => setClient({ ...client, client_id: e.target.value })} placeholder="…apps.googleusercontent.com" /></Field>
                  <Field label="Client secret"><Input type="password" value={client.client_secret} onChange={(e) => setClient({ ...client, client_secret: e.target.value })} placeholder="GOCSPX-…" autoComplete="off" /></Field>
                  <div className="sm:col-span-2"><Button variant="primary" loading={busy === 'client'} disabled={!client.client_id || !client.client_secret} onClick={saveClient}>Save client</Button></div>
                </div>
              )}
            </div>
          </Step>

          <Step n={6} title={`Connect ${status.expectedEmail}`} done={status.connected} open={openStep === 6} onToggle={() => toggle(6)}>
            <Instructions items={[
              <>Click the button below. Google opens; choose <b>{status.expectedEmail}</b> (other accounts are refused).</>,
              <>Tick both permissions: <b>send email on your behalf</b>, and <b>read your email</b>. Reading is only used to spot replies, bounces and unsubscribe requests on campaign threads; other mail is ignored and never stored.</>,
              <>You’ll come straight back here, connected.</>,
            ]} />
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button variant="primary" loading={busy === 'connect'} disabled={!status.clientConfigured || !status.httpsOk} onClick={connect}>
                {status.connected ? 'Reconnect Gmail' : `Connect ${status.expectedEmail}`}
              </Button>
              {!status.clientConfigured && <span className="text-xs text-ink-muted">Finish step 5 first.</span>}
            </div>
            <Callout tone="info" className="mt-4" title="“Access blocked: this app is blocked by your admin”?">
              In {ext('https://admin.google.com/ac/owl/list?tab=configuredApps', 'Google Admin → Security → API controls')}, find “Human Studios Outreach” and set it to <b>Trusted</b>, then connect again.
            </Callout>
          </Step>

          <Step n={7} title="Send a test and check it in Gmail" done={false} open={openStep === 7} onToggle={() => toggle(7)}>
            <Instructions items={[
              <>Use <b>Send test</b> at the top of this page, ideally to a personal Gmail address.</>,
              <>Open the email in Gmail → <b>⋮</b> → <b>Show original</b>. SPF, DKIM and DMARC should all say <b>PASS</b>.</>,
              <>Check it landed in <b>Primary</b>. If it went to Promotions, drag it to Primary. That teaches your own inbox, not your recipients’, so keep emails plain and personal.</>,
              <>For a second opinion, send a test to the address {ext('https://www.mail-tester.com', 'mail-tester.com')} gives you and aim for 9/10 or better.</>,
            ]} />
          </Step>

          <Step n={8} title="Watch your domain reputation" optional open={openStep === 8} onToggle={() => toggle(8)}>
            <Instructions items={[
              <>Add {status.expectedDomain} to {ext('https://postmaster.google.com', 'Google Postmaster Tools')} (it asks you to add one TXT record).</>,
              <>Keep the spam-complaint rate under 0.1%. It must never reach 0.3%. Short, relevant, personal emails to the right person keep it near zero.</>,
              <>Start slowly. The warm-up in Settings → Sending begins at 10 emails a day and grows by a few each sending day.</>,
            ]} />
          </Step>
        </ol>
      </div>
    </div>
  );
}
