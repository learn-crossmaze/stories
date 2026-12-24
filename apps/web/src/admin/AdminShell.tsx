import { memberAreaUrl } from '../routes';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { useAuth } from '../auth/AuthContext';
import { rolesIn, staffHome, type StoriesClaims } from '../auth/claims';
import { brandingOf, myOwnRoleNames } from '../data/org';
import { ROLES } from '../generated/rbac';
import { paths } from '../paths';
import { ACCENTS, type Accent, type ScreenSize, useAppearance, useOrgColor } from '../shared/appearance';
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
import { todayIST } from '../shared/dates';
import { t } from '../strings';
import { ct } from '../strings/control';
import { ht } from '../strings/hr';
import { clear as dropKept, keepFor } from '../shared/asyncCache';
import { AttentionProvider, countAt, entryCount, type MenuCount, together, useAttention } from './attention';
import { NavCount } from './NavCount';
import { entryFor, groupFor, isGroup, type NavEntry, type NavItem, visibleMenu } from './nav';
import { NotificationBell } from './NotificationBell';
import { OfflineBanner } from './components/OfflineBanner';
import { QuickFind } from './QuickFind';
import { HelpButton } from './help/HelpButton';
import { ALL_PICK, useWorkspace, WorkspaceProvider } from './Workspace';
import { useControl } from './useControl';
import { type AppLink, linksAt } from '../data/control';
import { setSessionLimits } from '../auth/session';
import { mcx } from '../strings/masterControl';
import { OnboardingProvider, OnboardingReminder } from './people/OnboardingReminder';
import { DailySummaryPrompt } from './insights/DailySummary';
import { CircularsPrompt } from './circulars/MyCirculars';

/** The Website view's Publish button (loaded with the Website pages). */
const PublishButton = lazy(() => track(import('./website/Overview')).then((m) => ({ default: m.PublishButton })));

const MAIN_ID = 'main';

