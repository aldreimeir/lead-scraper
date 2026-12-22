// Reputation: Google's spam rate for humanstudios.co (from Postmaster Tools), the brakes that keep it
// under 0.1% (careful mode and the automatic pauses), the replies that called an email spam, Google's
// sender checklist, and the Postmaster Tools connection.
import { useEffect, useState } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { post, SLOW } from '../api.js';
import { useApi } from '../hooks.js';
import { PageHeader } from '../components/Layout.jsx';
import SpamRateChart, { dayLabel, fmtRate, rateLevel } from '../components/SpamRateChart.jsx';
import {
  Button, Callout, Card, ConfirmButton, Empty, ErrorNote, Loading, Segmented, Status, useAction,
} from '../components/ui.jsx';
import { IconCheck, IconExternal, IconRefresh, IconShield } from '../components/Icons.jsx';
import { n, timeAgo } from '../format.js';

const TONE = { ok: 'done', watch: 'warn', near: 'err', over: 'err', critical: 'err', none: 'idle' };
const HEADLINE = {
  ok: 'Healthy',
  watch: 'Rising: careful mode',
  near: 'Close to 0.1%',
  over: 'Over Google’s 0.1% limit',
  critical: 'Over 0.3%',
  none: 'No number yet',
};
const ALERT_TONE = { watch: 'warn', near: 'bad', over: 'bad', critical: 'bad' };

const REQUIREMENT = {
  SPF: 'SPF set up',
  DKIM: 'DKIM set up',
  SPF_AND_DKIM: 'SPF and DKIM both set up',
  DMARC_POLICY: 'DMARC policy published',
  DMARC_ALIGNMENT: 'DMARC lines up with the From address',
  MESSAGE_FORMATTING: 'Emails formatted to the standard (RFC 5322)',
  DNS_RECORDS: 'Forward and reverse DNS',
  ENCRYPTION: 'Sent encrypted (TLS)',
  USER_REPORTED_SPAM_RATE: 'Spam rate under Google’s limit',
  ONE_CLICK_UNSUBSCRIBE: 'One-click unsubscribe',
  HONOR_UNSUBSCRIBE: 'Unsubscribes honoured',
};
const VERDICT = { COMPLIANT: { tone: 'done', label: 'Passing' }, NEEDS_WORK: { tone: 'warn', label: 'Needs work' } };
const verdict = (s) => VERDICT[s] || { tone: 'idle', label: 'No verdict yet' };
const DELIVERABILITY = {
  MESSAGE_VOLUME_LOW: 'Not enough email yet for Google to judge',
  SMTP_ERRORS_HIGH: 'Many emails had delivery errors',
  SENDER_NOT_COMPLIANT: 'Some sender requirements aren’t met',
  SPAM_RATE_HIGH: 'Spam rate above 0.1%',
  USER_FEEDBACK_NEGATIVE: 'People signal they don’t want these emails',
  USER_FEEDBACK_LOW: 'People rarely act on these emails',
  USER_FEEDBACK_POSITIVE: 'People signal they want these emails',
};

const ext = (href, text) => (
  <a href={href} target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1">{text}<IconExternal size={12} /></a>
);

/** The page's one big number: Google's latest spam rate, with its level in words. */
function Headline({ data }) {
  const latest = data.latest;
  const level = latest ? rateLevel(latest.spam, data.thresholds) : 'none';
  const checked = data.postmaster.sync?.at;
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
      <div className="min-w-0">
        <div className="cap mb-2">Reported as spam by Gmail users</div>
        <div className="viz-hero">{latest ? fmtRate(latest.spam) : '–'}</div>
        <div className="mt-2 text-[12.5px] text-cream-500">
          {latest
            ? <>Google’s latest day: {dayLabel(latest.date)}{latest.current ? '' : ' (nothing newer from Google)'}</>
            : data.postmaster.connected ? 'Google hasn’t reported a day for this domain yet' : 'Connect Postmaster Tools to see Google’s number'}
          {checked && <> · checked {timeAgo(checked)}</>}
        </div>
      </div>
      <div className="flex flex-col items-start gap-2 sm:items-end">
        <Status tone={TONE[level]}>{HEADLINE[level]}</Status>
        <p className="sub sm:text-right">Keep it under 0.1%. Never reach 0.3%.</p>
      </div>
    </div>
  );
}

