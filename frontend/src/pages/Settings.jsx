import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { del, post, put, qs } from '../api.js';
import { useApi, useDebounced } from '../hooks.js';
import { PageHeader } from '../components/Layout.jsx';
import EmailSetup from '../components/EmailSetup.jsx';
import {
  Badge, Button, Callout, Card, Chip, Dot, ErrorNote, Field, Input, Loading, Select, Tabs, Textarea, Toggle, useAction,
} from '../components/ui.jsx';
import { IconSearch } from '../components/Icons.jsx';
import { fmtDate } from '../format.js';

const TABS = [
  { key: 'email', label: 'Email connection' },
  { key: 'sending', label: 'Sending' },
  { key: 'sender', label: 'Sender & signature' },
  { key: 'compliance', label: 'Compliance' },
  { key: 'sources', label: 'Data sources' },
  { key: 'suppressions', label: 'Do not contact' },
];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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

function SaveBar({ dirty, saving, onSave, onReset }) {
  return (
    <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
      {dirty && <Button variant="ghost" onClick={onReset}>Discard</Button>}
      <Button variant="primary" disabled={!dirty} loading={saving} onClick={onSave}>Save</Button>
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
      <div className="space-y-6 lg:col-span-2">
        <Card title="When emails go out" subtitle="Real people send during business hours, so campaigns do too: Sydney time, one at a time, never in bursts.">
          <div className="space-y-5">
            <div>
              <div className="label">Days</div>
              <div className="flex flex-wrap gap-2">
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
          </div>
        </Card>

        <Card title="Limits" subtitle="Conservative limits protect humanstudios.co’s reputation. Gmail itself allows far more, but cold email should stay small and steady.">
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Daily limit" hint="Ceiling after warm-up"><Input type="number" min="1" max="500" value={form.daily_cap} onChange={(e) => set({ daily_cap: Number(e.target.value) })} /></Field>
              <Field label="Hourly limit"><Input type="number" min="1" max="100" value={form.hourly_cap} onChange={(e) => set({ hourly_cap: Number(e.target.value) })} /></Field>
              <Field label="Per company per day" hint="Emails to one domain"><Input type="number" min="1" max="20" value={form.per_domain_daily_cap} onChange={(e) => set({ per_domain_daily_cap: Number(e.target.value) })} /></Field>
            </div>
            <Toggle checked={form.warmup_enabled} onChange={(v) => set({ warmup_enabled: v })} label="Warm up gradually" hint="Starts low and adds a few emails per sending day until the daily limit. Keep this on for a new domain or a mailbox that hasn’t sent cold email before." />
            {form.warmup_enabled && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Day 1 limit"><Input type="number" min="1" max="200" value={form.warmup_start_cap} onChange={(e) => set({ warmup_start_cap: Number(e.target.value) })} /></Field>
                <Field label="Add per sending day"><Input type="number" min="0" max="50" value={form.warmup_increment} onChange={(e) => set({ warmup_increment: Number(e.target.value) })} /></Field>
              </div>
            )}
            <Field label="Pause automatically if bounces reach" hint="Measured over the last 7 days, once at least 20 emails have gone out.">
              <Select value={form.bounce_pause_rate} onChange={(e) => set({ bounce_pause_rate: Number(e.target.value) })} className="sm:w-48">
                {[0.03, 0.05, 0.08, 0.1].map((v) => <option key={v} value={v}>{Math.round(v * 100)}%</option>)}
              </Select>
            </Field>
            {form.daily_cap > 60 && <Callout tone="warn" title="That’s a lot of cold email from one mailbox">Above roughly 50 a day, spam complaints and Promotions placement rise quickly. Grow volume with more great leads, not a higher cap.</Callout>}
            <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
          </div>
        </Card>
      </div>
      <div className="space-y-6">
        <Card title="Right now">
          {!status ? <Loading /> : (
            <div className="space-y-3 text-[13.5px]">
              <div className="flex items-center gap-2"><Dot tone={status.paused ? 'warn' : status.connected ? 'good' : 'bad'} /> {status.paused ? 'Paused' : status.connected ? 'Active' : 'Gmail not connected'}</div>
              {status.pausedReason && <p className="text-warn">{status.pausedReason}</p>}
              <div className="flex justify-between"><span className="text-ink-muted">Today</span><span>{status.sentToday} / {status.dailyCap}</span></div>
              <div className="flex justify-between"><span className="text-ink-muted">Warm-up day</span><span>{status.warmupEnabled ? status.warmupDay : 'off'}</span></div>
              <div className="flex justify-between"><span className="text-ink-muted">Window</span><span>{status.windowOpen ? 'Open now' : `Opens ${fmtDate(status.nextWindowOpen)}`}</span></div>
              <Button className="mt-2 w-full" variant={form.paused ? 'gold' : 'secondary'} loading={busy === 'pause'} onClick={togglePause}>{form.paused ? 'Resume all sending' : 'Pause all sending'}</Button>
            </div>
          )}
        </Card>
        <Card title="Safety checks on every email">
          <ul className="space-y-2 text-[13px] leading-relaxed text-ink-soft">
            <li>• Unsubscribes, bounces and “not interested” replies are re-checked right before sending.</li>
            <li>• Email domains are checked for working mail servers before the first email.</li>
            <li>• Emails with unfilled merge tags, placeholders, fake “Re:” subjects or link shorteners are blocked.</li>
            <li>• Sending pauses itself if Gmail access breaks or bounces climb.</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}

