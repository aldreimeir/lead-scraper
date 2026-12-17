import { Link, useOutletContext } from 'react-router-dom';
import { post, SLOW } from '../api.js';
import { useApi } from '../hooks.js';
import { useOptions } from '../options.js';
import { PageHeader, senderSummary } from '../components/Layout.jsx';
import JobConsole, { jobProgress, leadsAfter } from '../components/JobConsole.jsx';
import { dayLabel, fmtRate } from '../components/SpamRateChart.jsx';
import {
  Button, Card, Empty, ErrorNote, Led, Loading, Progress, Stat, Status, StatusBadge, useAction,
} from '../components/ui.jsx';
import { IconCheck, IconChevron, IconInbox, IconSearch, IconSend } from '../components/Icons.jsx';
import { fmtDate, n, pct, timeAgo, timeUntil } from '../format.js';

const JOB_TONE = { running: 'run', queued: 'queue', done: 'done', failed: 'err', cancelled: 'warn' };
const JOB_LABEL = { running: 'Running', queued: 'Queued', done: 'Done', failed: 'Failed', cancelled: 'Stopped' };
// A search handed back while the server restarts shows as paused until the next server carries it on.
const jobLabel = (j) => (j.status === 'queued' && j.paused_reason ? 'Paused' : JOB_LABEL[j.status] || j.status);
const CAMPAIGN_TONE = { active: 'run', paused: 'warn', draft: 'idle', completed: 'done' };

function SetupChecklist({ dash, settings, dns }) {
  const items = [
    { done: dash.gmail.connected, label: `Connect ${dash.gmail.expectedEmail}`, hint: 'Paste a Google app password in Outreach → Settings. Emails go out from your own mailbox.', to: '/outreach/settings' },
    { done: dns ? dns.ok : null, label: 'Check SPF, DKIM and DMARC for your domain', hint: 'The single biggest factor in staying out of spam.', to: '/outreach/settings' },
    { done: Boolean(settings?.sender?.first_name), label: 'Add your first name and signature', hint: 'Used to sign emails so they read like they came from a person.', to: '/settings/sender' },
    { done: dash.leads.total > 0, label: 'Find your first Sydney leads', hint: 'Pick sectors and areas; every brand is verified as being in Sydney.', to: '/find' },
    { done: dash.campaigns.length > 0, label: 'Send your first emails', hint: 'Plain text, written for luxury brands, sent a few at a time in business hours.', to: '/outreach' },
  ];
  const doneCount = items.filter((i) => i.done).length;
  if (doneCount === items.length) return null;
  return (
    <Card
      eyebrow="Getting started"
      title="Set up in five steps"
      actions={<span className="leads-count">{doneCount} / {items.length} done</span>}
      className="mb-6"
      bodyClassName="!pt-2 !pb-2"
    >
      <div className="steps">
        {items.map((it, i) => (
          <Link key={it.label} to={it.to} className={`step group items-center !py-3.5 no-underline ${it.done ? 'done' : ''}`}>
            <span className="step-num">{it.done ? <IconCheck size={15} /> : i + 1}</span>
            <span className="flex min-w-0 items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className={`block text-[13.5px] font-semibold ${it.done ? 'text-cream-500 line-through' : 'text-cream-100'}`}>{it.label}</span>
                {!it.done && <span className="sub block">{it.hint}</span>}
              </span>
              {!it.done && <IconChevron className="shrink-0 text-cream-500 transition group-hover:translate-x-0.5 group-hover:text-signal-glow" />}
            </span>
          </Link>
        ))}
      </div>
    </Card>
  );
}

/** The warm-up readout: which ramp sets today's limit. */
function warmupText(s) {
  if (s.dailyCapReason === 'careful') return `Careful mode · cap ${s.dailyCap} (usually ${s.usualDailyCap})`;
  if (s.dailyCapReason === 'ramp') return `Rising gradually · cap ${s.dailyCap}`;
  if (!s.warmupEnabled) return 'Off';
  return `Day ${s.warmupDay}${s.warmupRestarted ? ' (restarted)' : ''} · cap ${s.dailyCap}`;
}

