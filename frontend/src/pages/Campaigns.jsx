import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { post } from '../api.js';
import { useApi } from '../hooks.js';
import { PageHeader } from '../components/Layout.jsx';
import {
  Badge, Button, Callout, Empty, ErrorNote, Field, Input, Loading, Modal, Progress, StatusBadge, useAction, cx,
} from '../components/ui.jsx';
import { IconPlus } from '../components/Icons.jsx';
import { fmtDate, n } from '../format.js';

const BLANK_STEPS = [{
  subject: '',
  body_text: 'Hi {{first_name|there}},\n\n\n\nBest,\n{{sender_first_name|The Human Studios team}}',
}];

function NewCampaignModal({ open, onClose }) {
  const { data } = useApi(open ? '/templates' : null);
  const [template, setTemplate] = useState('brands');
  const [name, setName] = useState('');
  const [busy, run] = useAction();
  const navigate = useNavigate();
  const templates = data?.templates || [];
  const chosen = templates.find((t) => t.key === template);
  const create = () => run('create', async () => {
    const body = template === 'blank'
      ? { name: name || 'Untitled campaign', steps: BLANK_STEPS }
      : { template, name: name || chosen?.name };
    const r = await post('/campaigns', body);
    navigate(`/campaigns/${r.campaign.id}`);
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="New campaign"
      subtitle="Start from a sequence written for Sydney luxury brands. Every word can be edited."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy === 'create'} onClick={create}>Create campaign</Button></>}
    >
      {!data ? <Loading /> : (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2">
            {[...templates, { key: 'blank', name: 'Start from scratch', description: 'One empty email. Add follow-ups as you go.', steps: BLANK_STEPS }].map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setTemplate(t.key)}
                className={cx('rounded-lg border p-4 text-left transition', template === t.key ? 'border-ink ring-1 ring-ink' : 'border-line-strong hover:border-ink-faint')}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{t.name}</span>
                  <Badge>{t.steps.length} email{t.steps.length === 1 ? '' : 's'}</Badge>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-ink-muted">{t.description}</p>
                {t.steps[0]?.subject && <p className="mt-2 truncate text-xs text-ink-soft">Subject: {t.steps[0].subject}</p>}
              </button>
            ))}
          </div>
          <Field label="Campaign name" hint="Only you see this.">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={chosen?.name || 'e.g. Paddington fashion labels, March'} />
          </Field>
        </div>
      )}
    </Modal>
  );
}

export default function Campaigns() {
  const { data, error, reload } = useApi('/campaigns');
  const [open, setOpen] = useState(false);
  const campaigns = data?.campaigns || [];
  return (
    <>
      <PageHeader
        title="Campaigns"
        subtitle="Short plain-text sequences sent from your Gmail, one at a time, inside Sydney business hours. Follow-ups reply in the same thread and stop the moment someone replies."
        actions={<Button variant="primary" onClick={() => setOpen(true)}><IconPlus size={16} /> New campaign</Button>}
      />
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {data && !campaigns.length && (
        <div className="card">
          <Empty title="No campaigns yet" action={<Button variant="primary" onClick={() => setOpen(true)}>Create your first campaign</Button>}>
            Pick a template for brands, stockists or civic institutions, add leads, send yourself a test, then start.
          </Empty>
        </div>
      )}
      {campaigns.some((c) => c.format === 'html') && (
        <Callout tone="gold" className="mb-4" title="Designed emails go to Promotions more often">
          Campaigns using the designed (HTML) format look like marketing mail to Gmail. Plain text reads like a personal email and is far more likely to land in Primary.
        </Callout>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {campaigns.map((c) => {
          const s = c.stats || {};
          return (
            <Link key={c.id} to={`/campaigns/${c.id}`} className="card block p-5 text-ink no-underline transition hover:border-ink-faint hover:no-underline">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="truncate text-xl">{c.name}</h2>
                  <div className="mt-1 text-xs text-ink-muted">Created {fmtDate(c.created_at, { time: false })}{c.started_at ? ` · started ${fmtDate(c.started_at, { time: false })}` : ''}</div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Badge tone={c.format === 'html' ? 'warn' : 'neutral'}>{c.format === 'html' ? 'Designed' : 'Plain text'}</Badge>
                  <StatusBadge status={c.status} />
                </div>
              </div>
              {c.paused_reason && <p className="mt-2 text-xs text-warn">{c.paused_reason}</p>}
              <div className="mt-5">
                <div className="mb-1.5 flex justify-between text-xs text-ink-muted"><span>{n(s.contacted)} of {n(s.leads)} contacted</span><span>{n(s.sent)} emails sent</span></div>
                <Progress value={s.contacted || 0} max={s.leads || 0} tone="gold" />
              </div>
              <div className="mt-4 grid grid-cols-4 gap-2 text-center">
                {[['Replied', s.replied, 'text-good'], ['In sequence', (s.pending || 0) + (s.in_progress || 0), ''], ['Bounced', s.bounced, s.bounced ? 'text-bad' : ''], ['Opted out', s.unsubscribed, '']].map(([label, v, tone]) => (
                  <div key={label} className="rounded-md bg-paper/70 px-2 py-2">
                    <div className={cx('font-serif text-xl', tone)}>{n(v || 0)}</div>
                    <div className="text-[11px] text-ink-muted">{label}</div>
                  </div>
                ))}
              </div>
            </Link>
          );
        })}
      </div>
      <NewCampaignModal open={open} onClose={() => setOpen(false)} />
    </>
  );
}
