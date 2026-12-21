import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { del, post, put, qs, SLOW } from '../api.js';
import { useApi, useDebounced, usePoll } from '../hooks.js';
import { PageHeader } from '../components/Layout.jsx';
import {
  Badge, Button, Callout, Card, Chip, ConfirmButton, CopyField, ErrorNote, Field, Input, Led, Loading, Select, Status, Tabs, Textarea, Toggle,
  useAction, useReducedMotion, useTheme,
} from '../components/ui.jsx';
import { IconExternal, IconSearch } from '../components/Icons.jsx';
import BookingLimitNote from '../components/BookingLimitNote.jsx';
import { linkifyPlain } from './outreach/parts.jsx';
import { useOptions } from '../options.js';
import { fmtDate, n, plural, timeAgo } from '../format.js';

// The email connection lives in Outreach → Settings (RawLeads' layout); /settings/email redirects there.
const TABS = [
  { key: 'sending', label: 'Sending' },
  { key: 'sender', label: 'Sender & signature' },
  { key: 'compliance', label: 'Compliance' },
  { key: 'booking', label: 'Booking' },
  { key: 'sources', label: 'Data sources' },
  { key: 'suppressions', label: 'Do not contact' },
  { key: 'alerts', label: 'Alerts' },
  { key: 'display', label: 'Display & sign-in' },
];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const pct = (v) => `${Math.round(v * 100)}%`;

