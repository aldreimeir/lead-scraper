// Outreach → Settings → “Sign in with Google”: step-by-step walkthrough to connect hello@humanstudios.co (Google Workspace)
// through the Gmail API, check the domain's DNS, and send a test.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { del, get, post, put, SLOW } from '../api.js';
import { useApi } from '../hooks.js';
import {
  Badge, Button, Callout, ConfirmButton, CopyField, Field, Input, Led, Loading, Status, cx, useAction, useToast,
} from './ui.jsx';
import { IconCheck, IconExternal, IconChevron } from './Icons.jsx';
import { fmtDate, timeAgo } from '../format.js';

const CONSOLE = 'https://console.cloud.google.com';
const ext = (href, text) => <a href={href} target="_blank" rel="noreferrer noopener" className="link inline-flex items-center gap-1 font-semibold">{text}<IconExternal size={12} /></a>;

/** One fold-out step of the walkthrough: an outlined number that fills in once the step is done. */
function Step({ n, title, done, open, onToggle, children, optional }) {
  return (
    <li className={cx('glass guide-step', open && 'open', done && 'done')}>
      <button type="button" onClick={onToggle} className="guide-head" aria-expanded={open}>
        <span className="step-num">{done ? <IconCheck size={15} /> : n}</span>
        <span className="min-w-0 flex-1">
          <span className="guide-title">{title}</span>
          {optional && <span className="cap ml-2 align-middle">optional</span>}
        </span>
        {done && <span className="tag tag-green hidden sm:inline-flex">Done</span>}
        <IconChevron size={16} className={cx('guide-chev', open && 'rotate-90')} />
      </button>
      {open && <div className="guide-body">{children}</div>}
    </li>
  );
}

function Instructions({ items }) {
  return (
    <ol className="guide-list">
      {items.map((it, i) => <li key={i}>{it}</li>)}
    </ol>
  );
}

const DNS_TONE = { pass: 'done', warn: 'warn', fail: 'err', unknown: 'idle' };
const DNS_TAG = { pass: ['good', 'OK'], warn: ['warn', 'Check'], fail: ['bad', 'Fix'], unknown: ['neutral', 'Unknown'] };
const BLOCKLIST = {
  clear: { tone: 'done', tag: ['good', 'Not listed'] },
  listed: { tone: 'err', tag: ['bad', 'Listed'] },
  unknown: { tone: 'idle', tag: ['neutral', 'Couldn’t check'] },
};

/** DKIM set up with a prefix other than "google" in Google Admin: say which, so the check looks there. */
function DkimSelector({ current, onSaved }) {
  const [value, setValue] = useState(current || 'google');
  const [busy, run] = useAction();
  useEffect(() => { setValue(current || 'google'); }, [current]);
  const save = (e) => {
    e.preventDefault();
    run('save', async () => { await put('/settings', { sender: { dkim_selector: value } }); await onSaved(); });
  };
  return (
    <form onSubmit={save} className="mt-2.5 ml-[22px] flex flex-wrap items-center gap-2">
      <span className="fhint !mt-0">Chose another prefix in Google Admin? Enter it:</span>
      <Input value={value} onChange={(e) => setValue(e.target.value)} className="w-36" aria-label="DKIM selector" />
      <Button size="sm" type="submit" loading={busy === 'save'} disabled={!value.trim() || value.trim() === current}>Check this one</Button>
    </form>
  );
}

