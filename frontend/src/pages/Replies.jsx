import { useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { post, qs } from '../api.js';
import { useApi, usePoll } from '../hooks.js';
import { PageHeader } from '../components/Layout.jsx';
import LeadDrawer from '../components/LeadDrawer.jsx';
import { Button, Callout, Empty, ErrorNote, Loading, StatusBadge, Tabs, Toggle, cx, useAction } from '../components/ui.jsx';
import { IconExternal, IconRefresh, IconCheck } from '../components/Icons.jsx';
import { fmtDate, timeAgo } from '../format.js';

const TABS = [
  { key: 'reply', label: 'Replies', kinds: ['reply'], note: 'Their sequence stopped automatically. Reply from Gmail as normal.' },
  { key: 'negative', label: 'Not interested', kinds: ['negative'], note: 'Polite no’s. The sequence stopped and they were added to your do-not-contact list.' },
  { key: 'unsubscribe', label: 'Opt-outs', kinds: ['unsubscribe'], note: 'They asked to be removed. They’re on your do-not-contact list and will never be emailed again.' },
  { key: 'bounce', label: 'Bounces', kinds: ['bounce', 'soft_bounce'], note: 'Hard bounces are blocked from future sends. Soft bounces (full inbox, server busy) are only logged.' },
  { key: 'auto_reply', label: 'Auto-replies', kinds: ['auto_reply'], note: 'Out-of-office and ticket replies. The next follow-up was pushed back four days.' },
];

export default function Replies() {
  const { refreshNav } = useOutletContext() || {};
  const [tab, setTab] = useState('reply');
  const [showHandled, setShowHandled] = useState(false);
  const [openLead, setOpenLead] = useState(null);
  const current = TABS.find((t) => t.key === tab);
  const { data, error, reload } = useApi(`/replies${qs({ kind: current.kinds, handled: showHandled ? undefined : 'false' })}`);
  const { data: gmail } = useApi('/gmail/status');
  const [busy, run] = useAction();
  usePoll(() => reload({ quiet: true }), 60000);

  const counts = Object.fromEntries((data?.counts || []).map((c) => [c.kind, c]));
  const unhandled = (t) => t.kinds.reduce((sum, k) => sum + (counts[k]?.unhandled || 0), 0);
  const gmailLink = (threadId) => `https://mail.google.com/mail/?authuser=${encodeURIComponent(gmail?.email || '')}#all/${threadId}`;

  const sync = () => run('sync', async () => {
    const r = await post('/inbox/sync');
    await reload({ quiet: true });
    refreshNav?.();
    return r;
  }, { success: (r) => (r?.skipped === 'not_connected' ? 'Gmail isn’t connected.' : 'Inbox checked.') });

  const markHandled = (m, handled = true) => run(`h${m.id}`, async () => {
    await post(`/replies/${m.id}/handled`, { handled });
    await reload({ quiet: true });
    refreshNav?.();
  });

  return (
    <>
      <PageHeader
        title="Replies"
        subtitle="Your Gmail inbox is checked every few minutes. Replies, opt-outs, bounces and out-of-office messages on campaign threads are sorted here, and sequences update themselves. Personal mail is never read into the app."
        actions={(
          <>
            <span className="text-xs text-ink-muted">Last checked {data?.lastSyncAt ? timeAgo(data.lastSyncAt) : 'never'}</span>
            <Button loading={busy === 'sync'} onClick={sync}><IconRefresh size={15} /> Check now</Button>
          </>
        )}
      />
      {gmail && !gmail.connected && (
        <Callout tone="warn" className="mb-5" title="Gmail isn’t connected" action={<Link to="/settings/email" className="btn btn-secondary btn-sm no-underline hover:no-underline">Connect</Link>}>
          Replies can only be picked up once hello@humanstudios.co is connected.
        </Callout>
      )}
      <Tabs className="mb-4" value={tab} onChange={setTab} tabs={TABS.map((t) => ({ key: t.key, label: t.label, count: unhandled(t) }))} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-ink-muted">{current.note}</p>
        <Toggle checked={showHandled} onChange={setShowHandled} label="Show handled" />
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : data && (
        data.replies.length ? (
          <ul className="space-y-3">
            {data.replies.map((m) => (
              <li key={m.id} className={cx('card px-5 py-4', m.handled && 'opacity-60')}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {m.lead_id ? (
                        <button type="button" className="text-[15px] font-medium text-ink hover:underline" onClick={() => setOpenLead(m.lead_id)}>{m.company || m.from_email}</button>
                      ) : <span className="text-[15px] font-medium">{m.from_email}</span>}
                      <StatusBadge status={m.kind} />
                      {m.campaign_name && <span className="text-xs text-ink-muted">in {m.campaign_name}</span>}
                    </div>
                    <div className="mt-0.5 text-xs text-ink-muted">{m.from_email} · {fmtDate(m.created_at)}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {m.gmail_thread_id && gmail?.email && (
                      <a href={gmailLink(m.gmail_thread_id)} target="_blank" rel="noreferrer noopener" className="btn btn-secondary btn-sm no-underline hover:no-underline"><IconExternal size={14} /> Open in Gmail</a>
                    )}
                    <Button size="sm" variant="ghost" loading={busy === `h${m.id}`} onClick={() => markHandled(m, !m.handled)}>
                      <IconCheck size={15} /> {m.handled ? 'Mark unhandled' : 'Done'}
                    </Button>
                  </div>
                </div>
                {m.subject && <div className="mt-3 text-[13.5px] font-medium">{m.subject}</div>}
                {m.snippet && <p className="mt-1 whitespace-pre-wrap text-[13.5px] leading-relaxed text-ink-soft">{m.snippet}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <div className="card">
            <Empty title={showHandled ? 'Nothing here yet' : 'All caught up'}>
              {tab === 'reply' ? 'When a lead replies to a campaign, it shows up here and their follow-ups stop.' : 'Nothing to review.'}
            </Empty>
          </div>
        )
      )}
      {openLead && <LeadDrawer leadId={openLead} onClose={() => setOpenLead(null)} />}
    </>
  );
}