/** A day of the year ('MM-DD'): day and month pickers. */
function MonthDay({ label, value, onChange }) {
  const [m, d] = String(value || '01-01').split('-').map(Number);
  const pick = (month, day) => onChange(`${String(month).padStart(2, '0')}-${String(Math.min(day, MONTH_DAYS[month - 1])).padStart(2, '0')}`);
  return (
    <Field label={label}>
      <div className="flex gap-2">
        <Select value={d} onChange={(e) => pick(m, Number(e.target.value))} className="w-20" aria-label={`${label}: day`}>
          {Array.from({ length: MONTH_DAYS[m - 1] || 31 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
        </Select>
        <Select value={m} onChange={(e) => pick(Number(e.target.value), d)} className="flex-1" aria-label={`${label}: month`}>
          {MONTHS.map((x, i) => <option key={x} value={i + 1}>{x}</option>)}
        </Select>
      </div>
    </Field>
  );
}

const dayMonth = (md) => {
  const [m, d] = String(md || '').split('-').map(Number);
  return m && d ? `${d} ${MONTHS[m - 1]}` : '—';
};

/**
 * When each sector plans its campaigns (backend/src/scraper/timing.js): the Overview shows the sectors in season
 * as "Good time to email". One season is open for editing at a time; the rest read as one line each.
 */
function SeasonsSettings({ settings, onSaved }) {
  const options = useOptions();
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'seasons', onSaved);
  const [open, setOpen] = useState(null);
  const sectors = options?.verticals || [];
  const sectorLabel = (k) => sectors.find((v) => v.key === k)?.label || k;
  const windows = form.windows || [];
  const setWindow = (i, patchObj) => set({ windows: windows.map((w, k) => (k === i ? { ...w, ...patchObj } : w)) });
  const remove = (i) => { set({ windows: windows.filter((_, k) => k !== i) }); setOpen(null); };
  const add = () => { set({ windows: [...windows, { label: '', note: '', from: '01-01', to: '01-31', sectors: [] }] }); setOpen(windows.length); };
  // The Overview's "Edit" opens this tab at the seasons.
  useEffect(() => { if (window.location.hash === '#seasons') document.getElementById('seasons')?.scrollIntoView(); }, []);
  return (
    <Card
      id="seasons"
      title="Seasons"
      subtitle="The weeks to email each sector so a shoot is ready before its campaigns go live. The Overview shows the sectors in season, with their leads ready to email; nothing starts or sends by itself. The dates are a starting point: change them to suit."
      footer={<SaveBar dirty={dirty} saving={saving} onSave={save} onReset={() => { reset(); setOpen(null); }} />}
    >
      <div className="space-y-5">
        <Toggle checked={form.enabled} onChange={(v) => set({ enabled: v })} label="Show “Good time to email” on the Overview" />
        {form.enabled && (
          <div>
            {windows.map((w, i) => (
              <div key={i} className="hairline py-3.5 first:border-t-0 first:shadow-none">
                {open === i ? (
                  <div className="space-y-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label="Name"><Input value={w.label} maxLength={60} onChange={(e) => setWindow(i, { label: e.target.value })} /></Field>
                      <Field label="Note" hint="Optional, shown under the name"><Input value={w.note || ''} maxLength={120} onChange={(e) => setWindow(i, { note: e.target.value })} /></Field>
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <MonthDay label="From" value={w.from} onChange={(v) => setWindow(i, { from: v })} />
                      <MonthDay label="Until (inclusive)" value={w.to} onChange={(v) => setWindow(i, { to: v })} />
                    </div>
                    <div>
                      <div className="flabel">Sectors</div>
                      <div className="pill-group">
                        {sectors.map((v) => (
                          <Chip key={v.key} active={w.sectors.includes(v.key)} onClick={() => setWindow(i, { sectors: w.sectors.includes(v.key) ? w.sectors.filter((k) => k !== v.key) : [...w.sectors, v.key] })}>{v.label}</Chip>
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => setOpen(null)}>Done</Button>
                      <Button size="sm" variant="ghost" onClick={() => remove(i)}>Remove season</Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-semibold text-cream-100">{w.label || 'Unnamed season'}</div>
                      <div className="mt-0.5 text-[12.5px] text-cream-300">{dayMonth(w.from)} to {dayMonth(w.to)}{w.note ? ` · ${w.note}` : ''}</div>
                      <div className="mt-0.5 text-[12.5px] text-cream-500">{w.sectors.length ? w.sectors.map(sectorLabel).join(', ') : 'No sectors yet'}</div>
                    </div>
                    <Button size="sm" onClick={() => setOpen(i)} aria-label={`Edit ${w.label || 'season'}`}>Edit</Button>
                  </div>
                )}
              </div>
            ))}
            {!windows.length && <p className="sub">No seasons. Add one to see it on the Overview.</p>}
            <Button className="mt-3" onClick={add}>Add a season</Button>
          </div>
        )}
      </div>
    </Card>
  );
}

/** What decides today's number of emails, in words. */
function limitReason(s) {
  if (s.dailyCapReason === 'warmup') return `Warm-up day ${s.warmupDay}${s.warmupRestarted ? ' (restarted after a break)' : ''}`;
  if (s.dailyCapReason === 'ramp') return `Rising gradually (busiest recent day: ${s.recentPeak})`;
  if (s.dailyCapReason === 'careful') return `Careful mode: half the usual ${s.usualDailyCap} (see Reputation)`;
  return `Daily limit (${s.configuredDailyCap})`;
}

/** Shared form state for one settings section with a save bar. */
function useSection(settings, section, onSaved) {
  const [form, setForm] = useState(() => structuredClone(settings[section]));
  const [busy, run] = useAction();
  useEffect(() => { setForm(structuredClone(settings[section])); }, [settings, section]);
  const dirty = JSON.stringify(form) !== JSON.stringify(settings[section]);
  const set = (patchObj) => setForm((f) => ({ ...f, ...patchObj }));
  const save = () => run('save', async () => {
    const r = await put('/settings', { [section]: form });
    onSaved(r);
  }, { success: 'Settings saved.' });
  return { form, set, dirty, save, saving: busy === 'save', reset: () => setForm(structuredClone(settings[section])) };
}

/** Footer keys for a settings panel: an "unsaved" tag, Discard and Save. */
function SaveBar({ dirty, saving, onSave, onReset }) {
  return (
    <>
      {dirty && <span className="tag tag-yellow mr-auto">Unsaved changes</span>}
      {dirty && <Button variant="ghost" onClick={onReset}>Discard</Button>}
      <Button variant="primary" disabled={!dirty} loading={saving} onClick={onSave}>Save</Button>
    </>
  );
}

/** A label and value on one line, divided by hairlines. */
function Readout({ label, children }) {
  return (
    <div className="hairline flex items-baseline justify-between gap-3 py-2.5 first:border-t-0 first:shadow-none">
      <span className="cap">{label}</span>
      <span className="num text-right text-[13px] text-cream-100">{children}</span>
    </div>
  );
}

function SendingSettings({ settings, onSaved }) {
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'sending', onSaved);
  const { data: status, reload } = useApi('/sending/status');
  const { refreshNav } = useOutletContext() || {};
  const [busy, run] = useAction();
  useEffect(() => { reload({ quiet: true }); }, [settings, reload]);
  const togglePause = () => run('pause', async () => {
    const r = await post(form.paused ? '/sending/resume' : '/sending/pause');
    onSaved(null);
    refreshNav?.();
    return r;
  }, { success: form.paused ? 'Sending resumed.' : 'Sending paused.' });

  const hoursPerDay = useMemo(() => {
    const [sh, sm] = form.start_time.split(':').map(Number);
    const [eh, em] = form.end_time.split(':').map(Number);
    return Math.max(0, (eh * 60 + em - sh * 60 - sm) / 60);
  }, [form.start_time, form.end_time]);

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="min-w-0 space-y-6 lg:col-span-2">
        <Card title="When emails go out" subtitle="Real people send during business hours, so campaigns do too: Sydney time, one at a time, never in bursts.">
          <div className="space-y-5">
            <div>
              <div className="flabel">Days</div>
              <div className="pill-group">
                {DAYS.map((d, i) => (
                  <Chip key={d} active={form.days.includes(i)} onClick={() => set({ days: form.days.includes(i) ? form.days.filter((x) => x !== i) : [...form.days, i].sort() })}>{d}</Chip>
                ))}
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="From"><Input type="time" value={form.start_time} onChange={(e) => set({ start_time: e.target.value })} /></Field>
              <Field label="Until"><Input type="time" value={form.end_time} onChange={(e) => set({ end_time: e.target.value })} /></Field>
              <Field label="Time zone"><Input value={form.timezone} disabled /></Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Minimum gap between emails (seconds)"><Input type="number" min="20" value={form.min_delay_sec} onChange={(e) => set({ min_delay_sec: Number(e.target.value) })} /></Field>
              <Field label="Maximum gap (seconds)"><Input type="number" min="30" value={form.max_delay_sec} onChange={(e) => set({ max_delay_sec: Number(e.target.value) })} /></Field>
            </div>
            <Toggle checked={form.spread_evenly} onChange={(v) => set({ spread_evenly: v })} label="Spread emails across the whole day" hint={`Gaps are stretched so today’s emails are spaced across the ${hoursPerDay.toFixed(1)}-hour window, with a little randomness, instead of all going out in the morning.`} />
            <Toggle checked={form.skip_public_holidays} onChange={(v) => set({ skip_public_holidays: v })} label="Skip NSW public holidays" hint="New Year’s Day, Australia Day, Easter, Anzac Day, the King’s Birthday, Labour Day, Christmas and Boxing Day, plus the extra weekday when one falls on a weekend. Follow-ups due on a holiday go out on the next working day." />
            <Toggle checked={form.quiet_enabled} onChange={(v) => set({ quiet_enabled: v })} label="Christmas break" hint="No emails between these dates. Most Sydney businesses close or go on leave, and cold emails pile up unread." />
            {form.quiet_enabled && (
              <div className="grid gap-4 sm:grid-cols-2">
                <MonthDay label="From" value={form.quiet_start} onChange={(v) => set({ quiet_start: v })} />
                <MonthDay label="Until (inclusive)" value={form.quiet_end} onChange={(v) => set({ quiet_end: v })} />
              </div>
            )}
          </div>
        </Card>

        <Card
          title="Limits"
          subtitle="Conservative limits protect humanstudios.co’s reputation. Gmail itself allows far more, but cold email should stay small and steady."
          footer={<SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />}
        >
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Daily limit" hint="Up to 100"><Input type="number" min="1" max="100" value={form.daily_cap} onChange={(e) => set({ daily_cap: Number(e.target.value) })} /></Field>
              <Field label="Hourly limit"><Input type="number" min="1" max="100" value={form.hourly_cap} onChange={(e) => set({ hourly_cap: Number(e.target.value) })} /></Field>
              <Field label="Per company per day" hint="Emails to one domain"><Input type="number" min="1" max="20" value={form.per_domain_daily_cap} onChange={(e) => set({ per_domain_daily_cap: Number(e.target.value) })} /></Field>
            </div>
            <Toggle checked={form.warmup_enabled} onChange={(v) => set({ warmup_enabled: v })} label="Warm up gradually" hint="Starts low and adds a few emails per sending day until the daily limit. Keep this on for a new domain or a mailbox that hasn’t sent cold email before. After 2 weeks or more without sending, it starts again from day 1." />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Day 1 limit" hint="Up to 50"><Input type="number" min="1" max="50" value={form.warmup_start_cap} onChange={(e) => set({ warmup_start_cap: Number(e.target.value) })} /></Field>
              <Field label="Add per sending day"><Input type="number" min="0" max="50" value={form.warmup_increment} onChange={(e) => set({ warmup_increment: Number(e.target.value) })} /></Field>
            </div>
            <p className="fhint !mt-0">Volume never jumps, warm-up or not: a day sends at most about 20% more than the busiest day of the last 2 weeks (or the Day 1 limit, if that’s higher), and never more than 100.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Pause automatically if bounces reach" hint="Over the last 7 days, once at least 20 emails have gone out.">
                <Select value={form.bounce_pause_rate} onChange={(e) => set({ bounce_pause_rate: Number(e.target.value) })}>
                  {[...new Set([0.02, 0.03, 0.05, 0.08, form.bounce_pause_rate])].sort((a, b) => a - b).map((v) => <option key={v} value={v}>{pct(v)}</option>)}
                </Select>
              </Field>
              <Field label="Pause automatically if opt-outs reach" hint="Opt-outs and “not interested” replies over the last 7 days, once 20 emails and 3 opt-outs. Gmail never reports spam complaints; this is the nearest warning sign.">
                <Select value={form.complaint_pause_rate} onChange={(e) => set({ complaint_pause_rate: Number(e.target.value) })}>
                  {[...new Set([0.03, 0.05, 0.08, 0.1, form.complaint_pause_rate])].sort((a, b) => a - b).map((v) => <option key={v} value={v}>{pct(v)}</option>)}
                </Select>
              </Field>
            </div>
            {form.daily_cap > 60 && <Callout tone="warn" title="That’s a lot of cold email from one mailbox">Above roughly 50 a day, spam complaints and Promotions placement rise quickly. Grow volume with more great leads, not a higher cap.</Callout>}
          </div>
        </Card>

        <SeasonsSettings settings={settings} onSaved={onSaved} />
      </div>
      <div className="min-w-0 space-y-6">
        <Card title="Right now">
          {!status ? <Loading /> : (
            <div>
              <Status tone={status.paused || status.authHold ? 'warn' : status.connected ? 'done' : 'err'}>
                {status.paused ? 'Paused' : status.authHold ? 'On hold' : status.connected ? 'Active' : 'Gmail not connected'}
              </Status>
              {status.pausedReason && <p className="mt-2 text-[12.5px] leading-relaxed text-caution">{status.pausedReason}</p>}
              {!status.paused && status.authHold && (
                <p className="mt-2 text-[12.5px] leading-relaxed text-caution">{status.authHold.reason} <Link to="/outreach/settings" className="link">Open Outreach → Settings</Link></p>
              )}
              <div className="mt-4">
                <Readout label="Today">{status.sentToday} / {status.dailyCap}</Readout>
                <Readout label="Limit set by">{limitReason(status)}</Readout>
                <Readout label="Window">{status.windowOpen ? 'Open now' : `Opens ${fmtDate(status.nextWindowOpen)}`}</Readout>
              </div>
              {status.dayOff && <p className="fhint">No emails today: {status.dayOff}.</p>}
              <Button className="mt-4 w-full" variant={form.paused ? 'primary' : 'secondary'} loading={busy === 'pause'} onClick={togglePause}>{form.paused ? 'Resume all sending' : 'Pause all sending'}</Button>
            </div>
          )}
        </Card>
        <Card title="Safety checks on every email">
          <ul className="space-y-2.5 text-[13px] leading-relaxed text-cream-300">
            {[
              'Unsubscribes, bounces and “not interested” replies are re-checked right before sending.',
              'Email domains are checked for working mail servers before the first email.',
              'Emails with unfilled merge tags, placeholders, fake “Re:” subjects, link shorteners or no mention of Human Studios are blocked.',
              'Nothing goes out until SPF and DKIM pass for humanstudios.co.',
              'Sending pauses itself if Gmail access breaks, bounces or opt-outs climb, or humanstudios.co appears on the Spamhaus blocklist.',
              'Google’s spam rate is kept under 0.1%: careful mode from 0.05% or a reply calling the email spam, and a pause at 0.08% or a second such reply (Reputation).',
              'An address that bounces twice in a month (mailbox full) isn’t emailed again.',
              'Volume rises gradually, never tops 100 a day, and warms up again after 2 weeks off.',
              'No emails on NSW public holidays or over the Christmas break.',
            ].map((t) => <li key={t} className="flex gap-2.5"><Led tone="done" small className="mt-[7px] shrink-0" /><span>{t}</span></li>)}
          </ul>
        </Card>
      </div>
    </div>
  );
}

// "Book a call: https://…", as the server writes it above "Best," (backend/src/email/signature.js).
function bookingLineFor(form) {
  const url = String(form.booking_url || '').trim();
  const bare = url.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
  if (!url || (bare && String(form.signature || '').toLowerCase().includes(bare))) return '';
  const label = String(form.booking_label || '').trim() || 'Book a call';
  return `${label}${/[:?!.…]$/.test(label) ? ' ' : ': '}${url}`;
}

function SenderSettings({ settings, meta, onSaved }) {
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'sender', onSaved);
  const { data: gmail } = useApi('/gmail/status');
  const fromName = form.from_name || gmail?.displayName || 'Human Studios';
  const bookingLine = bookingLineFor(form);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card
        title="Who the email is from"
        subtitle="A real name gets more replies and is more likely to land in Primary than a brand name alone."
        footer={<SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />}
      >
        <div className="space-y-5">
          <Field label="From name" hint={`Shown in the inbox. Leave empty to use your Gmail name (${gmail?.displayName || 'not connected'}). e.g. “Alex at Human Studios”.`}>
            <Input value={form.from_name} onChange={(e) => set({ from_name: e.target.value })} placeholder={gmail?.displayName || 'Alex at Human Studios'} />
          </Field>
          <Field label="Your first name" hint="Used for {{sender_first_name}} when an email mentions you by name.">
            <Input value={form.first_name} onChange={(e) => set({ first_name: e.target.value })} placeholder="Alex" />
          </Field>
          <Field label="Signature" hint="Plain text, straight under “Best,”, so start it with your name. Include the business name and website: the Spam Act requires emails to identify who sent them. Written-out addresses (hello@…, www.…) become links by themselves.">
            <Textarea rows={7} value={form.signature} onChange={(e) => set({ signature: e.target.value })} />
          </Field>
          {!/human\s*studios/i.test(form.signature) && !form.signature.toLowerCase().includes(meta.senderDomain) && (
            <Callout tone="warn" title="The signature doesn’t name Human Studios">Emails that don’t say they’re from Human Studios aren’t sent (Spam Act). Without it here, every email you write has to mention Human Studios itself.</Callout>
          )}
          <Field label="Booking link" hint="Added to every email as a plain line above “Best,”, like “Book a call: https://…”. Email apps turn it into a link, so it’s one tap on a phone. It’s a line rather than a designed button on purpose: buttons need HTML, which moves cold email into Gmail’s Promotions tab. Use the full link, not a shortened one. Leave it empty for no booking line. A cal.com link here becomes the booking page on humanstudios.co by itself once Google Calendar works (Settings → Booking).">
            <Input value={form.booking_url || ''} onChange={(e) => set({ booking_url: e.target.value })} placeholder="https://www.humanstudios.co/pages/book-a-call" inputMode="url" spellCheck={false} />
          </Field>
          <Field label="Words before the link" hint="Short and plain, the way you’d write it yourself.">
            <Input value={form.booking_label || ''} onChange={(e) => set({ booking_label: e.target.value })} placeholder="Book a call" />
          </Field>
          <Toggle
            checked={form.booking_first_emails !== false}
            disabled={!String(form.booking_url || '').trim()}
            onChange={(v) => set({ booking_first_emails: v })}
            label="Include it in first emails"
            hint="Fewer links make a first cold email read more like a personal note, which can help it reach Primary. Off: only follow-ups get the booking line. Careful mode (Reputation) leaves it out of first emails by itself."
          />
          <Field label="Reply-to (optional)" hint={`An address @${meta.senderDomain}, or leave it empty so replies come back to the sending mailbox, where they’re detected automatically.`}>
            <Input value={form.reply_to} onChange={(e) => set({ reply_to: e.target.value })} placeholder={meta.senderEmail} />
          </Field>
        </div>
      </Card>
      <div className="min-w-0">
        <div className="cap mb-3">Preview · the end of every email</div>
        <div className="mail">
          <div className="mail-head">
            <div className="mail-from">
              <span className="mail-avatar o-fill">{fromName.trim().charAt(0).toUpperCase() || 'H'}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-semibold text-cream-100">{fromName} <span className="font-normal text-cream-500">&lt;{meta.senderEmail}&gt;</span></div>
                <div className="text-[11.5px] text-cream-500">to the lead</div>
              </div>
            </div>
          </div>
          <div className="mail-paper">
            {'…\n\n'}{bookingLine && <>{linkifyPlain(bookingLine, { textDecoration: 'underline' })}{'\n\n'}</>}
            {'Best,\n'}{linkifyPlain(form.signature.trim(), { textDecoration: 'underline' })}{'\n\n'}<span className="muted">{settings.compliance.opt_out_text}</span>
          </div>
        </div>
        {bookingLine && form.booking_first_emails === false && (
          <p className="mt-2 text-[12px] text-cream-500">First emails go without the booking line; follow-ups have it.</p>
        )}
        <FirstLinesSettings settings={settings} onSaved={onSaved} />
      </div>
    </div>
  );
}