function SenderSettings({ settings, meta, onSaved }) {
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'sender', onSaved);
  const { data: gmail } = useApi('/gmail/status');
  const fromName = form.from_name || gmail?.displayName || 'Human Studios';
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Who the email is from" subtitle="A real name gets more replies and is more likely to land in Primary than a brand name alone.">
        <div className="space-y-5">
          <Field label="From name" hint={`Shown in the inbox. Leave empty to use your Gmail name (${gmail?.displayName || 'not connected'}). e.g. “Alex at Human Studios”.`}>
            <Input value={form.from_name} onChange={(e) => set({ from_name: e.target.value })} placeholder={gmail?.displayName || 'Alex at Human Studios'} />
          </Field>
          <Field label="Your first name" hint="Used for {{sender_first_name}} in sign-offs.">
            <Input value={form.first_name} onChange={(e) => set({ first_name: e.target.value })} placeholder="Alex" />
          </Field>
          <Field label="Signature" hint="Plain text. Include the business name and website: the Spam Act requires emails to identify who sent them.">
            <Textarea rows={5} value={form.signature} onChange={(e) => set({ signature: e.target.value })} />
          </Field>
          <Field label="Reply-to (optional)" hint="Leave empty so replies come back to the sending mailbox, where they’re detected automatically.">
            <Input value={form.reply_to} onChange={(e) => set({ reply_to: e.target.value })} placeholder={meta.senderEmail} />
          </Field>
          <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
        </div>
      </Card>
      <Card title="Preview" subtitle="How the end of every email looks.">
        <div className="rounded-lg border border-line bg-white">
          <div className="border-b border-line bg-paper/50 px-4 py-2.5 text-[12.5px]"><span className="text-ink-muted">From </span>{fromName} &lt;{meta.senderEmail}&gt;</div>
          <div className="prose-email px-4 py-4">
            {'…\n\nBest,\n'}{form.first_name || '{{sender_first_name}}'}{'\n\n-- \n'}{form.signature}{'\n\n'}{settings.compliance.opt_out_text}
          </div>
        </div>
      </Card>
    </div>
  );
}

function ComplianceSettings({ settings, meta, onSaved }) {
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'compliance', onSaved);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Opt-out" subtitle="Every email includes a way to opt out. It can’t be switched off.">
        <div className="space-y-5">
          <Field label="Opt-out line" hint="Must mention unsubscribe, opt out, remove or stop. A reply-based line keeps the email personal and link-free.">
            <Textarea rows={2} value={form.opt_out_text} onChange={(e) => set({ opt_out_text: e.target.value })} />
          </Field>
          <Toggle
            checked={form.list_unsubscribe_header}
            onChange={(v) => set({ list_unsubscribe_header: v })}
            label="One-click unsubscribe header (recommended)"
            hint="Lets Gmail and Outlook show an “Unsubscribe” button, so people who aren’t interested click that instead of “Report spam”. Spam reports are what damage a domain."
          />
          {form.list_unsubscribe_header && !meta.httpsOk && <Callout tone="warn">Set PUBLIC_BASE_URL to the app’s https address so the one-click link works. Until then only the email-based unsubscribe is included.</Callout>}
          <Toggle checked={form.skip_no_solicit} onChange={(v) => set({ skip_no_solicit: v })} label="Respect “no unsolicited email” notices" hint="Leads whose website says not to send unsolicited commercial email are never emailed." />
          <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
        </div>
      </Card>
      <Card title="Australia’s Spam Act, in short" subtitle="Applies to every commercial email sent from Australia.">
        <ul className="space-y-3 text-[13.5px] leading-relaxed text-ink-soft">
          <li><span className="font-medium text-ink">Consent.</span> You may email a business address that is published for enquiries, if your message relates to their business role. The app only uses addresses published on the brand’s own website and records where each was found.</li>
          <li><span className="font-medium text-ink">Identify yourself.</span> Every email states who sent it. Keep “Human Studios” and your website in the signature.</li>
          <li><span className="font-medium text-ink">Unsubscribe.</span> Every email has a working opt-out, honoured straight away and permanently (the law allows 5 business days).</li>
          <li><span className="font-medium text-ink">No-solicit notices.</span> Addresses published with a “no unsolicited email” statement don’t count as consent, so those leads are skipped.</li>
        </ul>
        <p className="mt-4 text-xs text-ink-muted">This is a summary, not legal advice. See the ACMA’s guidance on the Spam Act for details.</p>
      </Card>
    </div>
  );
}

