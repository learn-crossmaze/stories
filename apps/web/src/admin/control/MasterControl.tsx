import { Suspense, useId, useMemo, useState } from 'react';
import { Link, Navigate, Outlet, useLocation, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { InSettingsSection } from '../../shared/pageTitle';
import { normalizeText } from '../../shared/searchWords';
import { EmptyState, Icon, NoOrgState, SkeletonRows } from '../../shared/ui';
import { mcx } from '../../strings/masterControl';
import { allowed, pageOn } from '../nav';
import { useWorkspace } from '../Workspace';
import './masterControl.css';
import { ScopeContext } from './scope';
import { searchSettings, SETTINGS_AREAS, type SettingsArea, type SettingsGroup } from './settingsIndex';

// Master Control (D95, as LITMUS's Control.tsx): "Master Control" is the page's heading; under it the scope ("Settings
// for": the whole organisation or one branch, kept in the address as ?for=<branch>); down the left every section the
// person may change, in groups, with a box to find a setting; on the right the section open, at its own address (so
// older links to a settings page open its section here). Master Control's own sections are rows with where each
// value comes from and a Save bar (ControlSection.tsx); a whole tool (WhatsApp, Roles, Email…) is shown as it is, as a
// panel; settings kept on a page of their own (Master data's lists, Branches) are links marked "own page".

/** The sections the person may change where they work: allowed, and their module in use. */
function useMySections(): SettingsArea[] {
  const { claims } = useAuth();
  const { org, moduleState } = useWorkspace();
  return useMemo(() => (org ? SETTINGS_AREAS.filter((a) => allowed(claims, org.id, a.requires) && pageOn(a.to, moduleState)) : []), [claims, org, moduleState]);
}

/** The scope a link keeps: the branch chosen stays chosen from section to section. */
const withScope = (to: string, branchId: string | null) => (branchId ? `${to}?for=${encodeURIComponent(branchId)}` : to);

export function MasterControl() {
  const { org, myBranches } = useWorkspace();
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const [find, setFind] = useState('');
  const mine = useMySections();
  const scopeId = useId();
  const findId = useId();
  if (!org) return <NoOrgState />;

  // Only the branches the person works at; one asked for elsewhere (an old link) falls back to the whole organisation.
  const branch = myBranches.find((b) => b.id === params.get('for')) ?? null;
  const branchId = branch?.id ?? null;
  const open = SETTINGS_AREAS.find((a) => a.to === pathname && a.kind !== 'link');
  // With a branch chosen, only sections a branch can keep values of its own in (and the one open).
  const listed = mine.filter((a) => !branchId || a.branchValues || a === open);
  const q = find.trim();
  const found = q ? searchSettings(listed, q).map((m) => m.area) : listed;
  const groups = Object.keys(mcx.groups) as SettingsGroup[];
  const pageTitle = open ? mcx.pageTitle(open.title) : mcx.title;

  const choose = (id: string) => {
    const next = new URLSearchParams(params);
    if (id) next.set('for', id);
    else next.delete('for');
    setParams(next, { replace: true });
  };

  return (
    <>
      <header className="page-header">
        <h1 data-page-title={pageTitle}>{mcx.title}</h1>
        <p className="muted">{mcx.lede}</p>
      </header>
      {!mine.length ? (
        <EmptyState icon="tune" title={mcx.nothing} message="" />
      ) : (
        <>
          {myBranches.length > 0 && (
            <div className="cfg-scopebar">
              <div className="field">
                <label htmlFor={scopeId}>{mcx.settingsFor}</label>
                <select id={scopeId} value={branchId ?? ''} onChange={(e) => choose(e.target.value)} aria-describedby={`${scopeId}-note`}>
                  <option value="">{mcx.wholeOrg}</option>
                  {myBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <p id={`${scopeId}-note`} className="muted small">
                {branchId ? mcx.branchOnlyNote : ''}
              </p>
            </div>
          )}
          <div className="cfg-layout">
            <nav className="cfg-nav" aria-label={mcx.sectionsLabel} data-keep-focus="">
              <div className="cfg-find">
                <div className="field">
                  <label htmlFor={findId}>{mcx.find}</label>
                  <input id={findId} type="search" value={find} onChange={(e) => setFind(e.target.value)} autoComplete="off" aria-describedby={`${findId}-hint`} />
                  <span id={`${findId}-hint`} className="field-hint">
                    {mcx.findHint}
                  </span>
                </div>
              </div>
              {/* Read out as the list changes. */}
              <p className={q && !found.length ? 'cfg-find-none muted' : 'sr-only'} role="status">
                {q && !found.length ? mcx.noMatch(q) : ''}
              </p>
              {groups.map((g) => {
                const items = found.filter((a) => a.group === g);
                if (!items.length) return null;
                const headId = `${findId}-${g}`;
                return (
                  <div key={g}>
                    <p className="cfg-nav-title" id={headId}>
                      {mcx.groups[g]}
                    </p>
                    <ul aria-labelledby={headId}>
                      {items.map((a) => (
                        <li key={a.id}>
                          <Link
                            to={a.kind === 'link' ? a.to : withScope(a.to, branchId)}
                            className={`cfg-nav-item${a === open ? ' active' : ''}`}
                            aria-current={a === open ? 'page' : undefined}
                            title={a.kind === 'link' ? mcx.ownPageHint : undefined}
                          >
                            <span>{a.title}</span>
                            {a.kind === 'link' && (
                              <span className="muted small">
                                <Icon name="external" />
                                <span className="sr-only"> ({mcx.ownPage})</span>
                              </span>
                            )}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </nav>
            <div className="cfg-main">
              {/* A panel with a branch chosen: whose values it shows (its own rows are the branch's), or that it has none. */}
              {branch && open && open.kind === 'panel' && (
                <div className="cfg-card cfg-own cfg-scope-note">
                  <p>{open.branchValues ? mcx.panelAtBranch(branch.name) : mcx.panelOrgOnly(open.title, branch.name)}</p>
                  <p>
                    <Link to={pathname}>{mcx.toWholeOrg}</Link>
                  </p>
                </div>
              )}
              <ScopeContext.Provider value={{ branchId, branchName: branch?.name ?? null, find: q }}>
                <InSettingsSection.Provider value={true}>
                  <Suspense fallback={<SkeletonRows />}>
                    <Outlet />
                  </Suspense>
                </InSettingsSection.Provider>
              </ScopeContext.Provider>
            </div>
          </div>
        </>
      )}
    </>
  );
}

/** /admin/settings: the first section the person may change (with the scope kept). */
export function ControlHome() {
  const mine = useMySections();
  const { search } = useLocation();
  const first = mine.find((a) => a.kind !== 'link');
  if (!first) return null;
  return <Navigate to={`${first.to}${search}`} replace />;
}

/** Whether a setting's words hold every word typed in "Find a setting". */
export function matchesFind(find: string, ...texts: string[]) {
  const words = normalizeText(find).split(' ').filter(Boolean);
  if (!words.length) return false;
  const t = normalizeText(texts.join(' '));
  return words.every((w) => t.includes(w));
}