function SendingCard({ sender, onChange }) {
  const [busy, run] = useAction();
  const s = senderSummary(sender);
  const toggle = () => run('toggle', async () => {
    await post(sender.paused ? '/sending/resume' : '/sending/pause');
    await onChange();
  }, { success: sender.paused ? 'Sending resumed.' : 'Sending paused.' });
  return (
    <Card
      eyebrow="Today"
      title="Sender"
      actions={sender.connected && (
        <Button size="sm" variant={sender.paused ? 'primary' : 'secondary'} loading={busy === 'toggle'} onClick={toggle}>
          {sender.paused ? 'Resume' : 'Pause'}
        </Button>
      )}
    >
      <Status tone={s.tone}>{s.text}</Status>
      {sender.pausedReason && <p className="mt-2 text-[12.5px] leading-relaxed text-caution">{sender.pausedReason}</p>}
      {!sender.paused && sender.authHold && (
        <p className="mt-2 text-[12.5px] leading-relaxed text-caution">{sender.authHold.reason} <Link to="/outreach/settings" className="link">Open Outreach → Settings</Link></p>
      )}
      {!sender.paused && sender.careful?.on && (
        <p className="mt-2 text-[12.5px] leading-relaxed text-caution">Careful mode: half the usual emails, follow-ups wait, and only personal first emails go out. <Link to="/reputation" className="link">Why</Link></p>
      )}
      {sender.dayOff && <p className="sub mt-2">No emails today: {sender.dayOff}.</p>}
      {!sender.connected && <p className="sub mt-2">Connect hello@humanstudios.co to start sending. <Link to="/outreach/settings" className="link">Connect Gmail →</Link></p>}
      <div className="mt-5">
        <div className="mb-2 flex justify-between"><span className="cap">Sent today</span><span className="num text-[13px] text-cream-100">{sender.sentToday} / {sender.dailyCap}</span></div>
        <Progress value={sender.sentToday} max={sender.dailyCap} size="lg" />
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4">
        <div><dt className="cap mb-1">Warm-up</dt><dd className="text-[13px] text-cream-100">{warmupText(sender)}</dd></div>
        <div><dt className="cap mb-1">This hour</dt><dd className="num text-[13px] text-cream-100">{sender.sentLastHour} / {sender.hourlyCap}</dd></div>
        <div><dt className="cap mb-1">Waiting</dt><dd className="num text-[13px] text-cream-100">{n(sender.dueNow)}</dd></div>
        <div>
          <dt className="cap mb-1">{sender.windowOpen ? 'Next email' : 'Window opens'}</dt>
          <dd className="text-[13px] text-cream-100">{sender.windowOpen ? (sender.nextSendAfter ? timeUntil(sender.nextSendAfter) : 'when due') : fmtDate(sender.nextWindowOpen)}</dd>
        </div>
      </dl>
      <div className="mt-5 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">
        <Link to="/outreach/history" className="link">Queue &amp; history →</Link>
        <Link to="/settings/sending" className="link">Sending settings →</Link>
      </div>
    </Card>
  );
}

const SPAM_TONE = { ok: 'done', watch: 'warn', near: 'err', over: 'err', critical: 'err', none: 'idle' };
const SPAM_LABEL = { ok: 'Healthy', watch: 'Rising', near: 'Close to 0.1%', over: 'Over 0.1%', critical: 'Over 0.3%', none: 'No number yet' };

/** Google's spam rate for the domain (Postmaster Tools) and whether careful mode is on. */
function ReputationCard({ rep }) {
  if (!rep) return null;
  const latest = rep.latest;
  const level = latest?.level || 'none';
  return (
    <Card eyebrow="Reputation" title="Gmail spam rate" actions={<Link to="/reputation" className="kbtn">Open</Link>}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="stat-n cream">{latest ? fmtRate(latest.spam) : '–'}</div>
          <div className="sub mt-2">
            {latest ? `Google’s latest day: ${dayLabel(latest.date)}` : rep.postmasterConnected ? 'No number from Google yet' : 'Postmaster Tools isn’t connected'}
          </div>
        </div>
        <Status tone={SPAM_TONE[level]}>{SPAM_LABEL[level]}</Status>
      </div>
      {rep.careful.on && <p className="mt-3 text-[12.5px] leading-relaxed text-caution">Careful mode: {rep.careful.reasons[0]?.text}</p>}
      <p className="sub mt-3">Keep it under 0.1%. Sending slows down at 0.05% and pauses at 0.08%.</p>
      {!rep.postmasterConnected && <Link to="/reputation" className="link mt-2 inline-block text-[12.5px]">Connect Postmaster Tools →</Link>}
    </Card>
  );
}

