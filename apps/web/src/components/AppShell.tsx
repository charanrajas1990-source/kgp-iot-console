import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { can, formatDateTime, formatTime, zoneLabel, type AlertsPage, type DiscoveredDto, type Me } from '@kgp/shared';
import { api } from '../lib/api.ts';
import { useAuth, useMe } from '../lib/auth.tsx';
import { useOrg } from '../lib/org.ts';
import { live, useLive, useNow } from '../lib/live.ts';
import { useOffline } from '../lib/offline.ts';
import { dismissIosHint, iosHintDismissed, isInstalled, isIos } from '../lib/install.ts';
import { applyUpdate, onUpdateReady, updateReady } from '../lib/sw-register.ts';
import { t, type StringKey } from '../lib/strings.ts';
import { applyTheme, effectiveTheme, saveTheme, storedTheme, type ThemeChoice } from '../lib/theme.ts';
import { Bell } from './Bell.tsx';
import { Icon } from './Icon.tsx';
import { LogoMark } from './Logo.tsx';

interface NavItem { to: string; label: string; end?: boolean; count?: number; countWord?: string }

const NAV_ICON: Record<string, string> = {
  '/': 'overview', '/map': 'map', '/alerts': 'bell', '/analytics': 'chart', '/reports': 'report', '/billing': 'bill', '/manage/devices': 'device',
  '/schedules': 'calendar', '/automation': 'bolt', '/settings/intervals': 'clock', '/approvals': 'tick', '/updates': 'download', '/manage/discovered': 'radar', '/manage/sites': 'pin',
  '/manage/users': 'people', '/manage/audit': 'book', '/manage/messages': 'message', '/settings': 'gear', '/roles': 'shield', '/profile': 'person', '/install': 'phone',
};
/** The menu in groups, so a page is found by what it is for. */
const GROUPS: { title: StringKey; to: string[] }[] = [
  { title: 'navGroupRun', to: ['/schedules', '/automation', '/settings/intervals'] },
  { title: 'navGroupManage', to: ['/approvals', '/updates', '/manage/discovered', '/manage/sites'] },
  { title: 'navGroupRecords', to: ['/manage/audit', '/manage/messages'] },
  { title: 'navGroupAdmin', to: ['/manage/users', '/settings'] },
  { title: 'navGroupConsole', to: ['/roles', '/profile', '/install'] },
];

/** The screens this person may open. Hidden features and screens their role cannot use are not listed. */
function navItems(me: Me, discoveredNew: number, activeAlerts: number): { main: NavItem[]; admin: NavItem[] } {
  const f = me.features;
  const main: NavItem[] = [{ to: '/', label: t('navOverview'), end: true }, { to: '/map', label: t('navMap') }];
  const admin: NavItem[] = [];
  if (f.alerts) main.push({ to: '/alerts', label: t('navAlerts'), ...(activeAlerts ? { count: activeAlerts, countWord: 'active' } : {}) });
  if (f.analytics) main.push({ to: '/analytics', label: t('navAnalytics') });
  if (f.reports) main.push({ to: '/reports', label: t('navReports') });
  if (f.billing && me.role !== 'Vendor') main.push({ to: '/billing', label: t('navBilling') });
  if (f.deviceManagement && can(me, 'manageDevices')) main.push({ to: '/manage/devices', label: t('navDevices') });
  if (f.schedules) admin.push({ to: '/schedules', label: t('navSchedules') });
  if (f.automation && can(me, 'viewAutomation')) admin.push({ to: '/automation', label: t('navAutomation') });
  if (f.intervals && can(me, 'manageSettings')) admin.push({ to: '/settings/intervals', label: t('navIntervals') });
  if (f.approvals && can(me, 'manageUsers')) admin.push({ to: '/approvals', label: t('navApprovals') });
  if (f.ota && can(me, 'ota')) admin.push({ to: '/updates', label: t('navUpdates') });
  if (f.discovered && can(me, 'manageDevices')) admin.push({ to: '/manage/discovered', label: t('navDiscovered'), ...(discoveredNew ? { count: discoveredNew } : {}) });
  if (f.sites && can(me, 'manageSettings') && me.siteIds === '*') admin.push({ to: '/manage/sites', label: t('navSites') });
  if (f.users && can(me, 'manageUsers') && (me.role === 'Vendor' ? Boolean(me.vendor) : me.siteIds === '*')) admin.push({ to: '/manage/users', label: t('navUsersRoles') });
  if (f.auditScreen && can(me, 'viewAudit')) admin.push({ to: '/manage/audit', label: t('navAudit') });
  if (f.liveMessages && can(me, 'viewLiveMessages')) admin.push({ to: '/manage/messages', label: t('navMessages') });
  if (f.settings && can(me, 'manageSettings') && me.siteIds === '*') admin.push({ to: '/settings', label: t('navSettings'), end: true });
  // Who manages users finds the roles on that page.
  if (!admin.some((i) => i.to === '/manage/users')) admin.push({ to: '/roles', label: t('navRoles') });
  admin.push({ to: '/profile', label: t('navProfile') });
  return { main, admin };
}

