import { PageTitle } from '../../shared/pageTitle';
import { useId, useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { EmptyState, NoOrgState } from '../../shared/ui';
import { ct } from '../../strings/control';
import { allowed, pageOn } from '../nav';
import { useWorkspace } from '../Workspace';
import { searchSettings, SETTINGS_AREAS } from './settingsIndex';

// Master control → All settings: the landing page of Master control. Lists every settings area the person may
// change, with a search over the names and descriptions of the settings in each (control/settingsIndex.ts); each
// result links to its page.

export function SettingsHubPage() {
  const { claims } = useAuth();
  const { org, moduleState } = useWorkspace();
  const [q, setQ] = useState('');
  const id = useId();
  if (!org) return <NoOrgState />;
  // An area whose module is Off (or Coming soon) where the person works is left out, as its page is in the menu.
  const mine = SETTINGS_AREAS.filter((a) => allowed(claims, org.id, a.requires) && pageOn(a.to, moduleState));
  const found = searchSettings(mine, q);
  const count = found.reduce((n, m) => n + m.settings.length, 0);
  return (
    <>
      <header className="page-header">
        <PageTitle>{ct.hubTitle}</PageTitle>
        <p className="muted">{ct.hubIntro}</p>
      </header>
      {!mine.length ? (
        <EmptyState icon="tune" title={ct.hubNothing} message="" />
      ) : (
        <>
          <div className="field hub-search">
            <label htmlFor={id}>{ct.hubSearch}</label>
            <input id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" aria-describedby={`${id}-hint ${id}-count`} />
            <span id={`${id}-hint`} className="field-hint">
              {ct.hubSearchHint}
            </span>
            {/* Read out as the results change. */}
            <span id={`${id}-count`} className="sr-only" role="status">
              {q.trim() ? (count ? ct.hubMatches(count) : ct.hubNoMatch(q.trim())) : ''}
            </span>
          </div>
          {q.trim() && !found.length ? (
            <p className="muted">{ct.hubNoMatch(q.trim())}</p>
          ) : (
            <ul className="hub-areas">
              {found.map(({ area, settings }) => (
                <li key={area.id} className="card hub-area">
                  <h2>{area.title}</h2>
                  <p className="muted small">{area.summary}</p>
                  <ul aria-label={area.title}>
                    {settings.map((s) => (
                      <li key={s.name}>
                        <Link to={area.to}>{s.name}</Link>
                        <small>{s.about}</small>
                      </li>
                    ))}
                  </ul>
                  <Link to={area.to} className="btn btn-outlined" aria-label={ct.hubOpenArea(area.title)}>
                    {ct.hubOpen}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">{ct.hubBranchNote}</p>
        </>
      )}
    </>
  );
}