function BrakesCard({ data, onChange }) {
  const [busy, run] = useAction();
  const { careful, sending, signals, thresholds: t, latest, sender } = data;
  const state = sending.paused
    ? { tone: 'err', text: sending.pausedReason ? 'Sending paused automatically' : 'Sending paused' }
    : careful.on ? { tone: 'warn', text: 'Careful mode' } : { tone: 'done', text: 'Normal sending' };
  const rows = [
    {
      name: 'Google’s spam rate',
      note: latest ? `Latest day, ${dayLabel(latest.date)}` : 'No number yet',
      now: latest ? fmtRate(latest.spam) : '–',
      careful: fmtRate(t.careful),
      pause: fmtRate(t.pause),
    },
    {
      name: 'Replies calling the email spam',
      note: 'Last 7 days',
      now: n(signals.complaints),
      careful: '1',
      pause: String(signals.complaintPause),
    },
    {
      name: 'Opt-outs and “not interested”',
      note: signals.sent ? `${n(signals.optOuts)} of ${n(signals.sent)} emails, last 7 days` : 'Last 7 days',
      now: signals.optOutRate == null ? '–' : fmtRate(signals.optOutRate),
      careful: fmtRate(signals.carefulRate),
      pause: fmtRate(signals.pauseRate),
    },
  ];
  const held = sender?.careful || {};
  const effects = careful.on ? [
    sender && sender.usualDailyCap > sender.dailyCap
      ? `Half the usual number of emails a day: ${sender.dailyCap} instead of ${sender.usualDailyCap}`
      : 'Half the usual number of emails a day',
    `Follow-ups wait${held.heldFollowUps ? ` (${n(held.heldFollowUps)} due)` : ''}`,
    `First emails go only to leads with a personal line in the email, and only without files${held.heldFirstEmails ? ` (${n(held.heldFirstEmails)} waiting)` : ''}`,
  ] : [];
  const resume = () => run('resume', async () => { await post('/sending/resume'); await onChange(); }, { success: 'Sending resumed.' });
  return (
    <Card eyebrow="Brakes" title="Keeping it under 0.1%" icon={<IconShield size={18} />}>
      <Status tone={state.tone}>{state.text}</Status>
      {sending.paused && sending.pausedReason && <p className="mt-2 text-[12.5px] leading-relaxed text-caution">{sending.pausedReason}</p>}
      {sending.paused && (
        <div className="mt-3">
          <ConfirmButton variant="secondary" size="sm" confirmText="Resume sending?" loading={busy === 'resume'} onConfirm={resume}>Resume sending</ConfirmButton>
        </div>
      )}
      {careful.on && (
        <div className="mt-4 space-y-3 text-[12.5px] leading-relaxed">
          <div>
            <div className="cap mb-1.5">Why</div>
            <ul className="list-disc space-y-1 pl-4 text-cream-300">{careful.reasons.map((r) => <li key={r.key}>{r.text}</li>)}</ul>
          </div>
          <div>
            <div className="cap mb-1.5">What changes until it lifts</div>
            <ul className="list-disc space-y-1 pl-4 text-cream-300">{effects.map((e) => <li key={e}>{e}</li>)}</ul>
          </div>
        </div>
      )}
      <div className="well table-scroll mt-5">
        <table className="viz-rules">
          <thead><tr><th>Sign</th><th className="!text-right">Now</th><th className="!text-right">Careful</th><th className="!text-right">Pause</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name}>
                <td><div className="td-main !font-semibold">{r.name}</div><div className="td-sub">{r.note}</div></td>
                <td className="num !text-right text-cream-100">{r.now}</td>
                <td className="num !text-right">{r.careful}</td>
                <td className="num !text-right">{r.pause}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="sub mt-3">
        Careful mode lifts by itself once the signs are more than a week old. A pause waits for you to resume.
        Opt-out rates count once 20 emails have gone out in the week.
      </p>
    </Card>
  );
}