function ReadyCard({ dash }) {
  const ready = dash.leads.ready_unassigned;
  if (!ready) return null;
  return (
    <div className="console !mb-0">
      <div className="con-glow" />
      <div className="con-scan" />
      <div className="con-in">
        <div className="con-top"><span className="con-tag"><i />Ready to send</span><span className="con-meta">not emailed yet</span></div>
        <div className="con-title !mb-2">{n(ready)} {ready === 1 ? 'lead' : 'leads'}</div>
        <p className="mb-4 text-[12.5px] leading-relaxed text-[rgba(255,255,255,.7)]">
          {n(dash.leads.named)} have a named person’s email and {n(dash.leads.marketing)} a marketing or PR inbox.
        </p>
        <div className="flex flex-wrap gap-2">
          <Link to="/outreach" className="btn-teal btn-sm"><IconSend size={14} /> Send emails</Link>
          <Link to="/leads?status=new&has_email=true&not_in_campaign=true" className="kbtn">Review leads</Link>
        </div>
      </div>
    </div>
  );
}

// The Leads page's "Ready to contact" tab, for one sector.
const readyLink = (k) => `/leads?vertical=${encodeURIComponent(k)}&status=new&has_email=true&not_in_campaign=true`;

/** The sectors in season this week (Settings → Sending → Seasons), with their leads ready to email. It starts nothing. */
function SeasonsCard({ seasons, vLabel }) {
  if (!seasons) return null;
  const next = seasons.upcoming[0];
  if (!seasons.active.length && !next) return null;
  return (
    <Card eyebrow="Seasons" title="Good time to email" actions={<Link to="/settings/sending#seasons" className="kbtn">Edit</Link>}>
      {seasons.active.length ? (
        <ul className="space-y-5">
          {seasons.active.map((w) => (
            <li key={`${w.label}-${w.from}`}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[13.5px] font-semibold text-cream-100">{w.label}</span>
                <span className="j-date shrink-0">until {fmtDate(w.ends, { time: false })}</span>
              </div>
              {w.note && <p className="mt-0.5 text-[12.5px] text-cream-500">{w.note}</p>}
              <div className="pill-group mt-2.5">
                {w.sectors.map((k) => (
                  <Link key={k} to={readyLink(k)} className="pill no-underline" title={`${vLabel(k)}: leads ready to email`}>
                    {vLabel(k)} <span className="num">{n(seasons.ready[k] || 0)}</span>
                  </Link>
                ))}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="text-[12.5px] text-cream-300">No sector is in season this week.</p>}
      {next && (
        <p className="hairline mt-4 pt-3 text-[12.5px] leading-relaxed text-cream-500">
          Next: <span className="text-cream-300">{next.label}</span> from {fmtDate(next.starts, { time: false })} ({next.sectors.map(vLabel).join(', ')})
        </p>
      )}
    </Card>
  );
}

export default function Dashboard() {
  const { refreshNav } = useOutletContext() || {};
  const options = useOptions();
  const { data: dash, error, reload } = useApi('/dashboard');
  const { data: settingsRes } = useApi('/settings');
  const { data: dns } = useApi('/gmail/dns', SLOW);

  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!dash) return <Loading />;
  const vLabel = (k) => dash.labels.verticals[k] || 'Unsorted';
  const maxV = Math.max(1, ...dash.leads.byVertical.map((v) => v.n));
  const today = new Date().toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', weekday: 'long', day: 'numeric', month: 'long' });
  const live = dash.jobs.find((j) => j.status === 'running' || j.status === 'queued');
  const d = dash.daily;

  return (
    <>
      <PageHeader
        trail={today}
        title="Overview"
        subtitle="Your Sydney leads across every sector, and how your outreach is landing."
        actions={<Link to="/find" className="btn-teal"><IconSearch size={15} /> Find leads</Link>}
      />
      {live && options && <JobConsole job={live} options={options} actions={<Link to="/find" className="kbtn">Open</Link>} />}
      <SetupChecklist dash={dash} settings={settingsRes?.settings} dns={dns} />

      <div className="stats-row !grid-cols-2 md:!grid-cols-3 xl:!grid-cols-5">
        <Stat label="Leads" value={n(dash.leads.total)} sub={`${n(dash.leads.with_email)} with email · ${n(dash.leads.new_7d)} new this week`} series={d.leads} />
        <Stat label="Ready to contact" value={n(dash.leads.ready)} sub={`${n(dash.leads.sydney_verified)} Sydney-verified · ${n(dash.leads.luxury)} luxury`} tone="cream" />
        <Stat label="Sent this week" value={n(dash.outreach.sent_7d)} sub={`${n(dash.outreach.sent_30d)} in the last 30 days`} series={d.sent} />
        <Stat label="Reply rate" value={pct(dash.outreach.reply_rate)} sub={`${n(dash.outreach.replies_30d)} ${dash.outreach.replies_30d === 1 ? 'reply' : 'replies'} in 30 days`} series={d.replies} tone={dash.outreach.replies_30d ? 'good' : 'cream'} />
        <Stat label="Bounce rate" value={pct(dash.outreach.bounce_rate)} sub="Last 30 days · keep under 3%" series={d.bounces} tone={dash.outreach.bounce_rate >= 3 ? 'bad' : 'cream'} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card eyebrow="Inbox" title="Latest replies" actions={<Link to="/outreach/history?status=replied" className="kbtn">All replies</Link>} bodyClassName="!px-0 !pb-2">
            {dash.recentReplies.length ? (
              <div>
                {dash.recentReplies.map((m) => (
                  <Link key={m.id} to="/outreach/history?status=replied" className="jrow !grid !py-3.5 no-underline hover:bg-[rgba(var(--accent-rgb),.03)]" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
                    <StatusBadge status={m.kind} />
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-semibold text-cream-100">{m.company || m.from_email}</div>
                      <p className="mt-0.5 truncate text-[12.5px] text-cream-500">{m.snippet}</p>
                    </div>
                    <span className="j-date">{timeAgo(m.created_at)}</span>
                  </Link>
                ))}
              </div>
            ) : (
              <Empty icon={<IconInbox size={22} />} title="No replies yet">Replies to your emails appear here. The inbox is checked every few minutes.</Empty>
            )}
          </Card>

          <Card eyebrow="Find leads" title="Recent searches" actions={<Link to="/find" className="kbtn">All searches</Link>} bodyClassName="!px-0 !pb-2">
            {dash.jobs.length ? (
              <div>
                {dash.jobs.map((j) => (
                  <Link key={j.id} to="/find" className="jrow !grid !py-3.5 no-underline hover:bg-[rgba(var(--accent-rgb),.03)]" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,.8fr) minmax(0,1fr)' }}>
                    <div className="j-ind min-w-0">
                      <span className="jname truncate !normal-case">{j.verticals.map(vLabel).join(' · ')}</span>
                      <span className="jloc">{timeAgo(j.created_at)}{j.schedule ? ` · repeats ${j.schedule}` : ''}{j.origin === 'nightly' ? ' · nightly' : ''}</span>
                    </div>
                    <Status tone={JOB_TONE[j.status]}>{jobLabel(j)}</Status>
                    <div className="min-w-0">
                      <div className="j-date mb-1.5"><span className="num text-cream-100">{j.qualified}</span> {leadsAfter(j)} · {n(j.crawled)} sites</div>
                      <Progress value={jobProgress(j)} tone={j.status === 'running' ? undefined : 'neutral'} />
                    </div>
                  </Link>
                ))}
              </div>
            ) : (
              <Empty icon={<IconSearch size={22} />} title="No searches yet" action={<Link to="/find" className="btn-teal">Find Sydney leads</Link>}>
                Choose sectors and areas, and the finder keeps only brands that are actually in Sydney, with a real contact email.
              </Empty>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          <ReadyCard dash={dash} />
          <SeasonsCard seasons={dash.seasons} vLabel={vLabel} />
          <SendingCard sender={dash.sender} onChange={async () => { await reload({ quiet: true }); refreshNav?.(); }} />
          <ReputationCard rep={dash.reputation} />
          <Card eyebrow="Your leads" title="By sector">
            {dash.leads.byVertical.length ? (
              <ul className="space-y-3.5">
                {dash.leads.byVertical.map((v) => (
                  <li key={v.vertical || 'none'}>
                    <Link to={`/leads?vertical=${v.vertical || ''}`} className="group block no-underline">
                      <div className="mb-1.5 flex justify-between text-[12.5px]"><span className="text-cream-300 group-hover:text-cream-100">{vLabel(v.vertical)}</span><span className="num text-cream-500">{n(v.n)}</span></div>
                      <Progress value={v.n} max={maxV} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <p className="sub">No leads yet.</p>}
          </Card>
          {dash.campaigns.length > 0 && (
            <Card eyebrow="Outreach" title="Recent sends" actions={<Link to="/outreach/history" className="kbtn">History</Link>} bodyClassName="!px-0 !pb-2">
              {dash.campaigns.map((c) => (
                <Link key={c.id} to={`/outreach/history?campaign=${c.id}`} className="jrow !grid !py-3 no-underline hover:bg-[rgba(var(--accent-rgb),.03)]" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
                  <span className="j-ind min-w-0">
                    <span className="jname truncate !normal-case">{c.name}</span>
                    <span className="jloc">{c.contacted} of {c.leads} contacted · {c.replied} replied</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <Led tone={CAMPAIGN_TONE[c.status]} title={c.status} />
                  </span>
                </Link>
              ))}
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
