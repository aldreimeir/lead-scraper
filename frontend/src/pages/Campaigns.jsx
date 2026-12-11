import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { post } from '../api.js';
import { useApi } from '../hooks.js';
import { PageHeader } from '../components/Layout.jsx';
import {
  Badge, Button, Callout, Empty, ErrorNote, Field, Input, Loading, Modal, Progress, Status, useAction, cx,
} from '../components/ui.jsx';
import { IconPlus, IconSend } from '../components/Icons.jsx';
import { fmtDate, n } from '../format.js';

const BLANK_STEPS = [{
  subject: '',
  body_text: 'Hi {{first_name|there}},\n\n\n\nBest,\n{{sender_first_name|The Human Studios team}}',
}];

const TONE = { active: 'run', paused: 'warn', draft: 'idle', completed: 'done' };
const LABEL = { active: 'Sending', paused: 'Paused', draft: 'Draft', completed: 'Finished' };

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
      subtitle="Start from a plain-text sequence written for Sydney luxury brands. Every word can be edited."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy === 'create'} onClick={create}>Create campaign</Button></>}
    >
      {!data ? <Loading /> : (
        <div className="space-y-6">
          <div className="grid gap-3 sm:grid-cols-2">
            {[...templates, { key: 'blank', name: 'Start from scratch', description: 'One empty email. Add follow-ups as you go.', steps: BLANK_STEPS }].map((t) => (
              <button key={t.key} type="button" aria-pressed={template === t.key} onClick={() => setTemplate(t.key)} className={cx('opt-key', template === t.key && 'active')}>
                <span className="k-label justify-between">
                  <span className="flex items-center gap-2"><span className="k-lamp" />{t.name}</span>
                  <span className="tag tag-gray">{t.steps.length} email{t.steps.length === 1 ? '' : 's'}</span>
                </span>
                <span className="k-hint">{t.description}</span>
                {t.steps[0]?.subject && <span className="k-hint truncate">Subject: {t.steps[0].subject}</span>}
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
  const navigate = useNavigate();
  const campaigns = data?.campaigns || [];
  return (
    <>
      <PageHeader
        title="Campaigns"
        count={data ? campaigns.length : undefined}
        subtitle="Short plain-text sequences sent from your Gmail, one at a time, inside Sydney business hours. Follow-ups reply in the same thread and stop the moment someone replies."
        actions={<Button variant="primary" onClick={() => setOpen(true)}><IconPlus size={15} /> New campaign</Button>}
      />
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {campaigns.some((c) => c.format === 'html') && (
        <Callout tone="warn" className="mb-5" title="Designed emails go to Promotions more often">
          Campaigns using the designed (HTML) format look like marketing mail to Gmail. Plain text reads like a personal email and is far more likely to land in Primary.
        </Callout>
      )}
      {data && !campaigns.length && (
        <div className="well">
          <Empty icon={<IconSend size={22} />} title="No campaigns yet" action={<Button variant="primary" onClick={() => setOpen(true)}>Create your first campaign</Button>}>
            Pick a template for brands, stockists or civic institutions, add leads, send yourself a test, then start.
          </Empty>
        </div>
      )}
      {campaigns.length > 0 && (
        <div className="well">
          <div className="table-scroll">
            <table className="min-w-[900px]">
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Status</th>
                  <th>Progress</th>
                  <th className="!text-right">Sent</th>
                  <th className="!text-right">Replied</th>
                  <th className="!text-right">In sequence</th>
                  <th className="!text-right">Bounced</th>
                  <th className="!text-right">Opted out</th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map((c) => {
                  const s = c.stats || {};
                  return (
                    <tr key={c.id} className="clickable" onClick={() => navigate(`/campaigns/${c.id}`)}>
                      <td className="max-w-[340px]">
                        <div className="flex items-center gap-2">
                          <Link to={`/campaigns/${c.id}`} className="td-main truncate no-underline" onClick={(e) => e.stopPropagation()}>{c.name}</Link>
                          {c.format === 'html' ? <Badge tone="warn">Designed</Badge> : <Badge>Plain text</Badge>}
                        </div>
                        <div className="td-sub">Created {fmtDate(c.created_at, { time: false })}{c.started_at ? ` · started ${fmtDate(c.started_at, { time: false })}` : ''}</div>
                        {c.paused_reason && <div className="mt-1 text-[11.5px] text-caution">{c.paused_reason}</div>}
                      </td>
                      <td><Status tone={TONE[c.status]}>{LABEL[c.status] || c.status}</Status></td>
                      <td className="min-w-[170px]">
                        <div className="j-date mb-1.5"><span className="num text-cream-100">{n(s.contacted || 0)}</span> of {n(s.leads || 0)} contacted</div>
                        <Progress value={s.contacted || 0} max={s.leads || 0} tone={c.status === 'active' ? undefined : 'neutral'} />
                      </td>
                      <td className="num text-right">{n(s.sent || 0)}</td>
                      <td className="num text-right"><span className={s.replied ? 'lit font-bold' : ''}>{n(s.replied || 0)}</span></td>
                      <td className="num text-right">{n((s.pending || 0) + (s.in_progress || 0))}</td>
                      <td className="num text-right"><span className={s.bounced ? 'text-danger' : ''}>{n(s.bounced || 0)}</span></td>
                      <td className="num text-right">{n(s.unsubscribed || 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <NewCampaignModal open={open} onClose={() => setOpen(false)} />
    </>
  );
}