function ComplaintsCard({ data, onChange }) {
  const [busy, run] = useAction();
  const notComplaint = (id) => run(id, async () => onChange(await post(`/reputation/complaints/${id}/not-complaint`)), { success: 'Marked as an ordinary reply.' });
  return (
    <Card
      eyebrow="Early warning"
      title="Replies calling the email spam"
      subtitle="Replies like “this is spam” or “how did you get my email?”, from the last 30 days. Those addresses are never emailed again."
      bodyClassName="!px-0 !pb-2"
    >
      {data.complaints.length ? data.complaints.map((m) => (
        <div key={m.id} className="jrow !grid !py-3.5" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
          <div className="min-w-0">
            <div className="truncate text-[13.5px] font-semibold text-cream-100">{m.company || m.from_email}</div>
            {m.snippet && <p className="mt-0.5 line-clamp-2 text-[12.5px] text-cream-300">“{m.snippet}”</p>}
            <div className="mt-1 truncate text-[11.5px] text-cream-500">{m.from_email} · {timeAgo(m.created_at)}</div>
          </div>
          <Button size="sm" loading={busy === m.id} onClick={() => notComplaint(m.id)}>Not a complaint</Button>
        </div>
      )) : (
        <Empty title="None in the last 30 days">If someone replies that your email is spam, it shows up here and slows sending down straight away.</Empty>
      )}
    </Card>
  );
}

function ChecklistCard({ data }) {
  const sync = data.postmaster.sync;
  const compliance = sync?.compliance;
  const auth = [...data.series].reverse().find((d) => d.spf != null || d.dkim != null || d.dmarc != null);
  const pctOf = (v) => (v == null ? '–' : `${Math.round(v * 1000) / 10}%`);
  return (
    <Card eyebrow="Google Postmaster Tools" title="Google’s sender checklist" subtitle="Google’s own verdict on the rules it sets for anyone emailing Gmail users.">
      {!data.postmaster.connected ? (
        <p className="sub">Shows up here once Postmaster Tools is connected.</p>
      ) : !compliance ? (
        <p className="sub">{sync?.complianceError || 'Google hasn’t given a verdict for this domain yet.'}</p>
      ) : (
        <>
          <ul className="divide-y divide-[var(--edge-dark)]">
            {compliance.rows.filter((r) => REQUIREMENT[r.requirement]).map((r) => {
              const v = verdict(r.status);
              return (
                <li key={r.requirement} className="flex items-center justify-between gap-3 py-2.5 text-[13px]">
                  <span className="text-cream-100">{REQUIREMENT[r.requirement]}</span>
                  <Status tone={v.tone}>{v.label}</Status>
                </li>
              );
            })}
          </ul>
          {compliance.deliverability && (
            <p className="sub mt-3">
              Overall: <b className="text-cream-100">{verdict(compliance.deliverability.status).label}</b>
              {compliance.deliverability.reason && DELIVERABILITY[compliance.deliverability.reason] ? ` · ${DELIVERABILITY[compliance.deliverability.reason]}` : ''}
            </p>
          )}
        </>
      )}
      {auth && (
        <p className="sub mt-3">
          Passed authentication on {dayLabel(auth.date)}: SPF {pctOf(auth.spf)}, DKIM {pctOf(auth.dkim)}, DMARC {pctOf(auth.dmarc)}.
        </p>
      )}
    </Card>
  );
}

const ERROR_TITLE = {
  api_disabled: 'Turn on the Gmail Postmaster Tools API',
  no_access: 'This Google account can’t see the domain',
  reconnect: 'Connect again',
  scope: 'Connect again',
  no_client: 'Google sign-in isn’t set up',
  rate_limited: 'Google asked the app to slow down',
  network: 'Couldn’t reach Google',
};

