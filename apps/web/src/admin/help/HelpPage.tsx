import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { HELP_INDEX } from '../../generated/help';
import { MODULES, type ModuleKey } from '../../generated/modules';
import { ROLES, type Role } from '../../generated/rbac';
import { GUIDES, guideByKey } from '../../help/guides';
import type { HelpEntry } from '../../help/indexFile';
import { paths } from '../../paths';
import { SelectField } from '../../shared/fields';
import { Badge, EmptyState } from '../../shared/ui';
import { hp } from '../../strings/help';
import { type Audience, type Release, RELEASES, releasesByDay } from '../changelog';
import { dayName, ReleaseEntry } from '../control/Versions';
import { type ModuleStateOf } from '../nav';
import { useWorkspace } from '../Workspace';
import { GuideView, roleName } from './GuideView';
import { guideOn, guidesFor, guidesForRole, type Person, personOf, searchGuides } from './match';

// The Help page (docs/HELP.md): every guide, searched by any word in it and shown for the person signed in, for one
// role or for everyone; a guide on its own at ?guide=<key> (where "Help for this page" sends people); and what is
// new for the roles shown (admin/changelog.ts).

/** Whose guides are shown: the person's own, one ready-made role's, or every guide. */
type Show = 'me' | 'all' | Role;
const ROLE_KEYS = Object.keys(ROLES) as Role[];

/** What a guide says beyond its headings (its steps, charts and tips), so a search finds any word in it. */
const fullText = new Map(GUIDES.map((g) => [g.key, [...g.tasks.flatMap((t) => t.steps), ...g.flows.flatMap((f) => f.nodes.map((n) => n.text)), ...g.tips].join(' ')]));
const moreText = (key: string) => fullText.get(key) ?? '';

/** The releases for any of these roles or for everyone on staff, newest first; never those only for members. */
export function releasesFor(audiences: readonly Audience[] | 'ALL', releases: readonly Release[] = RELEASES): Release[] {
  return releases.filter((r) => r.for.some((a) => a === 'ALL_STAFF' || (audiences === 'ALL' ? a !== 'MEMBERS' : audiences.includes(a))));
}

/** How many releases "What's new" lists before "Show older". */
export const NEWEST = 6;

/** The guides and the releases for a choice of whose to show. */
function shown(show: Show, me: Person, stateOf: ModuleStateOf): { guides: HelpEntry[]; audiences: readonly Audience[] | 'ALL' } {
  if (show === 'all') return { guides: HELP_INDEX.filter((e) => guideOn(e, stateOf)), audiences: 'ALL' };
  if (show !== 'me') return { guides: guidesForRole(show, stateOf), audiences: [show] };
  return { guides: guidesFor(me, stateOf), audiences: me.sa ? 'ALL' : (me.roles as Role[]) };
}

export function HelpPage() {
  const [params] = useSearchParams();
  const key = params.get('guide');
  return key ? <OneGuide key={key} guideKey={key} /> : <AllGuides />;
}

