import { memberAreaUrl } from '../routes';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { useAuth } from '../auth/AuthContext';
import { rolesIn, staffHome } from '../auth/claims';
import { brandingOf, myOwnRoleNames } from '../data/org';
import { ROLES } from '../generated/rbac';
import { paths } from '../paths';
import { useOrgColor } from '../shared/appearance';
import { AskHost } from '../shared/Ask';
import { versionOf } from '../shared/buildInfo';
import { FileViewerHost } from '../shared/FileViewer';
import { InstallApp } from '../shared/InstallApp';
import { track } from '../shared/loadingBar';
import { NewVersionBar } from '../shared/NewVersionBar';
import { PageErrorBoundary } from '../shared/PageErrorBoundary';
import { TopLoader } from '../shared/TopLoader';
import { Badge, Icon, SkeletonRows } from '../shared/ui';
import { useAsync } from '../shared/useAsync';
import { setWaitingInTitle, useRouteFocus } from '../shared/useRouteFocus';
import { useWarmBackend } from '../shared/useWarmBackend';
import { t } from '../strings';
import { ct } from '../strings/control';
import { ht } from '../strings/hr';
import { clear as dropKept, keepFor } from '../shared/asyncCache';
import { type Attention, AttentionProvider, useAttention } from './attention';
import { groupFor, isGroup, type NavEntry, navItemFor, visibleMenu } from './nav';
import { NotificationBell } from './NotificationBell';
import { OfflineBanner } from './components/OfflineBanner';
import { QuickFind } from './QuickFind';
import { HelpButton } from './help/HelpButton';
import { useWorkspace, WorkspaceProvider } from './Workspace';
import { OnboardingProvider, OnboardingReminder } from './people/OnboardingReminder';
import { DailySummaryPrompt } from './insights/DailySummary';
import { CircularsPrompt } from './circulars/MyCirculars';

/** The Website view's Publish button (loaded with the Website pages). */
const PublishButton = lazy(() => track(import('./website/Overview')).then((m) => ({ default: m.PublishButton })));

const MAIN_ID = 'main';