const KEY_HELP = {
  GOOGLE_MAPS_API_KEY: { title: 'Google Places', steps: 'In the same Google Cloud project, enable “Places API (New)”, create an API key under APIs & Services → Credentials, restrict it to Places API (New), then add it to your hosting variables.', link: 'https://console.cloud.google.com/apis/library/places.googleapis.com' },
  SERPAPI_KEY: { title: 'SerpAPI', steps: 'Create an account at serpapi.com, copy your API key from the dashboard and add it to your hosting variables. Gives Google Maps and Google web results.', link: 'https://serpapi.com/manage-api-key' },
  BRAVE_SEARCH_API_KEY: { title: 'Brave Search', steps: 'Sign up at api-dashboard.search.brave.com, subscribe to a Search plan, create a key and add it to your hosting variables.', link: 'https://api-dashboard.search.brave.com' },
};

function SourceSettings({ settings, meta, onSaved }) {
  const { form, set, dirty, save, saving, reset } = useSection(settings, 'scraper', onSaved);
  const [blocked, setBlocked] = useState((settings.scraper.blocked_domains || []).join('\n'));
  useEffect(() => { setBlocked((settings.scraper.blocked_domains || []).join('\n')); }, [settings]);
  const onBlockedChange = (text) => {
    setBlocked(text);
    set({ blocked_domains: text.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean) });
  };
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Where leads come from" subtitle="Free sources work without setup. Search keys add Google Maps and web coverage, which finds far more brands.">
        <ul className="divide-y divide-line">
          {meta.sources.map((s) => (
            <li key={s.key} className="py-3">
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2 text-[14px] font-medium"><Dot tone={s.available ? 'good' : 'neutral'} /> {s.label}</span>
                {s.available ? <Badge tone="good">Ready</Badge> : <Badge>Needs {s.needsKey}</Badge>}
              </div>
              {!s.available && KEY_HELP[s.needsKey] && (
                <p className="mt-1.5 pl-4 text-[12.5px] leading-relaxed text-ink-muted">
                  {KEY_HELP[s.needsKey].steps} <a href={KEY_HELP[s.needsKey].link} target="_blank" rel="noreferrer noopener">Open</a>
                </p>
              )}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-ink-muted">Keys are read from the server’s environment variables, so they never pass through the browser. Restart the app after adding one.</p>
      </Card>
      <Card title="Scraper">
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
          <p className="text-xs text-ink-muted">Checking {meta.scraperConcurrency} websites at a time.</p>
          <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={() => { reset(); setBlocked((settings.scraper.blocked_domains || []).join('\n')); }} />
        </div>
      </Card>
    </div>
  );
}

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
  const REASON = { unsubscribed: 'Unsubscribed', bounced: 'Bounced', not_interested: 'Not interested', manual: 'Added by you', invalid_domain: 'Domain can’t receive mail' };
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card title="Block addresses" subtitle="Emails or whole domains. They’ll never be emailed and are skipped by campaigns.">
        <div className="space-y-3">
          <Textarea rows={5} value={value} onChange={(e) => setValue(e.target.value)} placeholder={'someone@brand.com\nexistingclient.com.au'} />
          <Button variant="primary" disabled={!value.trim()} loading={busy === 'add'} onClick={add}>Add to list</Button>
        </div>
      </Card>
      <Card
        className="lg:col-span-2"
        title={`Do-not-contact list${data ? ` (${data.total})` : ''}`}
        subtitle="Filled automatically by unsubscribes, bounces and “not interested” replies."
        bodyClassName="p-0"
      >
        <div className="border-b border-line p-3">
          <div className="relative">
            <IconSearch size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search" className="pl-9" />
          </div>
        </div>
        <ErrorNote error={error} onRetry={reload} />
        {!data ? <Loading /> : data.suppressions.length ? (
          <ul className="max-h-[520px] divide-y divide-line overflow-y-auto scrollbar-thin">
            {data.suppressions.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13.5px]">
                <div className="min-w-0">
                  <div className="truncate font-medium">{s.email || `@${s.domain}`}</div>
                  <div className="text-xs text-ink-muted">{REASON[s.reason] || s.reason} · {fmtDate(s.created_at)}</div>
                </div>
                <button type="button" className="shrink-0 text-xs text-ink-muted hover:text-bad" onClick={() => run(`rm${s.id}`, async () => { await del(`/suppressions/${s.id}`); await reload({ quiet: true }); })}>Remove</button>
              </li>
            ))}
          </ul>
        ) : <p className="px-5 py-8 text-center text-sm text-ink-muted">Nobody on the list yet.</p>}
      </Card>
    </div>
  );
}

export default function Settings() {
  const { tab = 'email' } = useParams();
  const navigate = useNavigate();
  const { data, error, reload, setData } = useApi('/settings');
  const onSaved = (r) => { if (r) setData(r); else reload({ quiet: true }); };
  const current = TABS.find((t) => t.key === tab) ? tab : 'email';
  return (
    <>
      <PageHeader title="Settings" />
      <Tabs className="mb-6" tabs={TABS} value={current} onChange={(k) => navigate(`/settings/${k}`)} />
      <ErrorNote error={error} onRetry={reload} />
      {current === 'email' && <EmailSetup />}
      {current === 'suppressions' && <Suppressions />}
      {!['email', 'suppressions'].includes(current) && (!data ? !error && <Loading /> : (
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