function AllGuides() {
  const { claims } = useAuth();
  const { org, moduleState } = useWorkspace();
  const [q, setQ] = useState('');
  const [show, setShow] = useState<Show>('me');
  const id = useId();
  const me = personOf(claims, org?.id ?? null);
  const { guides, audiences } = shown(show, me, moduleState);
  const found = searchGuides(guides, q, moreText);
  const typed = q.trim();
  const options: { value: Show; label: string }[] = [
    { value: 'me', label: hp.forMe },
    ...ROLE_KEYS.map((r) => ({ value: r as Show, label: ROLES[r].label })),
    { value: 'all', label: hp.forAll },
  ];
  return (
    <>
      <header className="page-header">
        <h1>{hp.helpTitle}</h1>
        <p className="muted">{hp.helpIntro}</p>
      </header>
      <div className="toolbar help-toolbar">
        <div className="field help-search">
          <label htmlFor={id}>{hp.search}</label>
          <input id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" aria-describedby={`${id}-hint`} />
          <span id={`${id}-hint`} className="field-hint">
            {hp.searchHint}
          </span>
        </div>
        <SelectField label={hp.showFor} value={show} options={options} onChange={setShow} name="show" />
      </div>
      <section aria-labelledby={`${id}-guides`} className="section">
        <h2 id={`${id}-guides`}>{hp.guidesHeading}</h2>
        {/* Read out as the results change. */}
        <p className="muted small" role="status">
          {typed && !found.length ? hp.noMatch(typed) : hp.matches(found.length)}
        </p>
        {!guides.length ? (
          <EmptyState icon="help" title={hp.noneForRole} message="" />
        ) : (
          <ul className="help-guides">
            {found.map((e) => (
              <li key={e.key} className="card help-guide">
                <h3>
                  <Link to={paths.adminHelpGuide(e.key)}>{e.title}</Link>
                </h3>
                <p className="muted small">{e.summary}</p>
                <p className="small">
                  <span className="muted">{hp.whereLabel}: </span>
                  {e.where}
                </p>
                <p className="guide-roles small">
                  <span className="muted">{hp.forRoles}: </span>
                  {e.roles.map((r) => (
                    <Badge key={r} tone="info">
                      {roleName(r)}
                    </Badge>
                  ))}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
      <WhatsNew audiences={audiences} />
    </>
  );
}

function WhatsNew({ audiences }: { audiences: readonly Audience[] | 'ALL' }) {
  const [all, setAll] = useState(false);
  const id = useId();
  const mine = releasesFor(audiences);
  const listed = all ? mine : mine.slice(0, NEWEST);
  return (
    <section aria-labelledby={`${id}-new`} className="section">
      <h2 id={`${id}-new`}>{hp.whatsNew}</h2>
      <p className="muted">{hp.whatsNewIntro}</p>
      {!mine.length ? (
        <p className="muted">{hp.whatsNewNone}</p>
      ) : (
        <>
          {releasesByDay(listed).map((d) => (
            <section key={d.date} className="card release-day" aria-labelledby={`${id}-${d.date}`}>
              <h3 id={`${id}-${d.date}`}>{dayName(d.date)}</h3>
              {d.releases.map((r) => (
                <ReleaseEntry key={r.title} release={r} />
              ))}
            </section>
          ))}
          {mine.length > NEWEST && (
            <button type="button" className="btn btn-outlined" onClick={() => setAll(!all)} aria-expanded={all}>
              {all ? hp.whatsNewFewer : hp.whatsNewMore(mine.length - NEWEST)}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function OneGuide({ guideKey }: { guideKey: string }) {
  const { moduleState } = useWorkspace();
  const guide = guideByKey(guideKey);
  const entry = HELP_INDEX.find((e) => e.key === guideKey);
  const crumb = (
    <p className="breadcrumb">
      <Link to={paths.adminHelp}>{hp.helpTitle}</Link>
      {guide ? <> / {guide.title}</> : null}
    </p>
  );
  if (!guide || !entry) {
    return (
      <>
        {crumb}
        <header className="page-header">
          <h1>{hp.helpTitle}</h1>
        </header>
        <p className="notice notice-warn" role="alert">
          {hp.unknownGuide} <Link to={paths.adminHelp}>{hp.backToGuides}</Link>
        </p>
      </>
    );
  }
  const off = !guideOn(entry, moduleState);
  return (
    <>
      {crumb}
      <header className="page-header page-header-row">
        <h1>{guide.title}</h1>
        {!off && moduleState('training') === 'ON' && (
          <Link to={paths.adminTrainingDeck(guide.key)} className="btn btn-outlined">
            {hp.openDeck}
          </Link>
        )}
      </header>
      {off ? (
        <p className="notice notice-warn">{hp.guideOff(MODULES[entry.module as ModuleKey]?.label ?? entry.module ?? '')}</p>
      ) : (
        <GuideView guide={guide} />
      )}
      <p>
        <Link to={paths.adminHelp}>{hp.backToGuides}</Link>
      </p>
    </>
  );
}
