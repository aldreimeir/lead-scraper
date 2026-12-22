// Admin: everything in one place, from leads the finder collected to calls booked on the booking page.
// Opens and clicks aren't tracked (a tracking pixel or redirected links push cold email into Promotions
// or spam), so the steps are found → emailed → replied → booked. API: src/routes/admin.js and booking.js.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { post, qs, SLOW } from '../api.js';
import { useApi, useDebounced } from '../hooks.js';
import { PageHeader } from '../components/Layout.jsx';
import LeadDrawer from '../components/LeadDrawer.jsx';
import WeeklyCharts from '../components/WeeklyCharts.jsx';
import BookingLimitNote from '../components/BookingLimitNote.jsx';
import {
  Badge, Button, Callout, Card, Chip, ConfirmButton, Empty, ErrorNote, Input, Loading, Progress, Segmented, Stat, StatusBadge, Tabs, useAction,
} from '../components/ui.jsx';
import { IconCalendar, IconExternal, IconRefresh, IconSearch, IconUsers } from '../components/Icons.jsx';
import { fmtDate, fmtWhen, n, plural, ROLE_LABEL, SOURCE_LABEL, timeAgo } from '../format.js';
import { labelFor, useOptions } from '../options.js';

const STAGES = [
  { key: 'all', label: 'Everyone' },
  { key: 'contacted', label: 'Contacted' },
  { key: 'found', label: 'Not emailed yet' },
  { key: 'queued', label: 'Queued' },
  { key: 'emailed', label: 'Emailed' },
  { key: 'replied', label: 'Replied' },
  { key: 'booked', label: 'Booked a call' },
  { key: 'not_interested', label: 'Not interested' },
  { key: 'opted_out', label: 'Opted out' },
  { key: 'bounced', label: 'Bounced' },
];
const STAGE_LABEL = {
  found: 'Not emailed', queued: 'Queued', emailed: 'Emailed', replied: 'Replied', booked: 'Booked a call',
  not_interested: 'Not interested', opted_out: 'Opted out', bounced: 'Bounced',
};
const STAGE_TONE = {
  found: 'neutral', queued: 'neutral', emailed: 'info', replied: 'good', booked: 'good', not_interested: 'warn', opted_out: 'warn', bounced: 'bad',
};

// What works (src/routes/admin.js /admin/segments): replies, booked calls and bounces per 100 leads emailed, by kind of lead.
const SEGMENT_TABS = [
  { key: 'vertical', label: 'Sector' },
  { key: 'email', label: 'Email' },
  { key: 'source', label: 'Source' },
  { key: 'lead_type', label: 'Lead type' },
  { key: 'why_now', label: 'Why now' },
  { key: 'first_line', label: 'First line' },
  { key: 'address_from', label: 'Address from' },
  { key: 'files', label: 'Files' },
];
const SIGN_LABEL = {
  new_location: 'New or moved location', new_owner: 'New owners or management', new_name: 'New name or look', holding_page: 'Holding page',
  anniversary: 'Anniversary', old_builder: 'Outdated website builder', not_mobile: 'Not built for phones', not_secure: 'Not secure (no https)',
  old_copyright: 'Old copyright line', new_marketing_lead: 'New marketing or brand lead', new_leader: 'New head of the business',
  hiring_content: 'Hiring for marketing or content', new_collection: 'New collection', new_stockist: 'New store or stockist',
  new_website: 'New website', none: 'No sign',
};
const FIRST_LINE_LABEL = { drafted: 'Suggested line, chosen', written: 'Written by hand', none: 'No personal line' };
const ADDRESS_FROM_LABEL = {
  website: 'Their own website', hunter: 'Hunter, then seen on their site', import: 'Imported list', other: 'Typed by hand, or older',
};
const FILES_LABEL = { files: 'With a file attached', none: 'No files' };
const SEGMENT_NOTE = {
  why_now: 'A lead with two signs counts under both.',
  first_line: 'Where each lead’s personal line came from, as it is now. A suggested line counts once you choose it in the lead panel.',
  address_from: 'Where each lead’s main email came from, as it is now. Sending pauses itself at 3% bounces, so a source that bounces often is one to use less.',
  files: 'Whether any email a lead got carried a file (a PDF or a picture). Files on a first email can land it in spam, so this shows whether they earn their place.',
};

const share = (part, whole) => (whole ? `${Math.round((part / whole) * 1000) / 10}%` : '–');

