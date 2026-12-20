import { Suspense, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';

import { useAuth } from '../auth/AuthContext';
import { isStaff, staffHome } from '../auth/claims';
import { env } from '../config/env';
import { paths } from '../paths';
import { AskHost } from '../shared/Ask';
import { InstallApp } from '../shared/InstallApp';
import { PageErrorBoundary } from '../shared/PageErrorBoundary';
import { Icon, type IconName, SkeletonRows } from '../shared/ui';
import { useRouteFocus } from '../shared/useRouteFocus';
import { useWarmBackend } from '../shared/useWarmBackend';
import { t } from '../strings';
import { mt } from '../strings/member';
import { MemberDataProvider, useMemberData } from './memberData';
import { clearCards } from './offlineCard';

const MAIN_ID = 'main';

/** Each account page: where, its icon, its name, and the short name the phone tab bar shows. */
const destinations: [string, IconName, string, string][] = [
  [paths.home, 'home', t.memberAreaAccount, mt.tabHome],
  [paths.explore, 'explore', t.navExplore, mt.tabExplore],
  [paths.myBooks, 'book', t.navMyBooks, mt.tabMyBooks],
  [paths.membership, 'card', t.navMembership, mt.tabMembership],
  [paths.profile, 'person', t.navProfile, mt.tabProfile],
];

/** The member area is part of the website (served at /account on the same site), so its links are relative. */

type SiteTheme = 'candy' | 'library';
const THEME_KEY = 'stories.siteTheme';
const readTheme = (): SiteTheme => (document.documentElement.dataset.theme === 'library' ? 'library' : 'candy');

/** The website's two looks; the choice is saved for the website and the member area alike. */
function ThemeSwitch() {
  const [theme, setTheme] = useState<SiteTheme>(readTheme);
  const choose = (next: SiteTheme) => {
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Private windows: lasts for this visit only.
    }
    setTheme(next);
  };
  return (
    <div className="m-theme-switch" role="group" aria-label={mt.lookGroup}>
      <span>{mt.look}</span>
      {(['candy', 'library'] as const).map((k) => (
        <button key={k} type="button" aria-pressed={theme === k} onClick={() => choose(k)}>
          {k === 'candy' ? mt.lookCandy : mt.lookLibrary}
        </button>
      ))}
    </div>
  );
}

/**
 * The library the member belongs to, beside the website's name: its logo and short name (Master control → Branding),
 * so a member sees whose card and books these are. Nothing until the organization has set either.
 */
function OrgBrand() {
  const { current } = useMemberData();
  const brand = current?.branding;
  if (!current || !brand || (!brand.logoUrl && !brand.shortName)) return null;
  return (
    <span className="m-org-brand">
      {brand.logoUrl && <img src={brand.logoUrl} alt="" height="30" />}
      <span className="m-org-brand-name">{brand.shortName || current.orgName}</span>
    </span>
  );
}

/**
 * The member area's frame, in the website's look: the website header (with its main pages), the account's own
 * tabs, and the website footer. Staff see a link to their console. On phones the tabs are a bar fixed at the bottom
 * of the screen and the header scrolls away (memberTheme.css). The memberships load around all of it, so the header
 * can show the member's library.
 */
export function MemberShell() {
  return (
    <MemberDataProvider>
      <MemberFrame />
    </MemberDataProvider>
  );
}

function MemberFrame() {
  const { claims, repo } = useAuth();
  const { pathname } = useLocation();
  useRouteFocus(MAIN_ID, t.memberAreaAccount);
  useWarmBackend();
  const signOut = () => {
    clearCards();
    void repo.signOut();
  };
  return (
    <div className="m-site">
      <a className="skip-link" href={`#${MAIN_ID}`}>
        {t.skipToContent}
      </a>
      <header className="m-header">
        <div className="m-wrap m-header-row">
          <a className="m-brand" href="/" aria-label={mt.siteHomeLabel}>
            <img src="/account/icon-192.png" alt="" width="30" height="30" />
            <span className="m-wordmark">
              Stories <em>for all</em>
            </span>
          </a>
          <OrgBrand />
          <nav className="m-site-links" aria-label={t.memberAreaWebsite}>
            <a href="/books">{mt.siteBooks}</a>
            <a href="/plans">{mt.sitePlans}</a>
            <a href="/branches">{mt.siteBranches}</a>
            <a href="/how-it-works">{mt.siteHowItWorks}</a>
          </nav>
          <div className="m-header-actions">
            {isStaff(claims) && (
              <a className="m-btn m-btn-outlined" href={`${env.staffUrl}${staffHome(claims)}`}>
                <Icon name="console" /> {t.staffConsole}
              </a>
            )}
            <InstallApp className="m-btn m-btn-text m-install" />
            <button type="button" className="m-btn m-btn-text" onClick={signOut}>
              {t.signOut}
            </button>
          </div>
        </div>
        <nav className="m-tabs" aria-label={t.mainMenu}>
          <div className="m-wrap m-tabs-row">
            {destinations.map(([to, icon, label, short]) => (
              <NavLink key={to} to={to} end className="m-tab" aria-label={label}>
                <Icon name={icon} />
                <span className="m-tab-long">{label}</span>
                <span className="m-tab-short">{short}</span>
              </NavLink>
            ))}
          </div>
        </nav>
      </header>
      <main className="m-main m-wrap" id={MAIN_ID} tabIndex={-1}>
        {/* A page that crashes shows a message in its place; the header, the tabs and the footer stay. */}
        <PageErrorBoundary where="member" resetKey={pathname}>
          <Suspense fallback={<SkeletonRows />}>
            <Outlet />
          </Suspense>
        </PageErrorBoundary>
      </main>
      <footer className="m-footer">
        <div className="m-wrap m-footer-grid">
          <div>
            <p className="m-wordmark">
              Stories <em>for all</em>
            </p>
            <p className="m-footer-muted">{mt.footerTagline}</p>
          </div>
          <nav aria-label={mt.footerLibrary}>
            <h2>{mt.footerLibrary}</h2>
            <a href="/books">{mt.footerBooks}</a>
            <a href="/plans">{mt.footerPlans}</a>
            <a href="/branches">{mt.footerBranches}</a>
          </nav>
          <nav aria-label={mt.footerStories}>
            <h2>{mt.footerStories}</h2>
            <a href="/how-it-works">{mt.siteHowItWorks}</a>
            <a href="/franchise">{mt.footerFranchise}</a>
            <a href="/contact">{mt.footerContact}</a>
          </nav>
        </div>
        <div className="m-wrap m-legal">
          <p>{mt.footerLegal(new Date().getFullYear())}</p>
          <ThemeSwitch />
        </div>
      </footer>
      <AskHost resetKey={pathname} />
    </div>
  );
}