export function DnsChecks({ dns, loading, onRecheck }) {
  return (
    <div className="space-y-4">
      <p>
        Gmail decides between Primary, Promotions and spam partly by checking that mail claiming to be from <b>{dns?.domain || 'your domain'}</b> is really
        authorised. These four DNS records are the foundation; fix any red ones before sending a single campaign email.
      </p>
      {dns?.hold && (
        <Callout tone="warn" title="Sending is on hold">{dns.hold.reason}</Callout>
      )}
      {!dns ? <Loading label="Checking DNS…" /> : (
        <div className="well">
          {dns.checks.map((c) => (
            <div key={c.key} className="jrow !block !px-4 !py-3.5">
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2.5 text-[13.5px] font-semibold text-cream-100"><Led tone={DNS_TONE[c.status]} /> {c.label}</span>
                <Badge tone={DNS_TAG[c.status]?.[0]}>{DNS_TAG[c.status]?.[1]}</Badge>
              </div>
              <p className="mt-1.5 pl-[22px] text-[13px] text-cream-300">{c.message}</p>
              {c.found && c.found !== '—' && <p className="mono mt-1.5 break-all pl-[22px] text-[11.5px] text-cream-500">{c.found}</p>}
              {c.fix && <div className="readout mt-2.5 ml-[22px] !py-2.5 text-[12.5px] text-cream-100"><span className="cap-lit mr-1.5">How to fix</span>{c.fix}</div>}
              {c.key === 'dkim' && c.status === 'fail' && <DkimSelector current={dns.dkimSelector} onSaved={onRecheck} />}
            </div>
          ))}
          {dns.blocklist && (
            <div className="jrow !block !px-4 !py-3.5">
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2.5 text-[13.5px] font-semibold text-cream-100"><Led tone={BLOCKLIST[dns.blocklist.status]?.tone} /> Spamhaus blocklist</span>
                <Badge tone={BLOCKLIST[dns.blocklist.status]?.tag[0]}>{BLOCKLIST[dns.blocklist.status]?.tag[1]}</Badge>
              </div>
              <p className="mt-1.5 pl-[22px] text-[13px] text-cream-300">
                {dns.blocklist.status === 'clear' && `${dns.domain} isn’t on the Spamhaus domain blocklist. Checked once a day; sending pauses by itself if it ever is.`}
                {dns.blocklist.status === 'listed' && `${dns.domain} is on the Spamhaus domain blocklist (${dns.blocklist.detail}), so sending is paused. Most mail servers refuse or junk email from a listed domain.`}
                {dns.blocklist.status === 'unknown' && `Couldn’t check the Spamhaus domain blocklist: ${dns.blocklist.detail}. Sending isn’t held for this.`}
              </p>
              {dns.blocklist.status === 'listed' && (
                <div className="readout mt-2.5 ml-[22px] !py-2.5 text-[12.5px] text-cream-100">
                  <span className="cap-lit mr-1.5">How to fix</span>Look the domain up at check.spamhaus.org, fix what caused the listing, and request removal there. Removal is free: never pay anyone for it. Then click Check again and resume sending.
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" loading={loading} onClick={onRecheck}>Check again</Button>
        {dns?.checkedAt && <span className="fhint !mt-0">Checked {timeAgo(dns.checkedAt)}. DNS changes can take up to a few hours to appear.</span>}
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

  useEffect(() => { get('/gmail/dns', SLOW).then(setDns).catch(() => setDns(null)); }, []);

  useEffect(() => {
    if (!status || openStep !== null) return;
    if (!status.clientConfigured) setOpenStep(dns && !dns.ok ? 1 : 2);
    else if (!status.connected) setOpenStep(6);
    else setOpenStep(-1);
  }, [status, dns, openStep]);

  if (!status) return <Loading />;
  const toggle = (k) => setOpenStep(openStep === k ? -1 : k);

  const recheckDns = () => run('dns', async () => setDns(await get('/gmail/dns?fresh=1', SLOW)));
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
    const r = await post('/gmail/test', { to: testTo || status.email }, SLOW);
    return r;
  }, { success: (r) => `Test sent to ${r.to}. Check it arrived in Primary, then use “Show original” to confirm SPF, DKIM and DMARC pass.` });
  const disconnect = () => run('disconnect', async () => { await post('/gmail/disconnect'); await reload({ quiet: true }); }, { success: 'Gmail disconnected and access revoked.' });

  const tone = status.connected ? 'done' : status.status === 'error' ? 'err' : 'idle';
  const doneCount = [dns?.ok, status.clientConfigured, status.clientConfigured, status.clientConfigured, status.clientConfigured, status.connected].filter(Boolean).length;

  return (
    <div className="space-y-6">
      {returnError && (
        <Callout tone="bad" title="Gmail wasn’t connected" action={<Button size="sm" onClick={() => setReturnError('')}>Dismiss</Button>}>{returnError}</Callout>
      )}

      <section className="glass">
        <div className="panel-body !pb-5 !pt-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="cap">Sending account</div>
              <div className="mt-2.5 flex min-w-0 items-center gap-3">
                <Led tone={tone} />
                <span className={cx('truncate text-[22px] font-bold tracking-tight', status.connected ? 'lit' : 'text-cream-100')}>{status.connected ? status.email : status.expectedEmail}</span>
              </div>
              <p className="sub mt-1.5">
                {status.connected
                  ? `Connected ${fmtDate(status.connectedAt)} · inbox last checked ${status.lastSyncAt ? timeAgo(status.lastSyncAt) : 'not yet'}`
                  : status.status === 'error' ? 'Google stopped accepting the saved access. Reconnect below.' : 'Not connected yet. Follow the steps below; it takes about 10 minutes.'}
              </p>
              {status.lastError && <p className="mt-2 text-[12.5px] text-danger">{status.lastError}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Status tone={tone}>{status.connected ? 'Connected' : status.status === 'error' ? 'Needs reconnecting' : 'Not connected'}</Status>
              {status.connected && (
                <>
                  <Button loading={busy === 'connect'} onClick={connect}>Reconnect</Button>
                  <ConfirmButton confirmText="Disconnect Gmail?" onConfirm={disconnect}>Disconnect</ConfirmButton>
                </>
              )}
            </div>
          </div>
        </div>
        {status.connected && (
          <div className="panel-foot !justify-start !items-end">
            <Field label="Send a test email" hint="Best to a personal Gmail address, to see which tab it lands in." className="min-w-[240px] flex-1">
              <Input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder={status.email} />
            </Field>
            <Button variant="primary" className="mb-[22px]" loading={busy === 'test'} onClick={sendTest}>Send test</Button>
          </div>
        )}
      </section>

      {!status.httpsOk && (
        <Callout tone="warn" title="This app isn’t on an https address yet">
          Google only accepts https redirect addresses (except localhost). Deploy the app (e.g. on Railway) and set <code className="kbd">PUBLIC_BASE_URL</code> to its https URL before connecting.
        </Callout>
      )}
      {status.httpsOk && !status.publicBaseUrlSet && (
        <Callout tone="gold" title="Tip: set PUBLIC_BASE_URL">
          The redirect address below comes from the URL you’re using right now. Set <code className="kbd">PUBLIC_BASE_URL</code> on the server to this exact URL so it never changes
          (it’s also used for one-click unsubscribe links).
        </Callout>
      )}

      <div>
        <div className="section-head !mb-2">
          <h2>Connect Gmail, step by step</h2>
          <span className="leads-count">{doneCount} / 6 done</span>
        </div>
        <p className="sub mb-4 max-w-3xl">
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
            <p className="fhint mt-3">No billing account is needed for the Gmail API.</p>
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
              <>Under <b>Authorised JavaScript origins</b>, add:<CopyField className="mt-2" value={status.origin} /></>,
              <>Under <b>Authorised redirect URIs</b>, add exactly:<CopyField className="mt-2" value={status.redirectUri} /></>,
              <>Click <b>Create</b>. Copy the <b>Client ID</b> and <b>Client secret</b> into the boxes below.</>,
            ]} />
            <div className="readout mt-5 !p-4">
              {status.clientFromEnv ? (
                <p className="flex flex-wrap items-center gap-2 text-[13px]"><Badge tone="good">Set</Badge> The client is set with <code className="kbd">GOOGLE_CLIENT_ID</code> and <code className="kbd">GOOGLE_CLIENT_SECRET</code> on the server.</p>
              ) : status.clientConfigured ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="flex items-center gap-2 text-[13px]"><Badge tone="good">Saved</Badge> OAuth client saved in the app (secret encrypted).</p>
                  <ConfirmButton size="sm" confirmText="Remove client?" onConfirm={() => run('rmclient', async () => { await del('/gmail/client'); await reload({ quiet: true }); })}>Replace</ConfirmButton>
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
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
              {!status.clientConfigured && <span className="fhint !mt-0">Finish step 5 first.</span>}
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
              <>Then connect it on the <Link to="/reputation" className="link">Reputation</Link> page, which charts Google’s spam rate and slows or pauses sending before it gets near 0.1%.</>,
              <>Keep the spam-complaint rate under 0.1%. It must never reach 0.3%. Short, relevant, personal emails to the right person keep it near zero.</>,
              <>Start slowly. The warm-up in Settings → Sending begins at 10 emails a day and grows by a few each sending day.</>,
            ]} />
          </Step>
        </ol>
      </div>
    </div>
  );
}
