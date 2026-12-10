import { Link, useOutletContext } from 'react-router-dom';
import { post } from '../api.js';
import { useApi } from '../hooks.js';
import { PageHeader, senderSummary } from '../components/Layout.jsx';
import {
  Badge, Button, Card, Dot, Empty, ErrorNote, Loading, Progress, Stat, StatusBadge, useAction,
} from '../components/ui.jsx';
import { IconCheck, IconChevron, IconCompass } from '../components/Icons.jsx';
import { fmtDate, n, pct, timeAgo, timeUntil } from '../format.js';

function SetupChecklist({ dash, settings, dns }) {
  const items = [
    { done: dash.gmail.connected, label: `Connect ${dash.gmail.expectedEmail}`, hint: 'Campaigns send through your Google Workspace mailbox.', to: '/settings/email' },
    { done: dns ? dns.ok : null, label: 'Check SPF, DKIM and DMARC for your domain', hint: 'The single biggest factor in staying out of spam.', to: '/settings/email' },
    { done: Boolean(settings?.sender?.first_name), label: 'Add your first name and signature', hint: 'Used to sign emails so they read like they came from a person.', to: '/settings/sender' },
    { done: dash.leads.total > 0, label: 'Find your first Sydney leads', hint: 'Pick sectors and areas; the scraper verifies each brand is in Sydney.', to: '/find' },
    { done: dash.campaigns.length > 0, label: 'Create a campaign', hint: 'Start from a plain-text template written for luxury brands.', to: '/campaigns' },
  ];
  const doneCount = items.filter((i) => i.done).length;
  if (doneCount === items.length) return null;
  return (
    <Card eyebrow="Getting started" title="Set up in five steps" subtitle={`${doneCount} of ${items.length} done`} className="mb-6">
      <ol className="divide-y divide-line">
        {items.map((it, i) => (
          <li key={it.label}>
            <Link to={it.to} className="group flex items-center gap-4 py-3 text-ink no-underline hover:no-underline">
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[12px] ${it.done ? 'border-good bg-good text-white' : 'border-line-strong text-ink-muted'}`}>
                {it.done ? <IconCheck size={15} /> : i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block text-[14px] ${it.done ? 'text-ink-muted line-through decoration-line-strong' : 'font-medium'}`}>{it.label}</span>
                {!it.done && <span className="block text-xs text-ink-muted">{it.hint}</span>}
              </span>
              {!it.done && <IconChevron className="text-ink-faint transition group-hover:translate-x-0.5 group-hover:text-ink" />}
            </Link>
          </li>
        ))}
      </ol>
    </Card>
  );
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
      title="Sending"
      actions={sender.connected && (
        <Button size="sm" variant={sender.paused ? 'gold' : 'secondary'} loading={busy === 'toggle'} onClick={toggle}>
          {sender.paused ? 'Resume sending' : 'Pause sending'}
        </Button>
      )}
    >
      <div className="flex items-center gap-2 text-[15px] font-medium"><Dot tone={s.tone} pulse={s.pulse} /> {s.text}</div>
      {sender.pausedReason && <p className="mt-2 text-[13px] leading-relaxed text-warn">{sender.pausedReason}</p>}
      <div className="mt-5">
        <div className="mb-1.5 flex justify-between text-[13px]"><span className="text-ink-muted">Sent today</span><span>{sender.sentToday} / {sender.dailyCap}</span></div>
        <Progress value={sender.sentToday} max={sender.dailyCap} tone="gold" />
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 text-[13px]">
        <div><dt className="text-ink-muted">Warm-up</dt><dd>{sender.warmupEnabled ? `Day ${sender.warmupDay} · cap ${sender.dailyCap}` : 'Off'}</dd></div>
        <div><dt className="text-ink-muted">This hour</dt><dd>{sender.sentLastHour} / {sender.hourlyCap}</dd></div>
        <div><dt className="text-ink-muted">Waiting to send</dt><dd>{n(sender.dueNow)}</dd></div>
        <div>
          <dt className="text-ink-muted">{sender.windowOpen ? 'Next email' : 'Window opens'}</dt>
          <dd>{sender.windowOpen ? (sender.nextSendAfter ? timeUntil(sender.nextSendAfter) : 'when due') : fmtDate(sender.nextWindowOpen)}</dd>
        </div>
      </dl>
    </Card>
  );
}

