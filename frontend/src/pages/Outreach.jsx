// The Outreach tab, laid out like RawLeads: Send Emails / Templates / History / Settings, plus Cadences
// (sequences of emails and tasks done by hand, with A/B tests).
import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { get } from '../api.js';
import { usePageTitle } from '../hooks.js';
import OutreachSend from './outreach/OutreachSend.jsx';
import OutreachCadences from './outreach/OutreachCadences.jsx';
import OutreachTemplates from './outreach/OutreachTemplates.jsx';
import OutreachHistory from './outreach/OutreachHistory.jsx';
import OutreachSettings from './outreach/OutreachSettings.jsx';

const VIEWS = [['send', 'Send Emails'], ['cadences', 'Cadences'], ['templates', 'Templates'], ['history', 'History'], ['settings', 'Settings']];

export default function Outreach() {
  const { view = 'send', id } = useParams();
  const navigate = useNavigate();
  const [smtp, setSmtp] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loadingInit, setLoadingInit] = useState(true);
  usePageTitle(`Outreach: ${(VIEWS.find(([k]) => k === view) || VIEWS[0])[1]}`);

  useEffect(() => {
    Promise.all([
      get('/outreach/smtp').then(setSmtp),
      get('/outreach/templates').then(setTemplates),
      get('/outreach/meta').then(setMeta),
    ]).catch(() => {}).finally(() => setLoadingInit(false));
  }, []);

  // Coming back from Settings: refresh the connection so Send knows it can send.
  useEffect(() => {
    if (!loadingInit && view === 'send') get('/outreach/smtp').then(setSmtp).catch(() => {});
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!VIEWS.some(([k]) => k === view)) return <Navigate to="/outreach" replace />;
  // Only a cadence has its own page (/outreach/cadences/12).
  if (id && (view !== 'cadences' || !/^\d+$/.test(id))) return <Navigate to={`/outreach/${view}`} replace />;
  if (loadingInit) return <div style={{ textAlign: 'center', padding: 40 }}><span className="spin" /></div>;

  return (
    <div>
      <div className="section-head"><h1>Outreach</h1></div>
      <div className="src-tabs" style={{ marginBottom: 24 }}>
        {VIEWS.map(([k, l]) => (
          <button key={k} type="button" className={`src-tab${view === k ? ' active' : ''}`}
            onClick={() => navigate(k === 'send' ? '/outreach' : `/outreach/${k}`)} aria-current={view === k ? 'page' : undefined}>{l}</button>
        ))}
      </div>
      {view === 'send' && <OutreachSend smtp={smtp} meta={meta} templates={templates} setTemplates={setTemplates} />}
      {view === 'cadences' && <OutreachCadences cadenceId={id} />}
      {view === 'templates' && <OutreachTemplates templates={templates} setTemplates={setTemplates} meta={meta} />}
      {view === 'history' && <OutreachHistory />}
      {view === 'settings' && <OutreachSettings smtp={smtp} setSmtp={setSmtp} />}
    </div>
  );
}