function segmentLabel(options, segment, key) {
  if (segment === 'vertical') return key ? labelFor(options, 'verticals', key) : 'No sector';
  if (segment === 'lead_type') return key ? labelFor(options, 'leadTypes', key) : 'No lead type';
  if (segment === 'email') return ROLE_LABEL[key] || (key ? key.replace(/_/g, ' ') : 'Not known');
  if (segment === 'source') return SOURCE_LABEL[key] || (key ? key.replace(/_/g, ' ') : 'Not known');
  if (segment === 'why_now') return SIGN_LABEL[key] || key.replace(/_/g, ' ');
  if (segment === 'address_from') return ADDRESS_FROM_LABEL[key] || key;
  if (segment === 'files') return FILES_LABEL[key] || key;
  return FIRST_LINE_LABEL[key] || key;
}

/** A rate per 100 emailed, with the count beside it. */
function RateCell({ rate, count }) {
  return (
    <td className="num whitespace-nowrap text-right">
      {rate == null ? '–' : `${rate}%`}<span className="ml-2 text-cream-500">{n(count)}</span>
    </td>
  );
}

/** Which kinds of lead reply, book calls and bounce: per 100 emailed, with small groups greyed. */
function WhatWorks() {
  const options = useOptions();
  const [segment, setSegment] = useState('vertical');
  const [days, setDays] = useState('0');
  const { data, error, reload } = useApi(`/admin/segments${qs({ days })}`);
  const rows = data?.segments?.[segment] || [];
  return (
    <Card
      eyebrow="What works"
      title="Replies and calls by kind of lead"
      subtitle={`Of the leads you’ve emailed, how many replied (including “not interested”), booked a call or bounced, per 100. Groups with fewer than ${data?.min ?? 20} emailed are greyed: too few to compare yet.`}
      actions={<Segmented options={[['0', 'All time'], ['90', 'Last 90 days']]} value={days} onChange={setDays} />}
      bodyClassName="!px-0 !pb-2 !pt-0"
    >
      <div className="px-[22px] pb-1 pt-2"><Tabs tabs={SEGMENT_TABS} value={segment} onChange={setSegment} /></div>
      <ErrorNote error={error} onRetry={reload} />
      {!data ? !error && <Loading /> : data.all.emailed ? (
        <>
          {/* Focusable so the table can be scrolled sideways from the keyboard on a phone. */}
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Replies and calls by kind of lead">
            <table className="w-full">
              <caption className="sr-only">Leads emailed, replies, booked calls and bounces by {SEGMENT_TABS.find((t) => t.key === segment)?.label.toLowerCase()}</caption>
              <thead>
                <tr>
                  <th scope="col" className="text-left">{SEGMENT_TABS.find((t) => t.key === segment)?.label}</th>
                  <th scope="col" className="text-right">Emailed</th>
                  <th scope="col" className="text-right">Replied</th>
                  <th scope="col" className="text-right">Booked a call</th>
                  <th scope="col" className="text-right">Bounced</th>
                </tr>
              </thead>
              <tbody>
                <tr className="font-semibold">
                  <th scope="row" className="text-left font-semibold">All leads emailed</th>
                  <td className="num text-right">{n(data.all.emailed)}</td>
                  <RateCell rate={data.all.reply_rate} count={data.all.replied} />
                  <RateCell rate={data.all.booked_rate} count={data.all.booked} />
                  <RateCell rate={data.all.bounce_rate} count={data.all.bounced} />
                </tr>
                {rows.map((x) => (
                  <tr key={x.key} className={x.few ? 'text-cream-500' : undefined}>
                    <th scope="row" className="text-left font-normal">
                      {segmentLabel(options, segment, x.key)}
                      {x.few && <span className="sr-only"> (too few to compare yet)</span>}
                    </th>
                    <td className="num text-right">{n(x.emailed)}</td>
                    <RateCell rate={x.reply_rate} count={x.replied} />
                    <RateCell rate={x.booked_rate} count={x.booked} />
                    <RateCell rate={x.bounce_rate} count={x.bounced} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {SEGMENT_NOTE[segment] && <p className="px-[22px] pb-2 pt-3 text-[12px] text-cream-500">{SEGMENT_NOTE[segment]}</p>}
        </>
      ) : (
        <Empty icon={<IconUsers size={22} />} title="Nothing to compare yet">
          {days === '0' ? 'Once emails go out, this shows which kinds of lead reply and book calls.' : 'No leads were first emailed in the last 90 days.'}
        </Empty>
      )}
    </Card>
  );
}

/** A call's time, in Sydney: "Thu 17 Dec, 9:30am – 10:00am". */
function callTime(b) {
  return `${fmtWhen(b.start)} – ${fmtWhen(b.end).split(', ').pop()}`;
}

/** The steps from a lead to a call, each against the step it comes from. */
function Funnel({ totals }) {
  const rows = [
    { key: 'found', label: 'Leads found', value: totals.leads, max: totals.leads, note: `${n(totals.leads_with_email)} with an email` },
    { key: 'emailed', label: 'Emailed', value: totals.emailed, max: totals.leads, note: `${share(totals.emailed, totals.leads)} of leads found` },
    { key: 'replied', label: 'Replied', value: totals.replied, max: totals.emailed, note: `${share(totals.replied, totals.emailed)} of people emailed` },
    { key: 'booked', label: 'Booked a call', value: totals.booked_from_outreach, max: totals.emailed, note: `${share(totals.booked_from_outreach, totals.emailed)} of people emailed` },
  ];
  return (
    <>
      <ul className="space-y-4">
        {rows.map((r) => (
          <li key={r.key} className="grid items-center gap-x-5 gap-y-1.5 sm:grid-cols-[120px_minmax(0,1fr)_210px]">
            <span className="text-[13px] text-cream-100">{r.label}</span>
            <Progress value={r.value} max={r.max || 1} size="lg" />
            <span className="text-[12.5px] text-cream-500 sm:text-right"><span className="num text-[13.5px] text-cream-100">{n(r.value)}</span> · {r.note}</span>
          </li>
        ))}
      </ul>
      <p className="sub mt-5">
        Opens aren’t counted: the hidden image that counts opens sends cold email to Promotions or spam, so replies and booked calls are the signal.
        {totals.booked > totals.booked_from_outreach && ` ${plural(totals.booked - totals.booked_from_outreach, 'call')} came from people you hadn’t emailed.`}
      </p>
    </>
  );
}

const SCOPES = [
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'past', label: 'Held' },
  { key: 'cancelled', label: 'Cancelled' },
];

function CallRow({ b, onLead, onChanged }) {
  const [busy, run] = useAction();
  const cancel = () => run('cancel', async () => {
    await post(`/bookings/${b.id}/cancel`, {});
    await onChanged();
  }, { success: 'Call cancelled. Google Calendar let them know.' });
  const who = b.lead_company || b.company || b.name;
  return (
    <div className="jrow !items-start !gap-x-5 !gap-y-2 !py-4 grid-cols-1 sm:grid-cols-[minmax(0,150px)_minmax(0,1fr)_auto]">
      <div className="min-w-0">
        <div className="text-[13px] font-semibold text-cream-100">{fmtWhen(b.start).split(', ')[0]}</div>
        <div className="text-[12.5px] text-cream-500">{callTime(b).split(', ').slice(1).join(', ')}</div>
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[13.5px] font-semibold text-cream-100">{who}</span>
          <StatusBadge status={b.status} />
          {b.emailed && <Badge tone="info" title="You emailed them before they booked">From your emails</Badge>}
        </div>
        <div className="mt-0.5 truncate text-[12.5px] text-cream-500">
          {b.name !== who ? `${b.name} · ` : ''}<a className="link" href={`mailto:${b.email}`}>{b.email}</a>
        </div>
        <div className="mt-1 text-[12.5px] text-cream-300">
          {b.location_label}
          {b.location === 'phone' && b.phone ? `: ${b.phone}` : ''}
          {b.location === 'meet' && b.meet_url && b.status === 'confirmed' ? <> · <a className="link" href={b.meet_url} target="_blank" rel="noreferrer">Meet link</a></> : null}
          {b.reschedules > 0 ? ` · moved ${plural(b.reschedules, 'time')}` : ''}
        </div>
        {b.notes && <p className="mt-1.5 line-clamp-2 text-[12.5px] text-cream-500">“{b.notes}”</p>}
        {b.status === 'cancelled' && (
          <p className="mt-1.5 text-[12.5px] text-cream-500">
            Cancelled {timeAgo(b.cancelled_at)} {b.cancelled_by === 'owner' ? 'by you' : b.cancelled_by === 'calendar' ? 'in Google Calendar' : 'by them'}
            {b.cancel_reason ? `: “${b.cancel_reason}”` : ''}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2 sm:justify-end">
        {b.lead_id && <Button size="sm" onClick={() => onLead(b.lead_id)}>Lead</Button>}
        {b.event_url && b.status !== 'cancelled' && (
          <a className="kbtn" href={b.event_url} target="_blank" rel="noreferrer" title="Open in Google Calendar"><IconCalendar size={14} /></a>
        )}
        {b.status === 'confirmed' && (
          <ConfirmButton size="sm" loading={busy === 'cancel'} onConfirm={cancel} confirmText="Cancel this call?">Cancel</ConfirmButton>
        )}
      </div>
    </div>
  );
}

function Calls({ onLead, onChanged }) {
  const [scope, setScope] = useState('upcoming');
  const { data, error, reload } = useApi(`/bookings${qs({ scope })}`);
  const tabs = SCOPES.map((s) => ({ ...s, count: data?.counts?.[s.key] }));
  return (
    <Card
      eyebrow="Booking page"
      title="Calls"
      actions={<Link to="/settings/booking" className="kbtn">Booking settings</Link>}
      bodyClassName="!px-0 !pb-2 !pt-0"
    >
      <div className="px-[22px] pb-1 pt-2"><Tabs tabs={tabs} value={scope} onChange={setScope} /></div>
      <ErrorNote error={error} onRetry={reload} />
      {!data ? !error && <Loading /> : data.bookings.length ? (
        <div>
          {data.bookings.map((b) => <CallRow key={b.id} b={b} onLead={onLead} onChanged={async () => { await reload({ quiet: true }); await onChanged(); }} />)}
        </div>
      ) : (
        <Empty icon={<IconCalendar size={22} />} title={scope === 'upcoming' ? 'No calls coming up' : scope === 'past' ? 'No calls held yet' : 'No cancelled calls'}>
          {scope === 'upcoming' ? 'Calls booked on the booking page appear here, and in your Google Calendar.' : null}
        </Empty>
      )}
    </Card>
  );
}

const ACTIVITY = {
  booked: (a) => ({ tone: 'good', badge: 'Booked', text: `${a.who || a.email} booked a call for ${fmtWhen(a.start_at)}` }),
  cancelled: (a) => ({ tone: 'warn', badge: 'Cancelled', text: `${a.who || a.email} cancelled their call${a.detail ? `: “${a.detail}”` : ''}` }),
  reply: (a) => ({ tone: 'good', badge: 'Reply', text: `${a.who} replied`, quote: a.detail }),
  negative: (a) => ({ tone: 'warn', badge: 'Not interested', text: `${a.who} isn’t interested`, quote: a.detail }),
  unsubscribe: (a) => ({ tone: 'warn', badge: 'Opted out', text: `${a.who} opted out` }),
  complaint: (a) => ({ tone: 'bad', badge: 'Spam', text: `${a.who} called an email spam` }),
  bounce: (a) => ({ tone: 'bad', badge: 'Bounce', text: `An email to ${a.who} bounced` }),
  search: (a) => ({ tone: 'neutral', badge: 'Search', text: `A search found ${plural(Number(a.detail), 'lead')}` }),
  sent: (a) => ({ tone: 'info', badge: 'Sent', text: `${plural(Number(a.detail), 'email')} sent` }),
};

function Activity({ items }) {
  const [all, setAll] = useState(false);
  if (!items.length) return <Empty title="Nothing yet">Searches, emails, replies and booked calls show up here as they happen.</Empty>;
  const shown = all ? items : items.slice(0, 10);
  return (
    <>
    <ul>
      {shown.map((a, i) => {
        const f = (ACTIVITY[a.kind] || ((x) => ({ tone: 'neutral', badge: x.kind, text: x.who || '' })))(a);
        return (
          // eslint-disable-next-line react/no-array-index-key
          <li key={`${a.kind}-${a.at}-${i}`} className="jrow !grid !items-start !gap-x-3 !py-3" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
            <Badge tone={f.tone}>{f.badge}</Badge>
            <div className="min-w-0">
              <div className="text-[13px] leading-snug text-cream-100">{f.text}</div>
              {f.quote && <p className="mt-0.5 truncate text-[12px] text-cream-500">{f.quote}</p>}
            </div>
            <span className="j-date whitespace-nowrap">{timeAgo(a.at)}</span>
          </li>
        );
      })}
    </ul>
    {items.length > shown.length && (
      <div className="px-[22px] pt-3"><Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show {items.length - shown.length} more</Button></div>
    )}
    </>
  );
}

function personDetail(p) {
  if (p.stage === 'booked' && p.booking_start) return `Call ${fmtWhen(p.booking_start)}`;
  if (p.last_in_snippet && ['replied', 'not_interested'].includes(p.stage)) return `“${p.last_in_snippet}”`;
  if (p.stage === 'queued') return 'Waiting in the send queue';
  if (p.sent) return `Last emailed ${fmtDate(p.last_sent, { time: false })}`;
  return p.email ? `Found ${fmtDate(p.created_at, { time: false })}` : 'No email address';
}

function People({ onLead }) {
  const [stage, setStage] = useState('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebounced(search, 300);
  const { data, error, reload } = useApi(`/admin/people${qs({ stage, search: q, page })}`);
  const counts = data?.counts || {};
  const pick = (k) => { setStage(k); setPage(1); };
  const from = data ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? Math.min(data.total, data.page * data.pageSize) : 0;
  return (
    <Card eyebrow="Every lead" title="Where everyone is up to" subtitle="Leads the finder collected, and how far each has come: emailed, replied, booked in." bodyClassName="!px-0 !pb-2 !pt-0">
      <div className="flex flex-wrap items-center gap-2 px-[22px] pb-4">
        {STAGES.map((s) => (
          <Chip key={s.key} active={stage === s.key} onClick={() => pick(s.key)}>
            {s.label}{counts[s.key] != null && <span className="num ml-1.5 opacity-70">{n(counts[s.key])}</span>}
          </Chip>
        ))}
        <div className="relative ml-auto w-full sm:w-64">
          <IconSearch size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-cream-500" />
          <Input className="!pl-8" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search company or email" aria-label="Search people" />
        </div>
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {!data ? !error && <Loading /> : data.people.length ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th scope="col" className="text-left">Lead</th>
                  <th scope="col" className="text-left">Stage</th>
                  <th scope="col" className="text-right">Emails</th>
                  <th scope="col" className="text-left">Latest</th>
                  <th scope="col" className="text-right">When</th>
                </tr>
              </thead>
              <tbody>
                {data.people.map((p) => (
                  <tr key={p.id} className="clickable" onClick={() => onLead(p.id)}>
                    <td className="max-w-[260px]">
                      <button type="button" className="block max-w-full truncate text-left text-[13.5px] font-semibold text-cream-100 hover:underline" onClick={(e) => { e.stopPropagation(); onLead(p.id); }}>
                        {p.company || p.domain}
                      </button>
                      <div className="truncate text-[12px] text-cream-500">{[p.contact_name, p.email].filter(Boolean).join(' · ') || p.domain}</div>
                    </td>
                    <td><Badge tone={STAGE_TONE[p.stage]}>{STAGE_LABEL[p.stage] || p.stage}</Badge></td>
                    <td className="num text-right">{n(p.sent)}</td>
                    <td className="max-w-[340px]"><span className="block truncate text-[12.5px] text-cream-300">{personDetail(p)}</span></td>
                    <td className="whitespace-nowrap text-right text-[12.5px] text-cream-500">{timeAgo(p.last_activity)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 px-[22px] pt-3 text-[12.5px] text-cream-500">
            <span>{n(from)}–{n(to)} of {n(data.total)}</span>
            <div className="flex gap-2">
              <Button size="sm" disabled={data.page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
              <Button size="sm" disabled={to >= data.total} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </div>
        </>
      ) : (
        <Empty icon={<IconUsers size={22} />} title="No one here">{q ? 'Nothing matches that search.' : 'No leads at this stage yet.'}</Empty>
      )}
    </Card>
  );
}

export default function Admin() {
  const { data, error, reload } = useApi('/admin/overview');
  const [lead, setLead] = useState(null);
  const [chartView, setChartView] = useState('chart');
  const [busy, run] = useAction();
  const [peopleKey, setPeopleKey] = useState(0);
  const refresh = () => run('refresh', async () => {
    await post('/bookings/sync', {}, SLOW).catch(() => null);
    await reload({ quiet: true });
    setPeopleKey((k) => k + 1);
  });
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const t = data.totals;
  const today = new Date().toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', weekday: 'long', day: 'numeric', month: 'long' });
  const series = (key) => data.weekly.map((w) => w[key]);

  return (
    <>
      <PageHeader
        trail={today}
        title="Admin"
        subtitle="Every lead from the finder to a booked call: who you’ve emailed, who replied and who’s booked in."
        actions={(
          <>
            <Button size="sm" loading={busy === 'refresh'} onClick={refresh}><IconRefresh size={14} /> Refresh</Button>
            <Link to="/settings/booking" className="kbtn">Booking settings</Link>
          </>
        )}
      />

      {!data.calendar.connected && (
        <Callout tone="warn" title="Google Calendar isn’t connected" className="mb-6" action={<Link to="/settings/booking" className="btn-teal btn-sm">Connect</Link>}>
          No one can book a call until it is. Free times come from your calendar, and each booking goes straight into it with a Meet link.
        </Callout>
      )}
      {data.calendar.connected && data.calendar.ok === false && (
        <Callout tone="bad" title="The booking page can’t read your calendar" className="mb-6" action={<Link to="/settings/booking" className="kbtn">Check it</Link>}>
          Until it can, the booking page shows no free times. Settings → Booking says what’s wrong.
        </Callout>
      )}
      <BookingLimitNote limit={data.booking_limit} className="mb-6" />

      <div className="stats-row !grid-cols-2 md:!grid-cols-3 xl:!grid-cols-5">
        <Stat label="Leads found" value={n(t.leads)} sub={`${n(t.leads_with_email)} with an email · ${n(t.leads_week)} this week`} series={series('found')} />
        <Stat label="Emailed" value={n(t.emailed)} sub={`${plural(t.emails_sent, 'email')} · ${n(t.emails_week)} this week · ${n(t.queued)} queued`} series={series('sent')} />
        <Stat label="Replied" value={n(t.replied)} sub={`${share(t.replied, t.emailed)} of people emailed · ${n(t.not_interested)} not interested`} series={series('replies')} tone={t.replied ? 'good' : 'cream'} />
        <Stat label="Booked a call" value={n(t.booked)} sub={`${n(t.booked_from_outreach)} from your emails`} series={series('booked')} tone={t.booked ? 'good' : 'cream'} />
        <Stat label="Upcoming calls" value={n(t.upcoming)} sub={`${n(t.held)} held · ${n(t.cancelled)} cancelled`} tone="cream" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card eyebrow="All time" title="From lead to call">
            <Funnel totals={t} />
          </Card>
          <Card
            eyebrow="Last 12 weeks"
            title="Each week"
            subtitle="Monday to Sunday, Sydney time. Each chart has its own scale."
            actions={<Segmented options={[['chart', 'Chart'], ['table', 'Table']]} value={chartView} onChange={setChartView} />}
          >
            <WeeklyCharts weeks={data.weekly} view={chartView} />
          </Card>
          <WhatWorks />
          <Calls onLead={setLead} onChanged={() => reload({ quiet: true })} />
        </div>
        <div className="min-w-0 space-y-6">
          <Card eyebrow="Coming up" title="Next calls" bodyClassName="!px-0 !pb-2 !pt-0">
            {data.upcoming.length ? (
              <ul>
                {data.upcoming.map((b) => (
                  <li key={b.id} className="jrow !block !py-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-[13.5px] font-semibold text-cream-100">{b.lead_company || b.company || b.name}</span>
                      <span className="j-date whitespace-nowrap">{fmtWhen(b.start)}</span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-3 text-[12px] text-cream-500">
                      <span className="truncate">{b.name} · {b.location_label.toLowerCase()}</span>
                      {b.meet_url && <a className="link inline-flex items-center gap-1 whitespace-nowrap" href={b.meet_url} target="_blank" rel="noreferrer">Meet <IconExternal size={12} /></a>}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty icon={<IconCalendar size={22} />} title="No calls booked">
                {data.calendar.connected ? 'When someone books, the call shows up here and in your calendar.' : 'Connect Google Calendar in Settings → Booking to open the booking page.'}
              </Empty>
            )}
          </Card>
          <Card eyebrow="Latest" title="What’s happened" bodyClassName="!px-0 !pb-2 !pt-0">
            <Activity items={data.recent} />
          </Card>
        </div>
      </div>

      <div className="mt-6">
        <People key={peopleKey} onLead={setLead} />
      </div>

      {lead && <LeadDrawer leadId={lead} onClose={() => setLead(null)} onChanged={() => { reload({ quiet: true }); setPeopleKey((k) => k + 1); }} />}
    </>
  );
}
