import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { del, post, put, qs } from '../api.js';
import { useApi, useDebounced, usePoll } from '../hooks.js';
import { PageHeader } from '../components/Layout.jsx';
import {
  Badge, Button, Callout, Card, Chip, ErrorNote, Field, Input, Led, Loading, Select, Status, Tabs, Textarea, Toggle,
  useAction, useReducedMotion, useTheme,
} from '../components/ui.jsx';
import { IconSearch } from '../components/Icons.jsx';
import { linkifyPlain } from './outreach/parts.jsx';
import { fmtDate, n, timeAgo } from '../format.js';

// The email connection lives in Outreach → Settings (RawLeads' layout); /settings/email redirects there.
const TABS = [
  { key: 'sending', label: 'Sending' },
  { key: 'sender', label: 'Sender & signature' },
  { key: 'compliance', label: 'Compliance' },
  { key: 'sources', label: 'Data sources' },
  { key: 'suppressions', label: 'Do not contact' },
  { key: 'display', label: 'Display' },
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
          <Field label="Booking link" hint="Added to every email as a plain line above “Best,”, like “Book a call: https://…”. Email apps turn it into a link, so it’s one tap on a phone. It’s a line rather than a designed button on purpose: buttons need HTML, which moves cold email into Gmail’s Promotions tab. Use the full link, not a shortened one. Leave it empty for no booking line.">
            <Input value={form.booking_url || ''} onChange={(e) => set({ booking_url: e.target.value })} placeholder="https://cal.com/…" inputMode="url" spellCheck={false} />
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
      </div>
    </div>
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
          <p className="fhint">Checking {meta.scraperConcurrency} websites at a time.</p>
        </div>
      </Card>
    </div>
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

function DisplaySettings() {
  const [theme, setTheme] = useTheme();
  const [reduce, setReduce] = useReducedMotion();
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
    </div>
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
      <PageHeader title="Settings" subtitle="Sending limits, your signature and the safeguards that keep email out of spam. The Gmail connection is in Outreach → Settings." />
      <Tabs className="!mb-6" tabs={TABS} value={current} onChange={(k) => navigate(`/settings/${k}`)} />
      {!standalone.includes(current) && <ErrorNote error={error} onRetry={reload} />}
      {current === 'suppressions' && <Suppressions />}
      {current === 'display' && <DisplaySettings />}
      {!standalone.includes(current) && (!data ? !error && <Loading /> : (
        <>
          {current === 'sending' && <SendingSettings settings={data.settings} onSaved={onSaved} />}
          {current === 'sender' && <SenderSettings settings={data.settings} meta={data.meta} onSaved={onSaved} />}
          {current === 'compliance' && <ComplianceSettings settings={data.settings} meta={data.meta} onSaved={onSaved} />}
          {current === 'sources' && <SourceSettings settings={data.settings} meta={data.meta} onSaved={onSaved} />}
        </>
      ))}
    </>
  );
}