/** Where the user is working: organization and branch, each switchable when there is a choice (LITMUS's contexts). */
function WorkspaceBar() {
  const { orgs, org, setOrgId, myBranches, branch, setBranchId } = useWorkspace();
  return (
    <div className="workspace" aria-label={t.workspace} role="group">
      {orgs.length > 1 ? (
        <label className="workspace-field workspace-org">
          <span className="workspace-label">{t.organization}</span>
          <select className="workspace-switch" value={org?.id ?? ''} onChange={(e) => setOrgId(e.target.value)}>
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        org && (
          <span className="workspace-field workspace-org">
            <span className="workspace-label">{t.organization}</span>
            <span className="workspace-value">{org.name}</span>
          </span>
        )
      )}
      {myBranches.length > 1 ? (
        <label className="workspace-field">
          <span className="workspace-label">{t.branch}</span>
          <select className="workspace-switch" value={branch?.id ?? ''} onChange={(e) => setBranchId(e.target.value)}>
            {myBranches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        branch && (
          <span className="workspace-field">
            <span className="workspace-label">{t.branch}</span>
            <span className="workspace-value">{branch.name}</span>
          </span>
        )
      )}
    </div>
  );
}

/** Name, roles, personal actions (my profile, appearance, member view, install, sign out) and the version, behind one button. */
function AccountMenu() {
  const { user, claims, repo } = useAuth();
  const { org } = useWorkspace();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const own = useAsync(() => (org && user && !claims.sa ? myOwnRoleNames(user.uid, org.id).catch(() => []) : Promise.resolve([])), [org?.id, user?.uid, claims.v]);
  const roles = claims.sa ? [ROLES.SUPER_ADMIN.label] : org ? [...rolesIn(claims, org.id).map((r) => ROLES[r].label), ...(own.data ?? [])] : [];
  const name = user?.displayName || user?.email || '';
  const initials = name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');

  /** Closes the menu and puts the focus back on its button (the browser's install question takes over). */
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector<HTMLElement>('.account-menu a, .account-menu button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onClick = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  return (
    <div className="account" ref={ref}>
      <button
        ref={button}
        type="button"
        className="account-button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((o) => !o)}
      >
        {/* Named by what it shows (WCAG 2.5.3), with words for those who don't see it; on a phone the name is hidden
            from sight only. */}
        <span className="sr-only">{`${t.accountMenu}: `}</span>
        <span className="avatar" aria-hidden="true">
          {initials}
        </span>
        <span className="account-text">
          <span className="account-name">{name}</span>
          <span className="account-roles">{roles.join(' · ')}</span>
        </span>
        <span className="account-caret">
          <Icon name="expand" />
        </span>
      </button>
      {open && (
        <div className="account-menu" id={menuId}>
          <Link to={paths.adminMe} onClick={() => setOpen(false)}>
            <Icon name="person" /> {ht.navMyProfile}
          </Link>
          <Link to={paths.adminAppearance} onClick={() => setOpen(false)}>
            <Icon name="palette" /> {t.navAppearance}
          </Link>
          <a href={memberAreaUrl()} onClick={() => setOpen(false)}>
            <Icon name="home" /> {t.memberView}
          </a>
          <InstallApp onPrompted={close} />
          <button type="button" onClick={() => repo.signOut()}>
            <Icon name="logout" /> {t.signOut}
          </button>
          {/* Which build this is; Super Admins go on to every release (Master control → Versions). */}
          {claims.sa ? (
            <Link to={paths.adminVersions} className="account-version" onClick={() => setOpen(false)}>
              {t.versionLine(versionOf())}
            </Link>
          ) : (
            <p className="account-version">{t.versionLine(versionOf())}</p>
          )}
        </div>
      )}
    </div>
  );
}

const OPEN_KEY = 'stories.menu.open';
/** "Hide the menu" on computers, remembered on this device (as in LITMUS). */
const HIDDEN_KEY = 'stories.menu.hidden';

function readHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

function readOpen(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

/** "3 waiting for you", beside a page or on a closed group (the words are for screen readers; the badge shows the number). */
function NavCount({ n }: { n: number | undefined }) {
  if (!n) return null;
  return (
    <span className="nav-count">
      <span aria-hidden="true">{n > 99 ? '99+' : n}</span>
      <span className="sr-only">{t.waitingForYou(n)}</span>
    </span>
  );
}

/** The menu: single pages, and groups that open and close (remembered on this device), with what waits in each. */
function SideMenu({ entries, counts }: { entries: NavEntry[]; counts: Attention }) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState<Record<string, boolean>>(readOpen);
  const current = groupFor(entries, pathname)?.id;
  // The most specific menu item for this page (so /ops/books/bulk marks "Add by ISBN", not also "Catalogue").
  const activeTo = navItemFor(pathname)?.to;
  const itemClass = (to: string, extra = '') => `admin-nav-item${extra}${to === activeTo ? ' active' : ''}`;
  // Arriving on a page opens its group.
  useEffect(() => {
    if (current) setOpen((o) => (o[current] ? o : { ...o, [current]: true }));
  }, [current]);
  useEffect(() => {
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify(open));
    } catch {
      // Private mode: the menu just doesn't remember.
    }
  }, [open]);

  return (
    <ul className="admin-nav-list">
      {entries.map((e) => {
        if (!isGroup(e)) {
          return (
            <li key={e.to}>
              <Link to={e.to} className={itemClass(e.to)} aria-current={e.to === activeTo ? 'page' : undefined}>
                <Icon name={e.icon} />
                <span className="nav-label">{e.label}</span>
                <NavCount n={counts[e.to]} />
              </Link>
            </li>
          );
        }
        const groupTotal = e.items.reduce((a, i) => a + (counts[i.to] ?? 0), 0);
        const isOpen = !!open[e.id];
        const listId = `menu-${e.id}`;
        return (
          <li key={e.id}>
            <button
              type="button"
              className={`admin-nav-item nav-group-toggle${e.id === current ? ' has-active' : ''}`}
              aria-expanded={isOpen}
              aria-controls={listId}
              onClick={() => setOpen((o) => ({ ...o, [e.id]: !isOpen }))}
            >
              <Icon name={e.icon} />
              <span className="nav-label">{e.label}</span>
              {/* A closed group shows what waits in it, so nothing hides (as in LITMUS). */}
              {!isOpen && <NavCount n={groupTotal} />}
              <span className="nav-caret" aria-hidden="true">
                <Icon name="expand" />
              </span>
            </button>
            <ul id={listId} className="nav-sub" hidden={!isOpen}>
              {e.items.map((i) => (
                <li key={i.to}>
                  {i.soon ? (
                    // Coming soon (Master control → Modules): there to see, nothing to open yet.
                    <span className="admin-nav-item nav-sub-item nav-soon">
                      <Icon name={i.icon} />
                      <span className="nav-label">{i.label}</span>
                      <Badge tone="muted">{ct.soonBadge}</Badge>
                    </span>
                  ) : (
                    <Link to={i.to} className={itemClass(i.to, ' nav-sub-item')} aria-current={i.to === activeTo ? 'page' : undefined}>
                      <Icon name={i.icon} />
                      <span className="nav-label">{i.label}</span>
                      <NavCount n={counts[i.to]} />
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}

function Shell() {
  const { claims, profile } = useAuth();
  const { org, moduleState, orgsLoading, orgsError } = useWorkspace();
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuHidden, setMenuHidden] = useState(readHidden);
  // Refresh: what pages kept is dropped and the page is drawn afresh, so it reads everything again.
  const [freshness, setFreshness] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  useRouteFocus(MAIN_ID, t.staffConsole);
  useWarmBackend();

  // The phone menu closes after choosing a page, and on Escape.
  useEffect(() => setMenuOpen(false), [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    drawer.current?.querySelector<HTMLElement>('a, button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);
  useEffect(() => {
    try {
      localStorage.setItem(HIDDEN_KEY, menuHidden ? '1' : '0');
    } catch {
      // Private mode: the choice lasts until the page is reloaded.
    }
  }, [menuHidden]);
  useEffect(() => {
    if (!refreshing) return;
    const done = window.setTimeout(() => setRefreshing(false), 700);
    return () => window.clearTimeout(done);
  }, [refreshing]);
  const refresh = () => {
    dropKept();
    setFreshness((n) => n + 1);
    setRefreshing(true);
  };

  const entries = visibleMenu(claims, org?.id ?? null, moduleState, profile ?? undefined);
  const attention = useAttention();
  // The browser tab shows the total waiting: "(5) Dashboard · Stories".
  useEffect(() => {
    setWaitingInTitle(attention.total);
    return () => setWaitingInTitle(0);
  }, [attention.total]);
  const home = staffHome(claims);
  // The organization's own look (Master control → Branding): its logo instead of the "S" mark, its short name, and
  // its colour as the accent unless this person picked their own under Appearance.
  const brand = brandingOf(org);
  useOrgColor(brand.color, !orgsLoading && !orgsError);
  const title = brand.shortName ?? t.appTitle;
  const initial = title.charAt(0).toUpperCase();
  return (
    <AttentionProvider value={attention}>
      <div className={`admin${menuOpen ? ' admin-menu-open' : ''}${menuHidden ? ' admin-menu-hidden' : ''}`}>
        <TopLoader />
        <a className="skip-link" href={`#${MAIN_ID}`}>
          {t.skipToContent}
        </a>
        <aside className="admin-nav" id="admin-menu" ref={drawer} aria-label={t.staffConsole}>
          <div className="admin-nav-top">
            <Link to={home} className="admin-brand">
              {brand.logoUrl ? (
                <img className="admin-brand-logo" src={brand.logoUrl} alt="" />
              ) : (
                <span className="admin-brand-mark" aria-hidden="true">
                  {initial}
                </span>
              )}
              <span className="admin-brand-text">
                <strong>{title}</strong>
                {org && <small>{org.name}</small>}
              </span>
            </Link>
            <button type="button" className="icon-button admin-menu-close" onClick={() => setMenuOpen(false)} aria-label={t.closeMenu}>
              <Icon name="close" />
            </button>
          </div>
          <nav aria-label={t.mainMenu}>
            <SideMenu entries={entries} counts={attention.counts} />
          </nav>
        </aside>
        <div className="admin-scrim" onClick={() => setMenuOpen(false)} aria-hidden="true" />
        <div className="admin-body">
          <header className="admin-header">
            <button
              type="button"
              className="icon-button admin-menu-toggle"
              aria-controls="admin-menu"
              aria-expanded={!menuHidden}
              aria-label={menuHidden ? t.showMenu : t.hideMenu}
              title={menuHidden ? t.showMenu : t.hideMenu}
              onClick={() => setMenuHidden((h) => !h)}
            >
              <Icon name={menuHidden ? 'menuShow' : 'menuHide'} />
            </button>
            <button
              ref={menuButton}
              type="button"
              className="icon-button with-count admin-menu-button"
              aria-expanded={menuOpen}
              aria-controls="admin-menu"
              aria-label={attention.total ? `${t.openMenu}${t.waitingForYou(attention.total)}` : t.openMenu}
              onClick={() => setMenuOpen(true)}
            >
              <Icon name="menu" />
              {attention.total > 0 && (
                <span className="nav-count" aria-hidden="true">
                  {attention.total > 99 ? '99+' : attention.total}
                </span>
              )}
            </button>
            <WorkspaceBar />
            <div className="admin-header-end">
              {pathname.startsWith(paths.web) && (
                <Suspense fallback={null}>
                  <PublishButton />
                </Suspense>
              )}
              <HelpButton />
              <QuickFind />
              <button
                type="button"
                className={`icon-button refresh-button${refreshing ? ' spinning' : ''}`}
                aria-label={t.refreshPage}
                title={t.refreshPage}
                onClick={refresh}
              >
                <Icon name="refresh" />
              </button>
              <NotificationBell />
              <AccountMenu />
            </div>
          </header>
          {/* A release published while this page is open: offered, never forced (shared/newVersion.ts). */}
          <NewVersionBar />
          <main className="admin-main" id={MAIN_ID} tabIndex={-1}>
            <OfflineBanner />
            <OnboardingReminder />
            {/* From 10 am: what waits for the person and what happened yesterday (docs/INSIGHTS.md). */}
            <DailySummaryPrompt />
            {/* Circulars waiting to be read and acknowledged, once after signing in (docs/BRANCH_OPS.md §3). */}
            <CircularsPrompt />
            {/* A page that crashes shows a message in its place; the menu and the top bar stay. */}
            <PageErrorBoundary where="console" resetKey={`${pathname}|${freshness}`}>
              <Suspense fallback={<SkeletonRows />}>
                <Outlet key={freshness} />
              </Suspense>
            </PageErrorBoundary>
          </main>
        </div>
        {/* Files opened in the console's own viewer, over the page and its dialogs (shared/fileView.ts). */}
        <FileViewerHost resetKey={pathname} />
        {/* Questions asked with confirmAsk, over everything else. */}
        <AskHost resetKey={pathname} />
      </div>
    </AttentionProvider>
  );
}

export function AdminShell() {
  const { user, claims } = useAuth();
  // What pages kept from an earlier visit (shared/asyncCache.ts) belongs to one person with one set of permissions:
  // a new person or changed permissions start empty, and nothing stays once the console is left.
  keepFor(user ? `${user.uid}|${claims.v}` : null);
  useEffect(() => dropKept, []);
  return (
    <WorkspaceProvider>
      {/* Above Shell, because the menu counts (useAttention in Shell) read the shared self-onboarding status. */}
      <OnboardingProvider>
        <Shell />
      </OnboardingProvider>
    </WorkspaceProvider>
  );
}
