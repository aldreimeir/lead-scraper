import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { get, post } from '../api.js';
import { usePoll } from '../hooks.js';
import { cx, Led, ThemeSwitch } from './ui.jsx';
import { IconChart, IconSearch, IconUsers, IconSend, IconInbox, IconSettings, IconLogout } from './Icons.jsx';

// The instrument's key row: word keys on desktop, icons on small screens, settings is always a gear.
const NAV = [
  { to: '/', label: 'Overview', icon: IconChart, end: true },
  { to: '/find', label: 'Find', icon: IconSearch, badge: 'job' },
  { to: '/leads', label: 'Leads', icon: IconUsers },
  { to: '/campaigns', label: 'Campaigns', icon: IconSend },
  { to: '/replies', label: 'Replies', icon: IconInbox, badge: 'replies' },
  { to: '/settings', label: 'Settings', icon: IconSettings, settings: true },
];

/** What the sender is doing right now, as an LED tone and a short label. */
export function senderSummary(s) {
  if (!s) return { tone: 'idle', text: 'Checking…' };
  if (!s.connected) return { tone: 'err', text: 'Gmail not connected' };
  if (s.paused) return { tone: 'warn', text: s.pausedReason ? 'Paused automatically' : 'Sending paused' };
  if (s.blockedUntil) return { tone: 'warn', text: 'Gmail daily limit reached' };
  if (!s.windowOpen) return { tone: 'idle', text: 'Outside sending hours' };
  if (s.sentToday >= s.dailyCap) return { tone: 'idle', text: 'Daily limit reached' };
  if (s.dueNow > 0) return { tone: 'run', text: 'Sending' };
  return { tone: 'done', text: 'Ready to send' };
}

function Lamps({ nav }) {
  const job = nav?.activeJob;
  const s = senderSummary(nav?.sender);
  return (
    <div className="lamps">
      <Link to="/find" className="lamp" title={job ? 'A lead search is running' : 'The lead finder is idle'}>
        <Led tone={job ? (job.status === 'queued' ? 'queue' : 'run') : 'idle'} />
        <span className="label">{job ? (job.status === 'queued' ? 'Queued' : 'Finding') : 'Finder idle'}</span>
        {job && <span className="val">{job.qualified}/{job.target_count}</span>}
      </Link>
      <Link to={nav?.sender?.connected ? '/settings/sending' : '/settings/email'} className="lamp" title={s.text}>
        <Led tone={s.tone} />
        <span className="label">{s.text}</span>
        {nav?.sender?.connected && <span className="val">{nav.sender.sentToday}/{nav.sender.dailyCap}</span>}
      </Link>
    </div>
  );
}

export default function Layout({ user, onLogout }) {
  const [nav, setNav] = useState(null);
  const location = useLocation();
  const scroller = useRef(null);
  const refresh = useCallback(async () => setNav(await get('/nav')), []);
  useEffect(() => { refresh().catch(() => {}); }, [refresh, location.pathname]);
  usePoll(refresh, nav?.activeJob ? 4000 : 20000);
  // Only the content area scrolls (the instrument stays put), so a new page starts at its top.
  useEffect(() => { scroller.current?.scrollTo({ top: 0 }); }, [location.pathname]);
  const scrollToId = useCallback((id) => {
    const el = document.getElementById(id);
    const box = scroller.current;
    if (el && box) box.scrollTo({ top: el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 16, behavior: 'smooth' });
  }, []);

  const logout = async () => {
    await post('/auth/logout').catch(() => {});
    onLogout();
  };

  return (
    <div className="layout">
      <div className="chassis">
        <header className="topbar">
          <Link to="/" className="brand-plate no-underline" aria-label="Human Studios Outreach: overview">
            <span className="brand-name">Human<span className="brand-accent">Studios</span></span>
          </Link>
          <nav className="keytray nav-tray" aria-label="Main">
            {NAV.map((item) => {
              const count = item.badge === 'replies' ? nav?.replies : 0;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  title={item.label}
                  className={({ isActive }) => cx('navkey no-underline', item.settings && 'settings', isActive && 'active')}
                >
                  <span className="lbl">{item.label}</span>
                  <span className="ico"><item.icon /></span>
                  {item.badge === 'job' && nav?.activeJob && <span className="key-led" aria-label="Search running" />}
                  {count > 0 && <span className="key-badge o-badge" aria-label={`${count} new`}>{count > 99 ? '99+' : count}</span>}
                </NavLink>
              );
            })}
          </nav>
          <div className="topbar-right">
            <Lamps nav={nav} />
            <ThemeSwitch />
            <span className="user-email-chip" title={`Signed in as ${user}`}>{user}</span>
            <button type="button" className="nav-btn-signout grid place-items-center" onClick={logout} title="Sign out" aria-label="Sign out">
              <IconLogout size={19} />
            </button>
          </div>
        </header>
        <div className="content-area" ref={scroller}>
          <main className="main tab-view" key={location.pathname.split('/')[1]}>
            <Outlet context={{ nav, refreshNav: refresh, scrollToId }} />
          </main>
        </div>
      </div>
    </div>
  );
}

/** Page heading in the instrument style: big title, optional count readout, actions on the right. */
export function PageHeader({ title, subtitle, actions, count, trail }) {
  return (
    <>
      {trail && <div className="trail cap">{trail}</div>}
      <div className="section-head">
        <h2>{title}</h2>
        {count != null && <span className="leads-count !ml-1">{count}</span>}
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {subtitle ? <p className="page-sub">{subtitle}</p> : <div className="h-4" />}
    </>
  );
}