export default function Dashboard() {
  const { refreshNav } = useOutletContext() || {};
  const { data: dash, error, reload } = useApi('/dashboard');
  const { data: settingsRes } = useApi('/settings');
  const { data: dns } = useApi('/gmail/dns');

  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!dash) return <Loading />;
  const vLabel = (k) => dash.labels.verticals[k] || 'Unsorted';
  const maxV = Math.max(1, ...dash.leads.byVertical.map((v) => v.n));
  const today = new Date().toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <>
      <PageHeader
        eyebrow={today}
        title="Overview"
        subtitle="Sydney leads in fashion, beauty, fragrance, luxury, consumer tech, outdoor and civic, and how your outreach is landing."
        actions={<Link to="/find" className="btn btn-primary no-underline hover:no-underline"><IconCompass size={16} /> Find leads</Link>}
      />
      <SetupChecklist dash={dash} settings={settingsRes?.settings} dns={dns} />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-5">
        <Stat label="Leads" value={n(dash.leads.total)} sub={`${n(dash.leads.with_email)} with email · ${n(dash.leads.new_7d)} new this week`} />
        <Stat label="Ready to contact" value={n(dash.leads.ready)} sub={`${n(dash.leads.luxury)} luxury · ${n(dash.leads.premium)} premium`} />
        <Stat label="Sent this week" value={n(dash.outreach.sent_7d)} sub={`${n(dash.outreach.sent_30d)} in the last 30 days`} />
        <Stat label="Reply rate" value={pct(dash.outreach.reply_rate)} sub={`${n(dash.outreach.replies_30d)} ${dash.outreach.replies_30d === 1 ? 'reply' : 'replies'} in 30 days`} tone={dash.outreach.replies_30d ? 'good' : undefined} />
        <Stat label="Bounce rate" value={pct(dash.outreach.bounce_rate)} sub="Last 30 days · keep under 3%" tone={dash.outreach.bounce_rate >= 3 ? 'bad' : undefined} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card
            eyebrow="Inbox"
            title="Latest replies"
            actions={<Link to="/replies" className="text-[13px]">All replies</Link>}
            bodyClassName="p-0"
          >
            {dash.recentReplies.length ? (
              <ul className="divide-y divide-line">
                {dash.recentReplies.map((m) => (
                  <li key={m.id} className="flex items-start gap-3 px-5 py-3.5">
                    <StatusBadge status={m.kind} className="mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-[14px] font-medium">{m.company || m.from_email}</span>
                        <span className="shrink-0 text-xs text-ink-muted">{timeAgo(m.created_at)}</span>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[13px] text-ink-muted">{m.snippet}</p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-8 text-center text-sm text-ink-muted">Replies to your campaigns appear here. The inbox is checked every few minutes.</p>
            )}
          </Card>

          <Card eyebrow="Find leads" title="Recent searches" actions={<Link to="/find" className="text-[13px]">All searches</Link>} bodyClassName="p-0">
            {dash.jobs.length ? (
              <ul className="divide-y divide-line">
                {dash.jobs.map((j) => (
                  <li key={j.id} className="px-5 py-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 text-[14px]">
                        <span className="font-medium">{j.verticals.map(vLabel).join(', ')}</span>
                        <span className="ml-2 text-xs text-ink-muted">{timeAgo(j.created_at)}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {j.schedule && <Badge tone="gold">{j.schedule}</Badge>}
                        <StatusBadge status={j.status} />
                      </div>
                    </div>
                    <div className="mt-2 flex items-center gap-3">
                      <Progress value={j.qualified} max={j.target_count} tone={j.status === 'running' ? 'gold' : 'ink'} className="flex-1" />
                      <span className="shrink-0 text-xs text-ink-muted">{j.qualified} / {j.target_count} leads · {n(j.crawled)} sites checked</span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No searches yet" action={<Link to="/find" className="btn btn-primary no-underline hover:no-underline">Find Sydney leads</Link>}>
                Choose sectors and areas, and the scraper finds brands that are actually based in Sydney, with a real contact email.
              </Empty>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <SendingCard sender={dash.sender} onChange={async () => { await reload({ quiet: true }); refreshNav?.(); }} />
          <Card eyebrow="Your leads" title="By sector">
            {dash.leads.byVertical.length ? (
              <ul className="space-y-3">
                {dash.leads.byVertical.map((v) => (
                  <li key={v.vertical || 'none'}>
                    <Link to={`/leads?vertical=${v.vertical || ''}`} className="block text-ink no-underline hover:no-underline">
                      <div className="mb-1 flex justify-between text-[13px]"><span>{vLabel(v.vertical)}</span><span className="text-ink-muted">{n(v.n)}</span></div>
                      <Progress value={v.n} max={maxV} tone="gold" />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-ink-muted">No leads yet.</p>}
          </Card>
          {dash.campaigns.length > 0 && (
            <Card eyebrow="Outreach" title="Campaigns" actions={<Link to="/campaigns" className="text-[13px]">All</Link>} bodyClassName="p-0">
              <ul className="divide-y divide-line">
                {dash.campaigns.map((c) => (
                  <li key={c.id}>
                    <Link to={`/campaigns/${c.id}`} className="flex items-center justify-between gap-3 px-5 py-3 text-ink no-underline hover:bg-paper/60 hover:no-underline">
                      <span className="min-w-0">
                        <span className="block truncate text-[14px] font-medium">{c.name}</span>
                        <span className="text-xs text-ink-muted">{c.contacted} of {c.leads} contacted · {c.replied} replied</span>
                      </span>
                      <StatusBadge status={c.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