function ConnectionCard({ data, onChange }) {
  const [busy, run] = useAction();
  const pm = data.postmaster;
  const sync = pm.sync;
  const connect = () => run('connect', async () => {
    const { url } = await post('/reputation/postmaster/connect');
    window.location.assign(url);
  });
  const refresh = () => run('sync', async () => onChange(await post('/reputation/postmaster/sync', {}, SLOW)), {
    success: (out) => (out?.postmaster?.sync?.ok ? 'Fetched Google’s latest numbers.' : 'Google didn’t answer: see the note below.'),
  });
  const disconnect = () => run('disconnect', async () => onChange(await post('/reputation/postmaster/disconnect')), { success: 'Postmaster Tools disconnected.' });

  if (!pm.connected) {
    return (
      <Card eyebrow="Set up" title="Connect Google Postmaster Tools" subtitle={`Read-only: the app reads Google’s daily numbers for ${data.domain} every 6 hours. It can’t change anything there.`}>
        {!pm.clientConfigured && (
          <Callout tone="warn" className="mb-4" title="Set up Sign in with Google first">
            Postmaster Tools uses the same Google OAuth client as Gmail. In <Link to="/outreach/settings" className="link">Outreach → Settings</Link>, choose “Gmail — sign in with Google” and follow steps 2 to 5.
          </Callout>
        )}
        <ol className="steps">
          <li className="step done">
            <span className="step-num"><IconCheck size={15} /></span>
            <span>
              <span className="block text-[13.5px] font-semibold text-cream-100">Add {data.domain} to {ext('https://postmaster.google.com', 'Google Postmaster Tools')}</span>
              <span className="sub block">You’ve done this. Google needs a day or two before it shows numbers.</span>
            </span>
          </li>
          <li className="step">
            <span className="step-num">2</span>
            <span>
              <span className="block text-[13.5px] font-semibold text-cream-100">Turn on the Gmail Postmaster Tools API</span>
              <span className="sub block">Open {ext(pm.apiLibraryUrl, 'Google Cloud → Gmail Postmaster Tools API')} in the same project as your OAuth client and click Enable.</span>
            </span>
          </li>
          <li className="step">
            <span className="step-num">3</span>
            <span>
              <span className="block text-[13.5px] font-semibold text-cream-100">Connect</span>
              <span className="sub block">
                Sign in with the {data.domain} Google account that can see the domain in Postmaster Tools. If you added the domain
                with a personal Gmail account, first add {data.senderEmail} as a user of the domain in Postmaster Tools.
              </span>
              <span className="mt-3 block">
                <Button variant="primary" loading={busy === 'connect'} disabled={!pm.clientConfigured} onClick={connect}>Connect Postmaster Tools</Button>
              </span>
            </span>
          </li>
        </ol>
      </Card>
    );
  }

  return (
    <Card
      eyebrow="Google Postmaster Tools"
      title="Connection"
      actions={(
        <>
          <Button size="sm" loading={busy === 'sync'} onClick={refresh}><IconRefresh size={14} /> Refresh now</Button>
          <ConfirmButton size="sm" variant="secondary" confirmText="Disconnect?" loading={busy === 'disconnect'} onConfirm={disconnect}>Disconnect</ConfirmButton>
        </>
      )}
    >
      <Status tone={sync && !sync.ok ? 'warn' : 'done'}>{sync && !sync.ok ? 'Connected, but Google didn’t answer' : 'Connected'}</Status>
      <p className="sub mt-2">
        {pm.email ? <>Reading as <b className="text-cream-100">{pm.email}</b>. </> : null}
        {sync ? <>Last checked {timeAgo(sync.at)}. </> : 'Not checked yet. '}
        Checked every 6 hours; Google’s numbers arrive a day or two late.
      </p>
      {sync && !sync.ok && (
        <Callout
          tone="warn"
          className="mt-4"
          title={ERROR_TITLE[sync.errorKind] || 'Google Postmaster Tools returned an error'}
          action={['reconnect', 'scope', 'no_access'].includes(sync.errorKind)
            ? <Button size="sm" loading={busy === 'connect'} onClick={connect}>Connect again</Button>
            : sync.errorKind === 'api_disabled' ? <a href={pm.apiLibraryUrl} target="_blank" rel="noreferrer" className="btn btn-sm">Open Google Cloud</a> : null}
        >
          {sync.error}
        </Callout>
      )}
      {sync?.ok && !sync.days && (
        <p className="sub mt-3">
          Google has no numbers for {data.domain} yet. It shows a day only once enough of your email reached Gmail users that day,
          so a small sender often has blank days. The app’s own signs (on the left) keep working meanwhile.
        </p>
      )}
    </Card>
  );
}

