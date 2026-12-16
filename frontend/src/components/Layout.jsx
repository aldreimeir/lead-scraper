import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { get, post } from '../api.js';
import { usePageTitle, usePoll } from '../hooks.js';
import { cx, ThemeSwitch } from './ui.jsx';
import { IconChart, IconGrid, IconSearch, IconUsers, IconSend, IconShield, IconSettings, IconLogout } from './Icons.jsx';
import ReputationAlert from './ReputationAlert.jsx';

// The nav row: words on desktop, icons on small screens, settings is always a gear.
const NAV = [
  { to: '/', label: 'Overview', icon: IconChart, end: true },
  { to: '/find', label: 'Find', icon: IconSearch, badge: 'job' },
  { to: '/leads', label: 'Leads', icon: IconUsers },
  { to: '/outreach', label: 'Outreach', icon: IconSend }, // RawLeads' paper plane
  { to: '/reputation', label: 'Reputation', icon: IconShield, badge: 'reputation' },
  { to: '/admin', label: 'Admin', icon: IconGrid }, // leads to booked calls, in one place
  { to: '/settings', label: 'Settings', icon: IconSettings, settings: true },
];

/** What the sender is doing right now, as an LED tone and a short label. */
export function senderSummary(s) {
  if (!s) return { tone: 'idle', text: 'Checking…' };
  if (!s.connected) return { tone: 'err', text: 'Gmail not connected' };
  if (s.paused) return { tone: 'warn', text: s.pausedReason ? 'Paused automatically' : 'Sending paused' };
  if (s.authHold) return { tone: 'warn', text: 'On hold: domain setup' };
  if (s.blockedUntil) return { tone: 'warn', text: 'Gmail daily limit reached' };
  if (s.dayOff) return { tone: 'idle', text: 'No sending today' };
  if (!s.windowOpen) return { tone: 'idle', text: 'Outside sending hours' };
  if (s.sentToday >= s.dailyCap) return { tone: 'idle', text: 'Daily limit reached' };
  if (s.careful?.on) return { tone: 'warn', text: 'Careful mode' };
  if (s.dueNow > 0) return { tone: 'run', text: 'Sending' };
  return { tone: 'done', text: 'Ready to send' };
}

export default function Layout({ user, onLogout }) {
  const [nav, setNav] = useState(null);
  const location = useLocation();
  const scroller = useRef(null);
  const refresh = useCallback(async () => setNav(await get('/nav')), []);
  useEffect(() => { refresh().catch(() => {}); }, [refresh, location.pathname]);
  usePoll(refresh, nav?.activeJob ? 4000 : 20000);
  // Only the content area scrolls (the top bar stays put), so a new page starts at its top.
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
            <span className="brand-name">human studios</span>
          </Link>
          <nav className="keytray nav-tray" aria-label="Main">
            {NAV.map((item) => {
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
                  {item.badge === 'reputation' && nav?.sender?.careful?.on && <span className="key-led warn" aria-label="Careful mode is on" />}
                </NavLink>
              );
            })}
          </nav>
          <div className="topbar-right">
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
          <ReputationAlert alert={nav?.reputationAlert} onDone={refresh} />
        </div>
      </div>
    </div>
  );
}

/** Page heading: big title, optional count, actions on the right. */
/** A page's title (its one h1, which also names the browser tab; docTitle overrides the tab's, e.g. "Settings: Booking"). */
export function PageHeader({ title, subtitle, actions, count, trail, docTitle }) {
  usePageTitle(docTitle ?? (typeof title === 'string' ? title : undefined));
  return (
    <>
      {trail && <div className="trail cap">{trail}</div>}
      <div className="section-head">
        <h1>{title}</h1>
        {count != null && <span className="leads-count !ml-1">{count}</span>}
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {subtitle ? <p className="page-sub">{subtitle}</p> : <div className="h-4" />}
    </>
  );
}