function NavLinks({ items, onPick, icons }: { items: NavItem[]; onPick?: () => void; icons?: boolean }) {
  return (
    <>
      {items.map((i) => (
        <NavLink key={i.to} to={i.to} end={i.end ?? false} onClick={onPick}>
          {icons && <Icon name={NAV_ICON[i.to] ?? 'list'} size={20} />}
          {i.label}
          {i.count ? <span className="count" aria-label={`, ${i.count} ${i.countWord ?? 'new'}`}>{i.count}</span> : null}
        </NavLink>
      ))}
    </>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const me = useMe();
  useOrg(); // a new name, logo or time zone shows at once
  const { logout } = useAuth();
  const l = useLive();
  const { offline, savedAt } = useOffline();
  const [update, setUpdate] = useState(updateReady());
  useEffect(() => onUpdateReady(() => setUpdate(true)), []);
  const [iosHint, setIosHint] = useState(() => isIos() && !isInstalled() && !iosHintDismissed());
  const now = useNow(1000);
  const [theme, setTheme] = useState<ThemeChoice>(storedTheme());
  const [menuOpen, setMenuOpen] = useState(false);
  const [discoveredNew, setDiscoveredNew] = useState(0);
  const location = useLocation();
  useEffect(() => { setMenuOpen(false); }, [location.pathname]);

  // Admins see how many unknown topics are waiting. Checked every minute.
  const watchDiscovered = me.features.discovered && can(me, 'manageDevices');
  useEffect(() => {
    if (!watchDiscovered) return;
    let alive = true;
    const load = () => api<{ discovered: DiscoveredDto[] }>('GET', '/manage/discovered')
      .then((r) => { if (alive) setDiscoveredNew(r.discovered.filter((d) => d.status === 'new').length); })
      .catch(() => undefined);
    void load();
    const id = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [watchDiscovered, location.pathname]);
  // Active alerts in this person's sites, for the badge. Reloads when an alert starts or ends.
  const [activeAlerts, setActiveAlerts] = useState(0);
  useEffect(() => {
    if (!me.features.alerts) return;
    let alive = true;
    api<AlertsPage>('GET', '/alerts?status=active&pageSize=1').then((r) => { if (alive) setActiveAlerts(r.counts.active); }).catch(() => undefined);
    return () => { alive = false; };
  }, [me.features.alerts, l.alertTick, location.pathname]);
  const nav = navItems(me, discoveredNew, activeAlerts);
  const adminCount = nav.admin.reduce((n, i) => n + (i.count ?? 0), 0);

  useEffect(() => { live.start(); }, []);
  useEffect(() => {
    applyTheme(theme);
    if (theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const fn = () => applyTheme('system');
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, [theme]);

  const isDark = effectiveTheme(theme) === 'dark';
  const toggleTheme = () => { const next = isDark ? 'light' : 'dark'; saveTheme(next); setTheme(next); };

  return (
    <div className="shell">
      <a className="skip-link" href="#main">{t('skip')}</a>
      <header className="topbar">
        <Link to="/" className="brand" aria-label={`${t('appName')} ${t('appSub')}, ${t('navOverview')}`}>
          <LogoMark size={42} />
          <span className="brand-name">{t('appName')}<small>{t('appSub')}</small></span>
        </Link>
        <nav className="nav" aria-label={t('navMain')}>
          <NavLinks icons items={nav.main} />
        </nav>
        <div className="topbar-right">
          <span className={`live-pill is-${l.status}`} role="status"><i aria-hidden />{t(l.status === 'open' ? 'liveOn' : l.status === 'lost' ? 'liveOff' : 'liveStarting')}</span>
          <span className="clock" aria-label={t('clockLabel')}>{formatTime(now)} {zoneLabel()}</span>
          <Link to="/profile" className="who" aria-label={`${t('navProfile')}: ${me.name}, ${me.role}`}><span className="avatar" aria-hidden>{[...me.name.trim()][0]?.toUpperCase()}</span><span>{me.name}<small>{me.role}</small></span></Link>
          <Bell on={me.features.approvals} />
          {nav.main.length + nav.admin.length > 1 && (
            <button className={`btn btn-quiet menu-btn${nav.admin.length ? ' has-admin' : ''}`} aria-expanded={menuOpen} aria-controls="menu-panel" aria-label={menuOpen ? t('navClose') : t('navMenu')} onClick={() => setMenuOpen(!menuOpen)}>
              <Icon name={menuOpen ? 'close' : 'menu'} /> <span className="hide-sm">{menuOpen ? t('navClose') : t('navMenu')}</span>
              {adminCount > 0 && !menuOpen && <span className="count" aria-label={t('navMenuCount', { n: adminCount })}>{adminCount}</span>}
            </button>
          )}
          <button className="btn btn-quiet icon-btn theme-top" onClick={toggleTheme} aria-label={isDark ? t('themeLight') : t('themeDark')} title={isDark ? t('themeLight') : t('themeDark')}>
            <Icon name={isDark ? 'sun' : 'moon'} />
          </button>
          <button className="btn btn-quiet" onClick={() => void logout()} aria-label={t('signOut')} title={t('signOut')}>
            <Icon name="logout" /> <span className="hide-lg">{t('signOut')}</span>
          </button>
        </div>
      </header>
      <div className="menu-panel" id="menu-panel" data-open={menuOpen}>
        <nav aria-label={t('navMain')}>
          <div className="menu-group"><h2>{t('navGroupMain')}</h2><NavLinks icons items={nav.main} onPick={() => setMenuOpen(false)} /></div>
          {GROUPS.map((g) => {
            const items = [...nav.admin, ...(isInstalled() ? [] : [{ to: '/install', label: t('navInstall') }])].filter((i) => g.to.includes(i.to));
            return items.length > 0 && <div className="menu-group" key={g.title}><h2>{t(g.title)}</h2><NavLinks icons items={items} onPick={() => setMenuOpen(false)} /></div>;
          })}
        </nav>
        <button className="btn theme-menu" onClick={toggleTheme}><Icon name={isDark ? 'sun' : 'moon'} /> {isDark ? t('themeLight') : t('themeDark')}</button>
      </div>
      <div role="status" aria-live="polite">
        {me.simulated && (
          <div className="envbar"><b>{t('simulatedBar')}</b><span>{t(me.environment === 'demo' ? 'demoBarText' : 'simulatedBarText')}</span></div>
        )}
        {offline ? (
          <div className="linkbar warn offline-bar"><b>{savedAt ? t('offlineSavedAt', { time: formatDateTime(savedAt) }) : t('browserOffline')}</b></div>
        ) : l.status === 'lost' ? (
          <div className="linkbar warn">{t('liveLost')}</div>
        ) : null}
      </div>
      {update && (
        <div className="linkbar update-bar" role="status">
          {t('updateReady')} <button className="btn" onClick={applyUpdate}>{t('updateReload')}</button>
        </div>
      )}
      {iosHint && (
        <div className="linkbar hint-bar">
          <span>{t('installHintIos')}</span>
          <Link to="/install" className="btn btn-quiet">{t('installHintMore')}</Link>
          <button className="btn btn-quiet" onClick={() => { dismissIosHint(); setIosHint(false); }}>{t('installHintDismiss')}</button>
        </div>
      )}
      <main id="main" tabIndex={-1}>{children}</main>
    </div>
  );
}
