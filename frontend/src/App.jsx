import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { get } from './api.js';
import Layout from './components/Layout.jsx';
import { Loading } from './components/ui.jsx';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import FindLeads from './pages/FindLeads.jsx';
import Leads from './pages/Leads.jsx';
import Campaigns from './pages/Campaigns.jsx';
import CampaignEditor from './pages/CampaignEditor.jsx';
import Replies from './pages/Replies.jsx';
import Settings from './pages/Settings.jsx';
import { OptionsCtx } from './options.js';

export default function App() {
  const [auth, setAuth] = useState({ loading: true, user: null, configured: true });
  const [options, setOptions] = useState(null);

  useEffect(() => {
    get('/auth/me')
      .then((r) => setAuth({ loading: false, user: r.user, configured: r.authConfigured }))
      .catch(() => setAuth({ loading: false, user: null, configured: true }));
    const onUnauthorized = () => setAuth((a) => ({ ...a, user: null }));
    window.addEventListener('hs:unauthorized', onUnauthorized);
    return () => window.removeEventListener('hs:unauthorized', onUnauthorized);
  }, []);

  useEffect(() => {
    if (auth.user) get('/scrape/options').then(setOptions).catch(() => {});
  }, [auth.user]);

  if (auth.loading) return <div className="auth-wrap"><Loading label="Starting up…" /></div>;
  if (!auth.user) return <Login configured={auth.configured} onLogin={(user) => setAuth({ loading: false, user, configured: true })} />;

  return (
    <OptionsCtx.Provider value={options}>
      <Routes>
        <Route element={<Layout user={auth.user} onLogout={() => setAuth((a) => ({ ...a, user: null }))} />}>
          <Route index element={<Dashboard />} />
          <Route path="find" element={<FindLeads />} />
          <Route path="leads" element={<Leads />} />
          <Route path="campaigns" element={<Campaigns />} />
          <Route path="campaigns/:id" element={<CampaignEditor />} />
          <Route path="replies" element={<Replies />} />
          <Route path="settings" element={<Navigate to="/settings/email" replace />} />
          <Route path="settings/:tab" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </OptionsCtx.Provider>
  );
}