/** How a suggested first line ends, by sector (backend/src/email/first-line.js): a published project close to theirs. */
function FirstLinesSettings({ settings, onSaved }) {
  const options = useOptions();
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'first_lines', onSaved);
  const sectors = options?.verticals || [];
  return (
    <Card
      className="mt-6"
      title="Suggested first lines"
      subtitle="When a lead’s website shows something new (a new space, new owners, a new name, a launch or an anniversary), its panel suggests a personal line: a few words about that, then your line for its sector. Keep each line to what the credits on humanstudios.co say. A suggestion is only used when you choose it."
      footer={<SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />}
    >
      <div className="space-y-4">
        <Field label="Every other sector" hint="Used for a sector with no line of its own.">
          <Input value={form.general} maxLength={200} onChange={(e) => set({ general: e.target.value })} />
        </Field>
        {sectors.map((v) => (
          <Field key={v.key} label={v.label}>
            <Input value={form.projects?.[v.key] || ''} maxLength={200} placeholder={form.general} onChange={(e) => set({ projects: { ...form.projects, [v.key]: e.target.value } })} />
          </Field>
        ))}
      </div>
    </Card>
  );
}

function ComplianceSettings({ settings, meta, onSaved }) {
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'compliance', onSaved);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card
        title="Opt-out"
        subtitle="Every email includes a way to opt out. It can’t be switched off."
        footer={<SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />}
      >
        <div className="space-y-5">
          <Field label="Opt-out line" hint="Must mention unsubscribe, opt out, remove or stop. A reply-based line keeps the email personal and link-free.">
            <Textarea rows={2} value={form.opt_out_text} onChange={(e) => set({ opt_out_text: e.target.value })} />
          </Field>
          <Toggle
            checked
            disabled
            onChange={() => {}}
            label="One-click unsubscribe header"
            hint="Always on: Gmail and Outlook show an “Unsubscribe” button, so people who aren’t interested click that instead of “Report spam”. Spam reports are what damage a domain."
          />
          {!meta.unsubscribeLinks && <Callout tone="warn">Set PUBLIC_BASE_URL to the app’s https address so the one-click link works. Until then only the email-based unsubscribe is included.</Callout>}
          <Toggle checked disabled onChange={() => {}} label="Respect “no unsolicited email” notices" hint="Always on: leads whose website says not to send unsolicited commercial email are never emailed. A published notice like that means there’s no consent under the Spam Act." />
        </div>
      </Card>
      <Card title="Australia’s Spam Act, in short" subtitle="Applies to every commercial email sent from Australia.">
        <div className="steps -mt-3">
          {[
            ['Consent', 'You may email a business address that is published for enquiries, if your message relates to their business role. The app only uses addresses published on the brand’s own website and records where each was found.'],
            ['Identify yourself', 'Every email states who sent it. Keep “Human Studios” and your website in the signature.'],
            ['Unsubscribe', 'Every email has a working opt-out, honoured straight away and permanently (the law allows 5 business days).'],
            ['No-solicit notices', 'Addresses published with a “no unsolicited email” statement don’t count as consent, so those leads are skipped.'],
          ].map(([t, d], i) => (
            <div key={t} className="step !py-3.5">
              <span className="step-num">{i + 1}</span>
              <div className="min-w-0">
                <div className="step-title text-[13.5px]">{t}</div>
                <p className="sub">{d}</p>
              </div>
            </div>
          ))}
        </div>
        <p className="fhint mt-2">This is a summary, not legal advice. See the ACMA’s guidance on the Spam Act for details.</p>
      </Card>
    </div>
  );
}

