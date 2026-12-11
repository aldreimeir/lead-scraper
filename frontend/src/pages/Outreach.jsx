// The Outreach tab, laid out like RawLeads: Send Emails / Templates / History / Settings.
import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { get } from '../api.js';
import OutreachSend from './outreach/OutreachSend.jsx';
import OutreachTemplates from './outreach/OutreachTemplates.jsx';
import OutreachHistory from './outreach/OutreachHistory.jsx';
import OutreachSettings from './outreach/OutreachSettings.jsx';

const VIEWS = [['send', 'Send Emails'], ['templates', 'Templates'], ['history', 'History'], ['settings', 'Settings']];

export default function Outreach() {
  const { view = 'send' } = useParams();
  const navigate = useNavigate();
  const [smtp, setSmtp] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loadingInit, setLoadingInit] = useState(true);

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
  if (loadingInit) return <div style={{ textAlign: 'center', padding: 40 }}><span className="spin" /></div>;

  return (
    <div>
      <div className="section-head"><h2>Outreach</h2></div>
      <div className="src-tabs" style={{ marginBottom: 24 }}>
        {VIEWS.map(([k, l]) => (
          <button key={k} type="button" className={`src-tab${view === k ? ' active' : ''}`}
            onClick={() => navigate(k === 'send' ? '/outreach' : `/outreach/${k}`)}>{l}</button>
        ))}
      </div>
      {view === 'send' && <OutreachSend smtp={smtp} meta={meta} templates={templates} setTemplates={setTemplates} />}
      {view === 'templates' && <OutreachTemplates templates={templates} setTemplates={setTemplates} meta={meta} />}
      {view === 'history' && <OutreachHistory />}
      {view === 'settings' && <OutreachSettings smtp={smtp} setSmtp={setSmtp} />}
    </div>
  );
}