export default function Reputation() {
  const { refreshNav } = useOutletContext() || {};
  const { data, error, reload, setData } = useApi('/reputation');
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState('chart');
  const [returned, setReturned] = useState(null);
  const [busy, run] = useAction();

  // Back from Google's sign-in.
  useEffect(() => {
    const outcome = params.get('postmaster');
    if (!outcome) return;
    setReturned(outcome === 'connected'
      ? { tone: 'good', title: 'Postmaster Tools connected', text: params.get('email') ? `Reading Google’s numbers as ${params.get('email')}.` : 'Reading Google’s numbers.' }
      : { tone: 'bad', title: 'Postmaster Tools wasn’t connected', text: params.get('message') || 'Something went wrong. Try again.' });
    const next = new URLSearchParams(params);
    ['postmaster', 'email', 'message'].forEach((k) => next.delete(k));
    setParams(next, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const update = async (fresh) => {
    if (fresh?.series) setData(fresh);
    else await reload({ quiet: true });
    refreshNav?.();
  };

  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const alert = data.alert && !data.alert.dismissed ? data.alert : null;
  const dismiss = () => run('dismiss', async () => {
    await post('/reputation/alert/dismiss', { key: alert.key });
    await update();
  });

  return (
    <>
      <PageHeader
        title="Reputation"
        subtitle={`How often Gmail users report email from ${data.domain} as spam, and the brakes that slow or pause sending before it gets near Google’s 0.1% limit.`}
        actions={data.postmaster.connected && (
          <Button loading={busy === 'sync'} onClick={() => run('sync', async () => update(await post('/reputation/postmaster/sync', {}, SLOW)))}>
            <IconRefresh size={15} /> Refresh from Google
          </Button>
        )}
      />

      {returned && (
        <Callout tone={returned.tone} className="mb-6" title={returned.title} action={<Button size="sm" onClick={() => setReturned(null)}>Dismiss</Button>}>
          {returned.text}
        </Callout>
      )}
      {alert && (
        <Callout tone={ALERT_TONE[alert.level] || 'warn'} className="mb-6" title={alert.title} action={<Button size="sm" loading={busy === 'dismiss'} onClick={dismiss}>Got it</Button>}>
          {alert.message}
        </Callout>
      )}

      {!data.postmaster.connected && <div className="mb-6"><ConnectionCard data={data} onChange={update} /></div>}

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="min-w-0 space-y-6 xl:col-span-2">
          <Card
            eyebrow="Google Postmaster Tools"
            title={`Spam rate, last ${data.series.length} days`}
            actions={<Segmented options={[['chart', 'Chart'], ['table', 'Table']]} value={view} onChange={setView} />}
          >
            <Headline data={data} />
            <div className="mt-5">
              <SpamRateChart series={data.series} thresholds={data.thresholds} view={view} />
            </div>
            <p className="sub mt-3">
              Blank days are days Google had too few of your emails to Gmail users to give a number. Emails sent are counted on Sydney dates.
            </p>
          </Card>
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <ComplaintsCard data={data} onChange={update} />
            <ChecklistCard data={data} />
          </div>
        </div>
        <div className="min-w-0 space-y-6">
          <BrakesCard data={data} onChange={update} />
          {data.postmaster.connected && <ConnectionCard data={data} onChange={update} />}
        </div>
      </div>
    </>
  );
}