const KEY_HELP = {
  GOOGLE_MAPS_API_KEY: { steps: 'In the same Google Cloud project, enable “Places API (New)”, create an API key under APIs & Services → Credentials, restrict it to Places API (New), then add it to your hosting variables.', link: 'https://console.cloud.google.com/apis/library/places.googleapis.com' },
  SERPAPI_KEY: { steps: 'Create an account at serpapi.com, copy your API key from the dashboard and add it to your hosting variables. Gives Google Maps and Google web results.', link: 'https://serpapi.com/manage-api-key' },
  BRAVE_SEARCH_API_KEY: { steps: 'Sign up at api-dashboard.search.brave.com, subscribe to a Search plan, create a key and add it to your hosting variables.', link: 'https://api-dashboard.search.brave.com' },
};

// The Sydney business directory (Overture Maps): size, release, and a manual refresh.
function DirectoryStatus() {
  const { data, reload } = useApi('/scrape/directory');
  const [busy, run] = useAction();
  const d = data?.directory;
  usePoll(() => reload({ quiet: true }), 3000, Boolean(d?.building));
  if (!d) return null;
  const refresh = () => run('refresh', async () => {
    await post('/scrape/directory/refresh', {});
    await reload({ quiet: true });
  }, { success: 'Downloading the latest directory. It takes about a minute.' });
  return (
    <div className="well mt-4">
      <div className="jrow !block !px-4 !py-3.5">
        <div className="flex items-center justify-between gap-3">
          <span className="flex min-w-0 items-center gap-2.5 text-[13.5px] font-semibold text-cream-100">
            <Led tone={d.building ? 'run' : d.count ? 'done' : 'idle'} /> <span className="truncate">Sydney business directory</span>
          </span>
          {d.enabled && <Button variant="key" onClick={refresh} loading={busy === 'refresh'} disabled={d.building}>{d.building ? 'Downloading…' : 'Refresh now'}</Button>}
        </div>
        <p className="sub mt-2 pl-[22px]">
          {!d.enabled && 'Switched off on this server (DIRECTORY_DISABLED).'}
          {d.enabled && d.count > 0 && `${n(d.count)} Sydney shops, studios and institutions with a website, from Overture Maps (${d.release}), updated ${timeAgo(d.builtAt)}. Searches start with the ones you haven’t tried yet. Checks for a new monthly release every week.`}
          {d.enabled && !d.count && (d.building ? 'Downloading now (about a minute)…' : 'Downloads automatically on the first search (about a minute, once).')}
        </p>
        {d.enabled && d.error && <p className="fhint mt-1 pl-[22px] text-signal">Last download failed: {d.error}{d.count ? '. The current directory is still in use.' : ''}</p>}
        <p className="fhint mt-1 pl-[22px]">Data © Overture Maps Foundation and contributors (CDLA-Permissive-2.0, Apache-2.0, CC0). No emails or phone numbers are taken from it: contact details come from each brand’s own website.</p>
      </div>
    </div>
  );
}

const PAID_LIMITS = [
  { key: 'places_monthly_limit', source: 'google_places', label: 'Google Places', free: 'The first 1,000 are free; after that Google charges about US$35 per 1,000.' },
  { key: 'brave_monthly_limit', source: 'brave', label: 'Brave Search', free: 'Brave’s $5 monthly credit covers about 1,000.' },
];

// Hunter, for "Find people" (src/enrich/ on the server): one search per lead, and at most two address checks.
const HUNTER_LIMITS = [
  { key: 'hunter_search_monthly_limit', source: 'hunter_search', label: 'Hunter searches', each: 'One per lead.' },
  { key: 'hunter_verify_monthly_limit', source: 'hunter_verify', label: 'Hunter address checks', each: 'At most two per lead.' },
];

