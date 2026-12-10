import { useCallback, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { get, post } from '../api.js';
import { usePoll } from '../hooks.js';
import { cx, Dot } from './ui.jsx';
import {
  IconHome, IconCompass, IconUsers, IconSend, IconInbox, IconSettings, IconLogout, IconMenu, IconX,
} from './Icons.jsx';

const NAV = [
  { to: '/', label: 'Dashboard', icon: IconHome, end: true },
  { to: '/find', label: 'Find leads', icon: IconCompass, badge: 'jobs' },
  { to: '/leads', label: 'Leads', icon: IconUsers },
  { to: '/campaigns', label: 'Campaigns', icon: IconSend },
  { to: '/replies', label: 'Replies', icon: IconInbox, badge: 'replies' },
  { to: '/settings', label: 'Settings', icon: IconSettings },
];

export function senderSummary(s) {
  if (!s) return { tone: 'neutral', text: 'Checking…' };
  if (!s.connected) return { tone: 'bad', text: 'Gmail not connected' };
  if (s.paused) return { tone: 'warn', text: s.pausedReason ? 'Paused automatically' : 'Sending paused' };
  if (s.blockedUntil) return { tone: 'warn', text: 'Gmail daily limit reached' };
  if (!s.windowOpen) return { tone: 'neutral', text: 'Outside sending hours' };
  if (s.sentToday >= s.dailyCap) return { tone: 'neutral', text: 'Daily limit reached' };
  if (s.dueNow > 0) return { tone: 'good', text: 'Sending', pulse: true };
  return { tone: 'good', text: 'Ready to send' };
}

export default function Layout({ user, onLogout }) {
  const [nav, setNav] = useState(null);
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const refresh = useCallback(async () => setNav(await get('/nav')), []);
  useEffect(() => { refresh().catch(() => {}); }, [refresh, location.pathname]);
  usePoll(refresh, 20000);
  useEffect(() => { setOpen(false); }, [location.pathname]);
  const status = senderSummary(nav?.sender);

  const logout = async () => {
    await post('/auth/logout').catch(() => {});
    onLogout();
  };

  const sidebar = (
    <div className="flex h-full flex-col bg-night text-night-text">
      <div className="px-6 pb-6 pt-7">
        <div className="font-serif text-[15px] tracking-brand text-white">HUMAN STUDIOS</div>
        <div className="mt-1.5 text-[11px] uppercase tracking-[0.22em] text-night-muted">Outreach · Sydney</div>
      </div>
      <nav className="flex-1 space-y-0.5 px-3">
        {NAV.map((item) => {
          const count = item.badge ? nav?.[item.badge] : 0;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => cx(
                'flex items-center gap-3 rounded-md px-3 py-2.5 text-[14px] no-underline transition hover:no-underline',
                isActive ? 'bg-night-soft text-white' : 'text-night-text/80 hover:bg-night-soft/60 hover:text-white',
              )}
            >
              <item.icon size={18} className="shrink-0 opacity-90" />
              <span className="flex-1">{item.label}</span>
              {count > 0 && (
                <span className={cx('rounded-full px-1.5 text-[11px] font-semibold', item.badge === 'jobs' ? 'bg-night-line text-night-text' : 'bg-gold text-white')}>
                  {item.badge === 'jobs' ? 'running' : count}
                </span>
              )}
            </NavLink>
          );
        })}
      </nav>
      <div className="m-3 rounded-lg border border-night-line bg-night-soft/70 px-4 py-3">
        <div className="flex items-center gap-2 text-[13px] text-white">
          <Dot tone={status.tone} pulse={status.pulse} />
          {status.text}
        </div>
        {nav?.sender?.connected && (
          <div className="mt-1.5 text-[12px] text-night-muted">
            {nav.sender.sentToday} of {nav.sender.dailyCap} sent today
          </div>
        )}
        <NavLink to="/settings/sending" className="mt-1 block text-[12px] text-gold no-underline hover:underline">Sending settings</NavLink>
      </div>
      <div className="flex items-center justify-between border-t border-night-line px-5 py-3.5 text-[12px] text-night-muted">
        <span className="truncate">Signed in as {user}</span>
        <button type="button" onClick={logout} className="flex items-center gap-1.5 rounded px-1.5 py-1 hover:bg-night-soft hover:text-white" title="Sign out">
          <IconLogout size={15} /> Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen lg:pl-64">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 lg:block">{sidebar}</aside>
      {/* Mobile top bar */}
      <div className="sticky top-0 z-30 flex items-center justify-between bg-night px-4 py-3 lg:hidden">
        <span className="font-serif text-[14px] tracking-brand text-white">HUMAN STUDIOS</span>
        <button type="button" onClick={() => setOpen(true)} className="rounded p-1.5 text-white" aria-label="Open menu"><IconMenu size={22} /></button>
      </div>
      {open && (
        <div className="fixed inset-0 z-40 bg-night/50 lg:hidden" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="animate-slide relative h-full w-72">
            {sidebar}
            <button type="button" onClick={() => setOpen(false)} className="absolute right-3 top-6 rounded p-1 text-night-muted hover:text-white" aria-label="Close menu"><IconX /></button>
          </div>
        </div>
      )}
      <main className="mx-auto max-w-[1280px] px-4 pb-16 pt-6 sm:px-8 lg:pt-10">
        <Outlet context={{ nav, refreshNav: refresh }} />
      </main>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, eyebrow }) {
  return (
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow && <div className="eyebrow mb-2">{eyebrow}</div>}
        <h1 className="text-[34px] leading-tight sm:text-[38px]">{title}</h1>
        {subtitle && <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-ink-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
