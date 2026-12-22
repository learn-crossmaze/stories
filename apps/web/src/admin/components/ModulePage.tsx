import { type KeyboardEvent, Suspense, useId, useLayoutEffect, useRef } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { InModulePage } from '../../shared/pageTitle';
import { SkeletonRows } from '../../shared/ui';
import { t } from '../../strings';
import { mn } from '../../strings/menu';
import { useWaiting } from '../attention';
import { moduleEntries, type NavItem, visibleMenu } from '../nav';
import { useWorkspace } from '../Workspace';

const tabId = (base: string, i: number) => `${base}-tab-${i}`;
const panelId = (base: string) => `${base}-panel`;

/**
 * A module's page (as in LITMUS, D93): its name as the page's heading, then its views as tabs, each a page with its own
 * address, so a link, the Back button and a Help guide's address all open the right one. A tab the person may not
 * open (or whose module is not in use where they work) is left out; with only one tab left, the page is shown as it is.
 *
 * The tabs are links in the WAI-ARIA tabs pattern: Left and Right (Home, End) move between them and Enter or Space
 * opens one (manual activation, since each tab is a page of its own that loads its data). The keyboard stays on the
 * tabs when one opens (useRouteFocus leaves focus inside `data-keep-focus`), and the browser tab names the tab shown
 * and the module ("Vendor bills · Purchases & payments").
 */
export function ModulePage({ id }: { id: string }) {
  const { claims, profile } = useAuth();
  const { org, moduleState } = useWorkspace();
  const { pathname } = useLocation();
  const base = useId();
  const entry = moduleEntries(visibleMenu(claims, org?.id ?? null, moduleState, profile ?? undefined)).find((m) => m.id === id);
  const tabs = entry?.tabs?.filter((tab) => !tab.soon) ?? [];
  const at = tabs.findIndex((tab) => tab.to === pathname);
  const framed = !!entry && at >= 0 && tabs.length > 1;
  return (
    <InModulePage.Provider value={framed}>
      {framed && (
        <>
          <header className="page-header module-head">
            <h1 data-page-title={mn.pageTitle(tabs[at].label, entry.label)}>{entry.label}</h1>
          </header>
          <ModuleTabs base={base} label={mn.tabsLabel(entry.label)} tabs={tabs} at={at} />
        </>
      )}
      {/* The same element whether framed or not, so the page inside isn't drawn afresh when the tabs come or go. */}
      <div className="module-panel" {...(framed ? { role: 'tabpanel', id: panelId(base), 'aria-labelledby': tabId(base, at) } : {})}>
        {/* Here, not only in the shell, so that the tabs stay (with the keyboard on them) while a tab's page loads. */}
        <Suspense fallback={<SkeletonRows />}>
          <Outlet />
        </Suspense>
      </div>
    </InModulePage.Provider>
  );
}

/** The row of tabs: links, one tab stop (the tab shown), arrows between them. */
function ModuleTabs({ base, label, tabs, at }: { base: string; label: string; tabs: NavItem[]; at: number }) {
  const { counts } = useWaiting();
  const list = useRef<HTMLDivElement>(null);
  // On a phone the row scrolls sideways: bring the tab shown into view (only the row moves, never the page).
  useLayoutEffect(() => {
    const row = list.current;
    const tab = row?.querySelectorAll<HTMLElement>('[role="tab"]')[at];
    if (!row || !tab) return;
    const r = row.getBoundingClientRect();
    const t = tab.getBoundingClientRect();
    if (t.left < r.left) row.scrollLeft += t.left - r.left;
    else if (t.right > r.right) row.scrollLeft += t.right - r.right;
  }, [at]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const links = [...(list.current?.querySelectorAll<HTMLAnchorElement>('[role="tab"]') ?? [])];
    const from = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (from < 0) return;
    if (e.key === ' ') {
      // Space opens a tab as Enter does (a link only answers Enter by itself).
      e.preventDefault();
      links[from].click();
      return;
    }
    const last = links.length - 1;
    const next = e.key === 'ArrowRight' ? (from >= last ? 0 : from + 1) : e.key === 'ArrowLeft' ? (from <= 0 ? last : from - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1;
    if (next < 0) return;
    e.preventDefault();
    links[next]?.focus();
  };
  return (
    <div className="tabs page-tabs" role="tablist" aria-label={label} ref={list} onKeyDown={onKeyDown} data-keep-focus="">
      {tabs.map((tab, i) => {
        const selected = i === at;
        const n = counts[tab.to] ?? 0;
        return (
          <Link
            key={tab.to}
            to={tab.to}
            role="tab"
            id={tabId(base, i)}
            aria-selected={selected}
            aria-controls={selected ? panelId(base) : undefined}
            tabIndex={selected ? 0 : -1}
            className={`tab${selected ? ' tab-active' : ''}`}
          >
            {tab.label}
            {n > 0 && (
              <span className="tab-count">
                <span aria-hidden="true">{n > 99 ? '99+' : n}</span>
                <span className="sr-only">{t.waitingForYou(n)}</span>
              </span>
            )}
          </Link>
        );
      })}
    </div>
  );
}