/** Where the user is working: organization and branch, each switchable when there is a choice (LITMUS's contexts). */
export function WorkspaceBar() {
  const { orgs, org, setOrgId, myBranches, branch, setBranchId, seesAllBranches, allBranches, setAllBranches } = useWorkspace();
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
          <select className="workspace-switch" value={allBranches ? ALL_PICK : (branch?.id ?? '')} onChange={(e) => (e.target.value === ALL_PICK ? setAllBranches() : setBranchId(e.target.value))}>
            {seesAllBranches && <option value={ALL_PICK}>{t.allBranches}</option>}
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

/**
 * The account menu, as in LITMUS: the email, each role with the branches it covers, the appearance choices people
 * change most (light or dark, theme, size on this screen) and the personal links (my profile, every appearance choice,
 * member view, install, sign out) and the version. A disclosure, not role="menu", because it holds form controls.
 */
/**
 * Where a person's roles apply, for the account menu. Their roles share one list of branches (docs/RBAC.md): '*' is
 * every branch; an empty list is head office only (the rules' inBranch lets such a person into no branch's records).
 */
export function rolesWhere(claims: StoriesClaims, orgId: string | null, branchName: (id: string) => string): string {
  const scope = orgId ? (claims.o[orgId]?.b ?? []) : [];
  if (claims.sa || scope.includes('*')) return t.allBranches;
  return scope.length ? scope.map(branchName).join(', ') : ht.headOffice;
}

function AccountMenu() {
  const { user, claims, repo } = useAuth();
  const { org, branchName } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [look, setLook] = useAppearance();
  const menuId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const own = useAsync(() => (org && user && !claims.sa ? myOwnRoleNames(user.uid, org.id).catch(() => []) : Promise.resolve([])), [org?.id, user?.uid, claims.v]);
  const roles = claims.sa ? [ROLES.SUPER_ADMIN.label] : org ? [...rolesIn(claims, org.id).map((r) => ROLES[r].label), ...(own.data ?? [])] : [];
  const where = rolesWhere(claims, org?.id ?? null, branchName);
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
    ref.current?.querySelector<HTMLElement>('.account-menu a, .account-menu button, .account-menu input')?.focus();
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

  const modes = [
    ['light', t.apLight],
    ['dark', t.apDark],
    ['system', t.apAuto],
  ] as const;
  const sizes = [
    ['normal', t.apSizeNormal],
    ['compact', t.apSizeCompact],
    ['large', t.apSizeLarge],
  ] as const;

  return (
    <div className="account" ref={ref}>
      <button ref={button} type="button" className="account-button" aria-expanded={open} aria-controls={menuId} onClick={() => setOpen((o) => !o)}>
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
          <div className="account-who">
            {user?.email && <p className="account-email">{user.email}</p>}
            {roles.length > 0 && (
              <ul className="account-grants" aria-label={t.accountRoles}>
                {roles.map((r) => (
                  <li key={r}>{t.roleAt(r, where)}</li>
                ))}
              </ul>
            )}
          </div>
          <div className="account-look" role="group" aria-label={t.apAppearance}>
            <fieldset className="account-modes">
              <legend className="sr-only">{t.apLightOrDark}</legend>
              {modes.map(([value, label]) => (
                <label key={value} className="account-mode">
                  <input type="radio" name={`${menuId}-mode`} checked={look.theme === value} onChange={() => setLook({ ...look, theme: value })} />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
            <label className="account-select">
              <span>{t.apTheme}</span>
              <select value={look.accent} onChange={(e) => setLook({ ...look, accent: e.target.value as Accent })}>
                <option value="org">{t.apAccentOrg}</option>
                {(Object.keys(ACCENTS) as (keyof typeof ACCENTS)[]).map((k) => (
                  <option key={k} value={k}>
                    {ACCENTS[k].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="account-select">
              <span>{t.apSize}</span>
              <select value={look.size} aria-describedby={`${menuId}-size`} onChange={(e) => setLook({ ...look, size: e.target.value as ScreenSize })}>
                {sizes.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <p className="account-hint" id={`${menuId}-size`}>
              {t.apSizePhones}
            </p>
          </div>
          <Link to={paths.adminMe} onClick={() => setOpen(false)}>
            <Icon name="person" /> {ht.navMyProfile}
          </Link>
          <Link to={paths.adminAppearance} onClick={() => setOpen(false)}>
            <Icon name="palette" /> {t.apMoreChoices}
          </Link>
          <a href={memberAreaUrl()} onClick={() => setOpen(false)}>
            <Icon name="home" /> {t.memberView}
          </a>
          <InstallApp onPrompted={close} />
          <button type="button" onClick={() => repo.signOut()}>
            <Icon name="logout" /> {t.signOut}
          </button>
          {/* Which build this is; Super Admins go on to every release (Master Control → Versions). */}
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

/** "Hide the menu" on computers, remembered on this device (as in LITMUS). */
const HIDDEN_KEY = 'stories.menu.hidden';

function readHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * The menu: single pages, and groups of which only one is open at a time (as in LITMUS, D93): the current page's,
 * until another is opened by hand, which lasts until the page changes. Each entry and each closed group shows what
 * waits in it.
 */
function SideMenu({ entries, at }: { entries: NavEntry[]; at: (to: string) => MenuCount | undefined }) {
  const { pathname } = useLocation();
  const current = groupFor(entries, pathname)?.id ?? null;
  // A group opened (or closed) by hand, on the page where it was; another page opens that page's group again.
  const [chosen, setChosen] = useState<{ at: string; group: string | null } | null>(null);
  const openId = chosen && chosen.at === pathname ? chosen.group : current;
  // The entry for this page: a module's, whichever of its tabs is showing (so /ops/books/bulk marks "Catalogue").
  const active = entryFor(entries, pathname);
  const itemClass = (i: NavItem, extra = '') => `admin-nav-item${extra}${i === active ? ' active' : ''}`;

  const link = (i: NavItem, extra = '') =>
    i.soon ? (
      // Coming soon (Master Control → Modules): there to see, nothing to open yet.
      <span className={`admin-nav-item${extra} nav-soon`}>
        <Icon name={i.icon} />
        <span className="nav-label">{i.label}</span>
        <Badge tone="muted">{ct.soonBadge}</Badge>
      </span>
    ) : (
      <Link to={i.to} className={itemClass(i, extra)} aria-current={i === active ? 'page' : undefined}>
        <Icon name={i.icon} />
        <span className="nav-label">
          {i.label}
          {/* Coming soon for staff; a Super Admin may open it to try it (D94). */}
          {i.upcoming && <span className="nav-tag">{ct.upcomingTag}</span>}
        </span>
        <NavCount c={entryCount(i, at)} />
      </Link>
    );

  return (
    <ul className="admin-nav-list">
      {entries.map((e) => {
        if (!isGroup(e)) return <li key={e.id ?? e.to}>{link(e)}</li>;
        const groupTotal = together(e.items.filter((i) => !i.soon && !i.upcoming).map((i) => entryCount(i, at)));
        const isOpen = openId === e.id;
        const listId = `menu-${e.id}`;
        return (
          <li key={e.id}>
            <button
              type="button"
              className={`admin-nav-item nav-group-toggle${e.id === current ? ' has-active' : ''}`}
              aria-expanded={isOpen}
              aria-controls={listId}
              onClick={() => setChosen({ at: pathname, group: isOpen ? null : e.id })}
            >
              <Icon name={e.icon} />
              <span className="nav-label">{e.label}</span>
              {/* A closed group shows what waits in it, so nothing hides (as in LITMUS). */}
              {!isOpen && <NavCount c={groupTotal} />}
              <span className="nav-caret" aria-hidden="true">
                <Icon name="expand" />
              </span>
            </button>
            <ul id={listId} className="nav-sub" hidden={!isOpen}>
              {e.items.map((i) => (
                <li key={i.id ?? i.to}>{link(i, ' nav-sub-item')}</li>
              ))}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}

/** Master Control → External apps: links to the other tools staff use, each opening in a new tab. */
function OtherTools({ links }: { links: AppLink[] }) {
  const id = useId();
  if (!links.length) return null;
  return (
    <nav className="admin-other-tools" aria-labelledby={id}>
      <p id={id} className="admin-other-tools-title">
        {mcx.appsMenu}
      </p>
      <ul className="admin-nav-list">
        {links.map((l) => (
          <li key={`${l.name}|${l.url}`}>
            <a href={l.url} target="_blank" rel="noopener noreferrer" className="admin-nav-item">
              <Icon name="external" />
              <span className="nav-label">
                {l.name}
                <span className="sr-only"> {mcx.appOpens}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Shell() {
  const { claims, profile } = useAuth();
  const { org, branch, moduleState, orgsLoading, orgsError } = useWorkspace();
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
  // Master Control (D95): the organisation's session lengths, and its links to other tools (a branch's own first).
  const control = useControl();
  useEffect(() => setSessionLimits({ keptDays: control.keepSignedInDays, notKeptHours: control.notKeptHours }), [control.keepSignedInDays, control.notKeptHours]);
  const links = linksAt(control, branch?.id ?? null);
  const attention = useAttention();
  const today = todayIST();
  const at = (to: string) => countAt(attention.counts, attention.since, to, today);
  // Everything waiting, at the colour of the latest (the phone's Menu button, the bell).
  const all = together(Object.keys(attention.counts).map(at));
  // The browser tab shows the total waiting: "(5) Dashboard · StoryMaze".
  useEffect(() => {
    setWaitingInTitle(attention.total);
    return () => setWaitingInTitle(0);
  }, [attention.total]);
  const home = staffHome(claims);
  // The organization's own look (Master Control → Branding): its logo instead of the "S" mark, its short name, and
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
            <SideMenu entries={entries} at={at} />
          </nav>
          <OtherTools links={links} />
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
              {all && (
                <span className={`nav-count${all.level === 'normal' ? '' : ` ${all.level}`}`} aria-hidden="true">
                  {all.count > 99 ? '99+' : all.count}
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
              <button type="button" className={`icon-button refresh-button${refreshing ? ' spinning' : ''}`} aria-label={t.refreshPage} title={t.refreshPage} onClick={refresh}>
                <Icon name="refresh" />
              </button>
              <NotificationBell entries={entries} at={at} total={all} settled={attention.settled} />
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