function SourceSettings({ settings, meta, onSaved }) {
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'scraper', onSaved);
  const [blocked, setBlocked] = useState((settings.scraper.blocked_domains || []).join('\n'));
  useEffect(() => { setBlocked((settings.scraper.blocked_domains || []).join('\n')); }, [settings]);
  const onBlockedChange = (text) => {
    setBlocked(text);
    set({ blocked_domains: text.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean) });
  };
  const ready = meta.sources.filter((s) => s.available).length;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card
        title="Where leads come from"
        subtitle="Free sources work without setup, led by the Sydney business directory. Search keys add Google Maps and web search on top."
        actions={<span className="leads-count">{ready} / {meta.sources.length} ready</span>}
      >
        <div className="well">
          {meta.sources.map((s) => (
            <div key={s.key} className="jrow !block !px-4 !py-3.5">
              <div className="flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2.5 text-[13.5px] font-semibold text-cream-100"><Led tone={s.available ? 'done' : 'idle'} /> <span className="truncate">{s.label}</span></span>
                {s.available ? <Badge tone="good">Ready</Badge> : <Badge>Needs {s.needsKey}</Badge>}
              </div>
              {!s.available && KEY_HELP[s.needsKey] && (
                <p className="sub mt-2 pl-[22px]">
                  {KEY_HELP[s.needsKey].steps} <a href={KEY_HELP[s.needsKey].link} target="_blank" rel="noreferrer noopener" className="link">Open</a>
                </p>
              )}
            </div>
          ))}
        </div>
        <DirectoryStatus />
        <p className="fhint mt-3">Keys are read from the server’s environment variables, so they never pass through the browser. Restart the app after adding one.</p>
      </Card>
      <Card
        title="Scraper"
        footer={<SaveBar dirty={dirty} saving={saving} onSave={save} onReset={() => { reset(); setBlocked((settings.scraper.blocked_domains || []).join('\n')); }} />}
      >
        <div className="space-y-5">
          <Field label="Never include these domains" hint="One per line. Brands you already work with, competitors, anyone you shouldn’t contact.">
            <Textarea
              rows={6}
              value={blocked}
              onChange={(e) => onBlockedChange(e.target.value)}
              placeholder={'competitor.com.au\nexistingclient.com'}
            />
          </Field>
          <Toggle checked={form.respect_robots} onChange={(v) => set({ respect_robots: v })} label="Follow robots.txt" hint="Skips pages a site asks crawlers not to read. Slightly fewer emails found." />
          <div className="grid gap-4 sm:grid-cols-2">
            {PAID_LIMITS.map(({ key, source, label, free }) => (
              <Field
                key={key}
                label={`${label}: requests a month`}
                hint={`${(meta.paid_usage?.[source]?.used ?? 0).toLocaleString('en-AU')} used this month. ${free} 0 switches it off.`}
              >
                <Input type="number" min="0" max="100000" value={form[key]} onChange={(e) => set({ [key]: Number(e.target.value) })} />
              </Field>
            ))}
          </div>
          <p className="fhint">Searches stop using a paid source once its limit for the month is used up, and say so in the search log. Months follow Pacific time, as Google bills.</p>
          <p className="fhint">Checking {meta.scraperConcurrency} websites at a time.</p>
          <div className="hairline space-y-4 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flabel !mb-0">Finding people</div>
              {meta.hunterKey ? <Badge tone="good">Hunter key set</Badge> : <Badge>Needs HUNTER_API_KEY</Badge>}
            </div>
            <Toggle
              checked={Boolean(form.hunter_enabled)}
              onChange={(v) => set({ hunter_enabled: v })}
              label="Ask Hunter who works at each business"
              hint={meta.hunterKey
                ? 'On: “Find people” also asks Hunter (hunter.io) for the people at each lead’s business and checks their addresses. An address Hunter gives is only emailed once we’ve seen it on the brand’s own website and Hunter says it’s valid.'
                : 'Add HUNTER_API_KEY in Railway (hunter.io → API) and restart the app. Until then, “Find people” reads each brand’s own website only.'}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              {HUNTER_LIMITS.map(({ key, source, label, each }) => (
                <Field
                  key={key}
                  label={`${label} a month`}
                  hint={`${(meta.paid_usage?.[source]?.used ?? 0).toLocaleString('en-AU')} used this month. ${each} 0 switches it off.`}
                >
                  <Input type="number" min="0" max="100000" value={form[key]} onChange={(e) => set({ [key]: Number(e.target.value) })} />
                </Field>
              ))}
            </div>
            <p className="fhint">Set these to what your Hunter plan includes, so a busy month can’t run up a bill. Months follow Pacific time.</p>
          </div>
        </div>
      </Card>
      <WatchSettings settings={settings} onSaved={onSaved} />
      <PressSettings settings={settings} onSaved={onSaved} />
    </div>
  );
}

// Change tracking (src/watch/ on the server): each saved lead's own website read again about once a month.
function WatchSettings({ settings, onSaved }) {
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'watch', onSaved);
  const { data, error, reload } = useApi('/watch');
  const st = data?.status;
  return (
    <Card
      className="lg:col-span-2"
      title="Website changes"
      subtitle="Each saved lead’s own website is read again about once a month: the homepage, team, about, stockists, careers and news pages. What’s new since the last visit becomes a dated “why now” sign on the lead: a new marketing or brand lead, job ads for marketing or content roles, a new collection, store or website, and news such as a new location. It waits while a search runs."
      footer={<SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />}
    >
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-5">
          <Toggle checked={form.enabled} onChange={(v) => set({ enabled: v })} label="Read saved leads’ websites for changes" hint="Free: only each brand’s own public pages, never social media. Leads that unsubscribed, bounced or ask not to be contacted are left out." />
          <Field label="Read each website every" hint="7 to 90 days. The first visit only notes what’s there; changes show from the second.">
            <div className="flex items-center gap-2">
              <Input type="number" min="7" max="90" value={form.every_days} onChange={(e) => set({ every_days: Number(e.target.value) })} className="!w-24" />
              <span className="sub">days</span>
            </div>
          </Field>
          <ErrorNote error={error} onRetry={reload} />
          {st && (
            <p className="fhint">
              {n(st.watched)} leads watched · {n(st.checked_30d)} read in the last 30 days{st.due ? ` · ${n(st.due)} due now` : ''}
              {st.unreachable ? ` · ${n(st.unreachable)} couldn’t be read last time` : ''} · {n(st.changes_30d)} changes found in the last 30 days.
              {st.last_checked_at ? ` Last read ${timeAgo(st.last_checked_at)}.` : ''}
            </p>
          )}
        </div>
        <div>
          <div className="flabel">Newest changes</div>
          {!data ? !error && <Loading /> : data.recent.length ? (
            <ul>
              {data.recent.map((c) => (
                <li key={c.id} className="hairline flex items-start justify-between gap-3 py-2.5 first:border-t-0 first:shadow-none">
                  <div className="min-w-0">
                    <Link to={`/leads?lead=${c.lead_id}`} className="link text-[13.5px]">{c.company}</Link>
                    <div className="mt-0.5 text-[12.5px] text-cream-500">{c.title}</div>
                  </div>
                  <span className="shrink-0 text-[12.5px] text-cream-500">{c.source === 'press' ? 'Press · ' : ''}{fmtDate(c.seen_at, { time: false })}</span>
                </li>
              ))}
            </ul>
          ) : <p className="sub">None yet. The first visits only note what’s on each site.</p>}
        </div>
      </div>
    </Card>
  );
}

// Trade press job moves (src/watch/press.js): news feeds read every 6 hours for appointments at saved leads.
const FEED_ERROR = {
  not_a_feed: 'this address isn’t a news feed',
  timeout: 'it didn’t answer in time',
  blocked_address: 'that address isn’t on the public internet',
  bad_url: 'that isn’t a web address',
  enotfound: 'that website doesn’t exist',
  host_backoff: 'the site asked us to slow down; it’s tried again next time',
  too_many_redirects: 'it redirects in a loop',
  not_text: 'it didn’t send text',
};
const feedError = (e) => FEED_ERROR[e] || (/^http_\d+$/.test(String(e)) ? `the site answered with an error (${String(e).slice(5)})` : `it couldn’t be read (${e})`);

