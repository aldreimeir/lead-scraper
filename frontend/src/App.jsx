import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { get } from './api.js';
import Layout from './components/Layout.jsx';
import { Loading } from './components/ui.jsx';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import FindLeads from './pages/FindLeads.jsx';
import Leads from './pages/Leads.jsx';
import Outreach from './pages/Outreach.jsx';
import Settings from './pages/Settings.jsx';
import Reputation from './pages/Reputation.jsx';
import Admin from './pages/Admin.jsx';
import { OptionsCtx } from './options.js';

/** Redirect that keeps the query string (Google's sign-in sends ?gmail=… back to the old address). */
function RedirectWithQuery({ to }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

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
          <Route path="outreach/:view?" element={<Outreach />} />
          <Route path="outreach/:view/:id" element={<Outreach />} />
          <Route path="reputation" element={<Reputation />} />
          <Route path="admin" element={<Admin />} />
          {/* Old addresses: campaigns and replies now live in Outreach (RawLeads' layout). */}
          <Route path="campaigns/*" element={<Navigate to="/outreach/history" replace />} />
          <Route path="replies" element={<Navigate to="/outreach/history?status=replied" replace />} />
          <Route path="settings" element={<Navigate to="/settings/sending" replace />} />
          <Route path="settings/email" element={<RedirectWithQuery to="/outreach/settings" />} />
          <Route path="settings/:tab" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </OptionsCtx.Provider>
  );
}