function PressSettings({ settings, onSaved }) {
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'press', onSaved);
  const [text, setText] = useState((settings.press?.feeds || []).join('\n'));
  useEffect(() => { setText((settings.press?.feeds || []).join('\n')); }, [settings]);
  const { data, error, reload } = useApi('/press');
  const [busy, run] = useAction();
  const [reading, setReading] = useState(false);
  const st = data?.status;
  usePoll(async () => {
    const r = await reload({ quiet: true });
    if (r && !r.status?.running) setReading(false);
  }, 4000, reading || Boolean(st?.running));
  const readNow = () => run('read', async () => {
    await post('/press/read');
    setReading(true);
    await reload({ quiet: true });
  }, { success: 'Reading the feeds now. This takes up to a minute.' });
  const onText = (v) => {
    setText(v);
    set({ feeds: v.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean) });
  };
  return (
    <Card
      className="lg:col-span-2"
      title="Trade press"
      subtitle="News feeds from marketing, media and retail titles are read every 6 hours for job moves, like “Jane Smith joins Zimmermann as marketing director”. A move at one of your saved leads becomes a dated “why now” sign on it. Only headlines and summaries are read, and a name from the press is never used to find an email address."
      footer={<SaveBar dirty={dirty} saving={saving} onSave={save} onReset={() => { reset(); setText((settings.press?.feeds || []).join('\n')); }} />}
    >
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-5">
          <Toggle checked={form.enabled} onChange={(v) => set({ enabled: v })} label="Read the trade press for job moves at your leads" hint="Free: each title’s public news feed." />
          <Field label="News feeds" hint="One address per line, up to 12. Most news sites have one at /feed/.">
            <Textarea rows={6} value={text} onChange={(e) => onText(e.target.value)} placeholder={'https://example.com.au/feed/'} />
          </Field>
          <ErrorNote error={error} onRetry={reload} />
          {st && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="fhint">
                  {st.running || reading ? 'Reading the feeds now…' : st.last_run ? `Last read ${timeAgo(st.last_run)}.` : 'Not read yet.'}
                  {' '}{plural(st.matched_30d, 'move')} at your leads in the last 30 days.
                </p>
                <Button size="sm" onClick={readNow} loading={busy === 'read'} disabled={dirty || !form.enabled || !(form.feeds || []).length || st.running || reading}>Read now</Button>
              </div>
              {st.feeds.length > 0 && (
                <ul className="mt-2">
                  {st.feeds.map((f) => (
                    <li key={f.url} className="hairline py-2 text-[12.5px] first:border-t-0 first:shadow-none">
                      <span className="font-semibold text-cream-100">{f.host}</span>
                      <span className="text-cream-500">
                        {!f.checked_at ? ' · not read yet'
                          : f.ok ? ` · ${plural(f.items, 'item')} · ${plural(f.moves, 'job move')} · ${n(f.matched)} at your leads`
                            : ` · couldn’t be read: ${feedError(f.error)}`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        <div>
          <div className="flabel">Job moves in the press</div>
          {!data ? !error && <Loading /> : st.recent.length ? (
            <ul>
              {st.recent.slice(0, 15).map((m) => (
                <li key={m.id} className="hairline py-2.5 first:border-t-0 first:shadow-none">
                  <div className="text-[13.5px] text-cream-100">{m.name}, {m.title} at {m.company}</div>
                  <div className="mt-0.5 text-[12.5px] text-cream-500">
                    {m.feed}{m.published_at ? ` · ${fmtDate(m.published_at, { time: false })}` : ''}
                    {m.url && <> · <a href={m.url} target="_blank" rel="noreferrer noopener" className="link">Read it</a></>}
                    {' · '}
                    {m.leads.length ? m.leads.map((l, i) => (
                      <span key={l.id}>{i > 0 && ', '}<Link to={`/leads?lead=${l.id}`} className="link">{l.company}</Link></span>
                    )) : 'not one of your leads'}
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="sub">None yet. Moves from the last 30 days show here after the feeds are read.</p>}
        </div>
      </div>
    </Card>
  );
}

const REASON = { unsubscribed: 'Unsubscribed', bounced: 'Bounced', soft_bounced: 'Bounced twice (mailbox full)', not_interested: 'Not interested', complained: 'Called the email spam', manual: 'Added by you', invalid_domain: 'Domain can’t receive mail' };
const REASON_TONE = { unsubscribed: 'queue', bounced: 'err', soft_bounced: 'err', not_interested: 'warn', complained: 'err', manual: 'idle', invalid_domain: 'err' };

function Suppressions() {
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search, 300);
  const { data, error, reload } = useApi(`/suppressions${qs({ search: debounced })}`);
  const [value, setValue] = useState('');
  const [busy, run] = useAction();
  const add = () => run('add', async () => {
    const r = await post('/suppressions', { value });
    setValue('');
    await reload({ quiet: true });
    return r;
  }, { success: (r) => `Added ${r.added}.${r.invalid?.length ? ` Not recognised: ${r.invalid.join(', ')}` : ''}` });
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card
        title="Block addresses"
        subtitle="Emails or whole domains. They’ll never be emailed and are skipped by campaigns."
        footer={<Button variant="primary" disabled={!value.trim()} loading={busy === 'add'} onClick={add}>Add to list</Button>}
      >
        <Textarea rows={6} value={value} onChange={(e) => setValue(e.target.value)} placeholder={'someone@brand.com\nexistingclient.com.au'} aria-label="Emails or domains to block" />
      </Card>
      <Card
        className="min-w-0 lg:col-span-2"
        title="Do-not-contact list"
        subtitle="Filled automatically by unsubscribes, bounces and “not interested” replies."
        actions={data && <span className="leads-count">{data.total}</span>}
      >
        <div className="relative mb-4">
          <IconSearch size={16} className="pointer-events-none absolute left-3.5 top-1/2 z-[2] -translate-y-1/2 text-cream-500" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search emails and domains" className="!pl-10" aria-label="Search the do-not-contact list" />
        </div>
        <ErrorNote error={error} onRetry={reload} />
        {!data ? <Loading /> : data.suppressions.length ? (
          <div className="well max-h-[520px] overflow-y-auto">
            {data.suppressions.map((s) => (
              <div key={s.id} className="jrow !py-3" style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto' }}>
                <Led tone={REASON_TONE[s.reason] || 'idle'} small />
                <div className="min-w-0">
                  <div className="truncate text-[13.5px] font-semibold text-cream-100">{s.email || `@${s.domain}`}</div>
                  <div className="j-date !mt-0.5 !text-left">{REASON[s.reason] || s.reason} · {fmtDate(s.created_at)}</div>
                </div>
                <button
                  type="button"
                  className="kbtn"
                  disabled={busy === `rm${s.id}`}
                  onClick={() => run(`rm${s.id}`, async () => { await del(`/suppressions/${s.id}`); await reload({ quiet: true }); })}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        ) : <p className="sub py-8 text-center">{debounced ? 'Nothing matches that search.' : 'Nobody on the list yet.'}</p>}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Alerts: emails to the owner when something needs them (src/alerts.js on the server)
// ---------------------------------------------------------------------------
const ALERT_STATUS = {
  sent: { tone: 'good', label: 'Emailed' },
  sending: { tone: 'neutral', label: 'Sending' },
  held: { tone: 'neutral', label: 'Held back' },
  not_sent: { tone: 'warn', label: 'Not emailed' },
  failed: { tone: 'bad', label: 'Couldn’t email' },
};

function AlertsSettings({ settings, onSaved }) {
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'alerts', onSaved);
  const { data, error, reload } = useApi('/alerts');
  const [busy, run] = useAction();
  const sendTest = () => run('test', async () => {
    const r = await post('/alerts/test');
    reload({ quiet: true });
    if (r.status !== 'sent') throw new Error(r.note || 'The test alert didn’t go.');
    return r;
  }, { success: (r) => `Test alert sent to ${r.to}.` });
  const recent = data?.recent || [];
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card
        title="Alert emails"
        subtitle={`An email when something needs you: a search failed, sending paused itself, careful mode started, or the booking page can’t reach the calendar. At most one about each every ${data?.repeatHours ?? 12} hours, and ${data?.dailyMax ?? 6} a day.`}
        footer={<SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />}
      >
        <div className="space-y-5">
          <Toggle checked={form.enabled} onChange={(v) => set({ enabled: v })} label="Email me about problems" hint="Plain text, from hello@humanstudios.co. They go to you, never to a lead, and don’t count towards the day’s emails." />
          <Field label="Send them to" hint="Leave empty to send them to hello@ itself.">
            <Input type="email" value={form.email} maxLength={254} placeholder={data?.connected ? 'hello@humanstudios.co' : 'you@example.com'} onChange={(e) => set({ email: e.target.value })} />
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={sendTest} loading={busy === 'test'} disabled={dirty || (data && !data.connected)}>Send a test alert</Button>
            {dirty && <span className="sub">Save first, then send a test.</span>}
            {data && !data.connected && <span className="sub">Connect hello@ in Outreach → Settings first.</span>}
          </div>
        </div>
      </Card>
      <Card title="Recent alerts" subtitle="The last 25, newest first, including any held back.">
        <ErrorNote error={error} onRetry={reload} />
        {!data ? !error && <Loading /> : recent.length ? (
          <ul>
            {recent.map((x) => (
              <li key={x.id} className="hairline flex items-start justify-between gap-3 py-2.5 first:border-t-0 first:shadow-none">
                <div className="min-w-0">
                  <div className="text-[13.5px] text-cream-100">{x.title}</div>
                  <div className="mt-0.5 text-[12.5px] text-cream-500">{timeAgo(x.at)}{x.to ? ` · to ${x.to}` : ''}{x.note ? ` · ${x.note}` : ''}</div>
                </div>
                <Badge tone={ALERT_STATUS[x.status]?.tone || 'neutral'}>{ALERT_STATUS[x.status]?.label || x.status}</Badge>
              </li>
            ))}
          </ul>
        ) : <p className="sub">No alerts yet.</p>}
      </Card>
      <Card title="If the app itself stops" subtitle="A stopped app can’t email you, so GitHub checks it from outside.">
        <p className="sub">
          Every 15 minutes GitHub asks the app’s health check (/healthz). If it doesn’t answer three times in a row, GitHub opens an
          issue called “The app is down” in the repository, and emails whoever watches it. When the app answers again, the issue closes
          by itself. Railway’s dashboard shows why it stopped.
        </p>
      </Card>
    </div>
  );
}

function DisplaySettings() {
  const [theme, setTheme] = useTheme();
  const [reduce, setReduce] = useReducedMotion();
  const [busy, run] = useAction();
  const signOutEverywhere = () => run('everywhere', async () => {
    await post('/auth/logout-everywhere');
    window.dispatchEvent(new Event('hs:unauthorized')); // back to the sign-in page
  });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Appearance" subtitle="Saved in this browser.">
        <div className="space-y-5">
          <Toggle checked={theme !== 'light'} onChange={(v) => setTheme(v ? 'dark' : 'light')} label="Dark panel" hint="Off switches to the light panel. The Dark / Lite switch in the top bar does the same." />
          <Toggle checked={reduce} onChange={setReduce} label="Reduce motion" hint="Stops the fades, slides and moving progress bars. Your device’s own reduced-motion setting is always respected too." />
        </div>
      </Card>
      <Card title="Typeface">
        <p className="sub">
          The panel is set in Helvetica, the typeface humanstudios.co uses. Computers without Helvetica, such as most Windows PCs,
          show Arial, which has the same proportions.
        </p>
      </Card>
      <Card title="Sign-in" subtitle="Each computer or phone stays signed in for 30 days, until it signs out.">
        <p className="sub">
          Sign out everywhere ends every sign-in, on every computer and phone, this one included. Use it if a device is lost or
          someone else may have used it. Changing <code>AUTH_PASSWORD</code> in Railway does the same.
        </p>
        <div className="mt-4">
          <ConfirmButton variant="secondary" confirmText="Sign out every device?" loading={busy === 'everywhere'} onConfirm={signOutEverywhere}>
            Sign out everywhere
          </ConfirmButton>
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Booking: the scheduler on the booking page (src/booking/ on the server)
// ---------------------------------------------------------------------------
const CALL_LOCATIONS = [
  { key: 'meet', label: 'Video call', hint: 'Google Meet link in the invitation' },
  { key: 'phone', label: 'Phone call', hint: 'They leave a number and you call them' },
  { key: 'in_person', label: 'In person', hint: 'At the address below' },
];
const CHECK_HELP = {
  api_disabled: 'Turn on the Google Calendar API in the same Google Cloud project as your OAuth client, wait a minute, then check again.',
  reconnect: 'Connect again to give the app access to the calendar.',
  scope: 'Connect again and tick both calendar permissions on Google’s screen.',
  no_client: 'Add the Google OAuth client in Outreach → Settings first.',
};

function CalendarCard({ setup, onChange }) {
  const [busy, run] = useAction();
  const cal = setup.calendar;
  const check = cal.check;
  const connect = () => run('connect', async () => {
    const r = await post('/booking/calendar/connect');
    window.location.assign(r.url);
  });
  const recheck = () => run('check', async () => {
    const r = await post('/booking/calendar/check', {}, SLOW);
    onChange(r);
    return r;
  }, { success: (r) => (r.calendar.check?.ok ? 'The calendar answered: free times are working.' : 'The calendar still can’t be read.') });
  const disconnect = () => run('disconnect', async () => onChange(await post('/booking/calendar/disconnect')), { success: 'Google Calendar disconnected. The booking page is closed until you connect it again.' });
  const tone = !cal.connected ? 'idle' : check && !check.ok ? 'err' : 'done';
  const text = !cal.connected ? 'Not connected' : check && !check.ok ? 'Can’t read the calendar' : `Connected as ${cal.email}`;
  return (
    <Card
      eyebrow="Google Calendar"
      title="Your calendar"
      subtitle="Free times come from your calendar’s busy times, and each booking goes into it with a Google Meet link. Google emails the invitation."
    >
      <Status tone={tone}>{text}</Status>
      {cal.connected && check && !check.ok && (
        <Callout tone="bad" className="mt-4" title="The booking page shows no free times until this is fixed">
          {check.error} {CHECK_HELP[check.errorKind] || ''}
          {check.errorKind === 'api_disabled' && (
            <a className="link mt-1 inline-flex items-center gap-1" href={cal.apiLibraryUrl} target="_blank" rel="noreferrer">Google Calendar API <IconExternal size={12} /></a>
          )}
        </Callout>
      )}
      {cal.connected && check?.ok && check.unreadable?.length > 0 && (
        <p className="mt-3 text-[12.5px] leading-relaxed text-caution">
          Can’t read {check.unreadable.join(', ')}. Share {check.unreadable.length === 1 ? 'that calendar' : 'those calendars'} with {cal.email} (“See only free/busy” is enough), or remove {check.unreadable.length === 1 ? 'it' : 'them'} below.
        </p>
      )}
      {cal.connected && check?.at && <p className="sub mt-3">Last checked {timeAgo(check.at)}. The app looks again every ten minutes for calls moved, declined or deleted in the calendar.</p>}
      {!cal.connected && (
        <ol className="mt-4 list-decimal space-y-2 pl-5 text-[12.5px] leading-relaxed text-cream-300">
          {!cal.clientConfigured && <li>Add your Google OAuth client in <Link to="/outreach/settings" className="link">Outreach → Settings</Link> (“Gmail — sign in with Google”, steps 2 to 5). The calendar uses the same one.</li>}
          <li>Turn on the <a className="link" href={cal.apiLibraryUrl} target="_blank" rel="noreferrer">Google Calendar API</a> in that Google Cloud project.</li>
          <li>Press Connect and sign in as the account whose calendar takes the calls.</li>
        </ol>
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        {!cal.connected && <Button variant="primary" loading={busy === 'connect'} disabled={!cal.clientConfigured} onClick={connect}>Connect Google Calendar</Button>}
        {cal.connected && <Button loading={busy === 'check'} onClick={recheck}>Check now</Button>}
        {cal.connected && <Button loading={busy === 'connect'} onClick={connect}>Connect again</Button>}
        {cal.connected && <ConfirmButton loading={busy === 'disconnect'} onConfirm={disconnect} confirmText="Disconnect the calendar?">Disconnect</ConfirmButton>}
      </div>
    </Card>
  );
}

function BookingSettings({ settings, onSaved }) {
  const { data: setup, error, reload, setData } = useApi('/booking/setup');
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'booking', onSaved);
  const [busyText, setBusyText] = useState(() => (settings.booking.busy_calendars || []).join('\n'));
  const [params, setParams] = useSearchParams();
  const [returned, setReturned] = useState(null);
  useEffect(() => { setBusyText((settings.booking.busy_calendars || []).join('\n')); }, [settings]);

  // Back from Google's sign-in.
  useEffect(() => {
    const outcome = params.get('calendar');
    if (!outcome) return;
    setReturned(outcome === 'connected'
      ? { tone: 'good', title: 'Google Calendar connected', text: params.get('email') ? `Bookings go into ${params.get('email')}’s calendar.` : 'Bookings go into your calendar.' }
      : { tone: 'bad', title: 'Google Calendar wasn’t connected', text: params.get('message') || 'Something went wrong. Try again.' });
    const next = new URLSearchParams(params);
    ['calendar', 'email', 'message'].forEach((k) => next.delete(k));
    setParams(next, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const setBusyCalendars = (text) => {
    setBusyText(text);
    set({ busy_calendars: text.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean) });
  };
  const toggleLocation = (key) => {
    const has = form.locations.includes(key);
    if (has && form.locations.length === 1) return;
    set({ locations: has ? form.locations.filter((x) => x !== key) : CALL_LOCATIONS.map((l) => l.key).filter((k) => k === key || form.locations.includes(k)) });
  };
  const snippet = setup ? `<div data-hs-booking data-email="hello@humanstudios.co"></div>\n<script src="${setup.widget.scriptUrl}" async crossorigin="anonymous"></script>` : '';
  const footer = <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={() => { reset(); setBusyText((settings.booking.busy_calendars || []).join('\n')); }} />;

  return (
    <>
      {returned && <Callout tone={returned.tone} title={returned.title} className="mb-6" action={<Button size="sm" variant="ghost" onClick={() => setReturned(null)}>Close</Button>}>{returned.text}</Callout>}
      <BookingLimitNote limit={setup?.booking_limit} className="mb-6" action={<Link to="/admin" className="kbtn">See the calls</Link>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card title="The call" subtitle="What people book on the booking page. The page is in the site’s own look, with no booking service’s name or logo on it.">
            <div className="space-y-5">
              <Toggle checked={form.enabled} onChange={(v) => set({ enabled: v })} label="Take bookings" hint="When this is off, the booking page asks people to email hello@humanstudios.co instead." />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name of the call"><Input value={form.title} maxLength={80} onChange={(e) => set({ title: e.target.value })} /></Field>
                <Field label="Length">
                  <Select value={form.duration_minutes} onChange={(e) => set({ duration_minutes: Number(e.target.value) })}>
                    {[15, 20, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} minutes</option>)}
                  </Select>
                </Field>
              </div>
              <Field label="A line about the call" hint="Shown above the calendar, and in the calendar invitation."><Textarea rows={2} maxLength={400} value={form.description} onChange={(e) => set({ description: e.target.value })} /></Field>
              <div>
                <div className="flabel">How you can meet</div>
                <div className="pill-group">
                  {CALL_LOCATIONS.map((l) => <Chip key={l.key} active={form.locations.includes(l.key)} title={l.hint} onClick={() => toggleLocation(l.key)}>{l.label}</Chip>)}
                </div>
                <p className="fhint">People choose one when they book. A video call gets its own Google Meet link.</p>
              </div>
              {form.locations.includes('in_person') && (
                <Field label="Address for meetings in person"><Input value={form.in_person_address} maxLength={200} placeholder="Studio address in Sydney" onChange={(e) => set({ in_person_address: e.target.value })} /></Field>
              )}
            </div>
          </Card>

          <Card title="When people can book" subtitle="Monday to Friday is open, up to a year ahead, except days that have passed, NSW public holidays and days with no time left (all booked, or busy in your calendar). Saturdays and Sundays are closed. Sydney time, like your sending hours." footer={footer}>
            <div className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="First call at"><Input type="time" value={form.start_time} onChange={(e) => set({ start_time: e.target.value })} /></Field>
                <Field label="Calls end by"><Input type="time" value={form.end_time} onChange={(e) => set({ end_time: e.target.value })} /></Field>
                <Field label="Start times every">
                  <Select value={form.slot_minutes} onChange={(e) => set({ slot_minutes: Number(e.target.value) })}>
                    {[15, 20, 30, 60].map((m) => <option key={m} value={m}>{m} minutes</option>)}
                  </Select>
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Gap around other meetings (minutes)" hint="Keeps a break before and after anything in your calendar."><Input type="number" min="0" max="120" value={form.buffer_minutes} onChange={(e) => set({ buffer_minutes: Number(e.target.value) })} /></Field>
              </div>
              <p className="fhint">To keep a day free of calls, put an event on it in Google Calendar and set it to Busy (all-day events are Free unless you change them).</p>
              <Field label="Other calendars to keep free" hint="Their busy times block bookings too: one email address per line. They must be shared with the connected account (free/busy is enough).">
                <Textarea rows={2} value={busyText} placeholder="name@humanstudios.co" onChange={(e) => setBusyCalendars(e.target.value)} />
              </Field>
              <Field label="Booking page address" hint="Where the booking page is on your website. The calendar invitation links here so people can move or cancel their call.">
                <Input value={form.page_url} onChange={(e) => set({ page_url: e.target.value.trim() })} placeholder="https://www.humanstudios.co/pages/book-a-call" />
              </Field>
            </div>
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          <ErrorNote error={error} onRetry={reload} />
          {setup ? <CalendarCard setup={setup} onChange={(r) => setData(r)} /> : !error && <Loading />}
          {setup && (
            <Card eyebrow="On your website" title="The booking page" subtitle="The scheduler is a small script from this app. The page on humanstudios.co loads it with these two lines.">
              <CopyField value={snippet} multiline />
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[12.5px]">
                <a className="link inline-flex items-center gap-1" href={setup.widget.pageUrl} target="_blank" rel="noreferrer">Preview on this app <IconExternal size={12} /></a>
                <a className="link inline-flex items-center gap-1" href={form.page_url} target="_blank" rel="noreferrer">Open the page on the site <IconExternal size={12} /></a>
              </div>
              <div className="mt-4"><div className="flabel">Script address</div><CopyField value={setup.widget.scriptUrl} /></div>
              {!setup.publicBaseUrlSet && (
                <p className="mt-3 text-[12.5px] leading-relaxed text-caution">Set PUBLIC_BASE_URL in Railway to this app’s address, so the script and the Google sign-in always use it.</p>
              )}
              <p className="sub mt-3">It only runs on humanstudios.co and in your Shopify theme editor. Bookings show up in <Link to="/admin" className="link">Admin</Link>.</p>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

export default function Settings() {
  const { tab = 'sending' } = useParams();
  const navigate = useNavigate();
  const { data, error, reload, setData } = useApi('/settings');
  const onSaved = (r) => { if (r) setData(r); else reload({ quiet: true }); };
  const current = TABS.find((t) => t.key === tab) ? tab : 'sending';
  const standalone = ['suppressions', 'display'];
  return (
    <>
      <PageHeader title="Settings" docTitle={`Settings: ${TABS.find((t) => t.key === current).label}`} subtitle="Sending limits, your signature and the safeguards that keep email out of spam. The Gmail connection is in Outreach → Settings." />
      <Tabs className="!mb-6" tabs={TABS} value={current} onChange={(k) => navigate(`/settings/${k}`)} />
      {!standalone.includes(current) && <ErrorNote error={error} onRetry={reload} />}
      {!standalone.includes(current) && data?.meta?.database?.warning && (
        <div className="mb-6"><Callout tone="warn" title="The database connection isn’t private">{data.meta.database.warning}</Callout></div>
      )}
      {current === 'suppressions' && <Suppressions />}
      {current === 'display' && <DisplaySettings />}
      {!standalone.includes(current) && (!data ? !error && <Loading /> : (
        <>
          {current === 'sending' && <SendingSettings settings={data.settings} onSaved={onSaved} />}
          {current === 'sender' && <SenderSettings settings={data.settings} meta={data.meta} onSaved={onSaved} />}
          {current === 'compliance' && <ComplianceSettings settings={data.settings} meta={data.meta} onSaved={onSaved} />}
          {current === 'booking' && <BookingSettings settings={data.settings} onSaved={onSaved} />}
          {current === 'sources' && <SourceSettings settings={data.settings} meta={data.meta} onSaved={onSaved} />}
          {current === 'alerts' && <AlertsSettings settings={data.settings} onSaved={onSaved} />}
        </>
      ))}
    </>
  );
}
