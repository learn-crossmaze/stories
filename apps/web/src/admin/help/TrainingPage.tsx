import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can, type StoriesClaims } from '../../auth/claims';
import { moduleStateAt } from '../../data/modules';
import { type DeckMarks, markSeen, myTraining, type TeamMember, teamTraining } from '../../data/training';
import { HELP_INDEX } from '../../generated/help';
import { MODULES, type ModuleKey } from '../../generated/modules';
import { type Deck, deckOf, progressOf, type Progress, type Slide } from '../../help/decks';
import { guideByKey } from '../../help/guides';
import type { HelpEntry } from '../../help/indexFile';
import { paths } from '../../paths';
import { forgetWith } from '../../shared/asyncCache';
import { SelectField } from '../../shared/fields';
import { when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { hp } from '../../strings/help';
import { Notice, TabPanel, Tabs } from '../components/kit';
import type { ModuleStateOf } from '../nav';
import { useWorkspace } from '../Workspace';
import { FlowChart } from './FlowChart';
import { roleName } from './GuideView';
import { guideOn, guidesFor, personOf } from './match';

// The Training hub (docs/HELP.md): a slide deck for each Help guide, built from the guide (help/decks.ts), and each
// person's progress through the decks for their roles. Progress is the hash each slide had when it was seen, kept
// on the server (training-mine, training-seen): a slide whose words changed since counts as not seen again. Those
// who see a branch's staff (staff.view there) see how far each person at the branch has got (training-team).

/** How far someone is through a set of decks. */
export interface Training {
  decks: { entry: HelpEntry; progress: Progress }[];
  /** Decks with every slide seen as it is now. */
  finished: number;
  /** Slides seen as they are now, and all the slides, over every deck. */
  done: number;
  total: number;
}

export function trainingOf(entries: readonly HelpEntry[], marks: DeckMarks | undefined): Training {
  const decks = entries.map((entry) => ({ entry, progress: progressOf(entry.slides, marks?.[entry.key]) }));
  return {
    decks,
    finished: decks.filter((d) => d.progress.total > 0 && d.progress.done === d.progress.total).length,
    done: decks.reduce((n, d) => n + d.progress.done, 0),
    total: decks.reduce((n, d) => n + d.progress.total, 0),
  };
}

/** The branches whose staff someone may see, as choices (`*`: head office, those with every branch). */
export function staffBranches(claims: StoriesClaims, orgId: string, branches: readonly { id: string; name: string }[]): { value: string; label: string }[] {
  const out = branches.filter((b) => can(claims, 'staff.view', orgId, b.id)).map((b) => ({ value: b.id, label: b.name }));
  if (branchScope(claims, orgId) === 'ALL' && can(claims, 'staff.view', orgId)) out.push({ value: '*', label: hp.staffHeadOffice });
  return out;
}

/** Slides seen in this visit and saved, so the list of decks shows them before its own read comes back. */
const saved = new Map<string, Record<string, string>>();
// Someone else signing in on the same computer starts with nothing of the last person's.
forgetWith(() => saved.clear());
const savedKey = (orgId: string, deck: string) => `${orgId}|${deck}`;
const withSaved = (orgId: string, marks: DeckMarks | undefined): DeckMarks => {
  const out: DeckMarks = { ...(marks ?? {}) };
  for (const [key, seen] of saved) {
    const [org, deck] = key.split('|');
    if (org === orgId) out[deck] = { ...(out[deck] ?? {}), ...seen };
  }
  return out;
};

export function TrainingPage() {
  const [params] = useSearchParams();
  const { org } = useWorkspace();
  const deck = params.get('deck');
  if (!org) return <NoOrgState />;
  return deck ? <DeckPage key={deck} orgId={org.id} deckKey={deck} /> : <Decks orgId={org.id} />;
}

type TabKey = 'mine' | 'others' | 'staff';

function Decks({ orgId }: { orgId: string }) {
  const { claims } = useAuth();
  const { moduleState, myBranches } = useWorkspace();
  const progress = useAsync(() => myTraining(orgId), [orgId], { cache: 'training-mine' });
  const [tab, setTab] = useState<TabKey>('mine');
  const tabsId = useId();
  const mine = guidesFor(personOf(claims, orgId), moduleState);
  const others = HELP_INDEX.filter((e) => guideOn(e, moduleState) && !mine.includes(e));
  const marks = withSaved(orgId, progress.data?.decks);
  const myTotal = trainingOf(mine, marks);
  const manager = staffBranches(claims, orgId, myBranches).length > 0;
  const tabs: { value: TabKey; label: string; count?: number }[] = [
    { value: 'mine', label: hp.tabMine, count: mine.length },
    { value: 'others', label: hp.tabOthers, count: others.length },
    ...(manager ? [{ value: 'staff' as const, label: hp.tabStaff }] : []),
  ];
  return (
    <>
      <header className="page-header">
        <h1>{hp.trainingTitle}</h1>
        <p className="muted">{hp.trainingIntro}</p>
      </header>
      {progress.error && <Notice tone="warn">{hp.progressFailed}</Notice>}
      {mine.length > 0 && (
        <p className="training-total">
          <strong>{hp.myProgress(myTotal.finished, mine.length)}</strong>
        </p>
      )}
      <Tabs idBase={tabsId} tabs={tabs} value={tab} onChange={setTab} label={hp.tabsLabel} />
      <TabPanel idBase={tabsId} value={tab}>
        {tab === 'staff' ? (
          <StaffProgress orgId={orgId} />
        ) : progress.loading ? (
          <SkeletonRows rows={4} />
        ) : tab === 'mine' && !mine.length ? (
          <EmptyState icon="training" title={hp.noDecks} message="" />
        ) : (
          <DeckList training={trainingOf(tab === 'mine' ? mine : others, marks)} />
        )}
      </TabPanel>
    </>
  );
}

function DeckList({ training }: { training: Training }) {
  return (
    <ul className="training-decks">
      {training.decks.map(({ entry, progress }) => {
        const finished = progress.done === progress.total;
        const action = finished ? hp.deckAgain : progress.done || progress.changed ? hp.deckContinue : hp.deckStart;
        return (
          <li key={entry.key} className="card training-deck">
            <h2 className="h3">{entry.title}</h2>
            <p className="muted small">{entry.summary}</p>
            <p className="training-state">
              {finished ? <Badge tone="ok">{hp.deckDone}</Badge> : progress.done === 0 && progress.changed === 0 ? <Badge tone="muted">{hp.deckNew}</Badge> : null}
              <span className="small">{hp.deckProgress(progress.done, progress.total)}</span>
            </p>
            <progress value={progress.done} max={progress.total} aria-label={hp.progressLabel(entry.title)} />
            {progress.changed > 0 && <p className="small training-changed">{hp.deckChanged(progress.changed)}</p>}
            <Link to={paths.adminTrainingDeck(entry.key)} className="btn btn-outlined" aria-label={`${action}: ${entry.title}`}>
              {action}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function DeckPage({ orgId, deckKey }: { orgId: string; deckKey: string }) {
  const { moduleState } = useWorkspace();
  const guide = guideByKey(deckKey);
  const entry = HELP_INDEX.find((e) => e.key === deckKey);
  const deck = useMemo(() => (guide ? deckOf(guide) : null), [guide]);
  const progress = useAsync(() => myTraining(orgId), [orgId], { cache: 'training-mine' });
  const crumb = (
    <p className="breadcrumb">
      <Link to={paths.adminTraining}>{hp.trainingTitle}</Link>
      {deck ? <> / {deck.title}</> : null}
    </p>
  );
  if (!guide || !entry || !deck) {
    return (
      <>
        {crumb}
        <header className="page-header">
          <h1>{hp.trainingTitle}</h1>
        </header>
        <p className="notice notice-warn" role="alert">
          {hp.unknownGuide} <Link to={paths.adminTraining}>{hp.closeDeck}</Link>
        </p>
      </>
    );
  }
  return (
    <>
      {crumb}
      <header className="page-header">
        <h1>{deck.title}</h1>
      </header>
      {!guideOn(entry, moduleState) ? (
        <p className="notice notice-warn">{hp.guideOff(MODULES[entry.module as ModuleKey]?.label ?? entry.module ?? '')}</p>
      ) : progress.loading ? (
        <SkeletonRows rows={4} />
      ) : (
        <>
          {progress.error && <Notice tone="warn">{hp.progressFailed}</Notice>}
          <Slides orgId={orgId} deck={deck} seen={withSaved(orgId, progress.data?.decks)[deck.key] ?? {}} roles={guide.roles.map(roleName).join(', ')} />
        </>
      )}
    </>
  );
}

/** How long a slide's mark waits for the next before they are saved together. */
export const SAVE_AFTER_MS = 1500;

function Slides({ orgId, deck, seen, roles }: { orgId: string; deck: Deck; seen: Record<string, string>; roles: string }) {
  const [at, setAt] = useState(() => {
    const first = deck.slides.findIndex((s) => seen[s.id] !== s.hash);
    return first < 0 ? 0 : first;
  });
  const [marks, setMarks] = useState(seen);
  const [finished, setFinished] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const pending = useRef(new Map<string, string>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const live = useRef(true);
  const slide = deck.slides[at];
  const last = at === deck.slides.length - 1;

  const flush = async () => {
    clearTimeout(timer.current);
    const batch = [...pending.current].map(([id, hash]) => ({ id, hash }));
    if (!batch.length) return;
    pending.current.clear();
    try {
      await markSeen(orgId, deck.key, batch);
      const key = savedKey(orgId, deck.key);
      saved.set(key, { ...(saved.get(key) ?? {}), ...Object.fromEntries(batch.map((s) => [s.id, s.hash])) });
      if (live.current) setSaveFailed(false);
    } catch {
      // Kept to be tried again with the next slide (unless a newer mark for it is already waiting).
      for (const s of batch) if (!pending.current.has(s.id)) pending.current.set(s.id, s.hash);
      if (live.current) setSaveFailed(true);
    }
  };
  // The latest flush, for leaving the page: what is waiting is saved on the way out.
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      void flushRef.current();
    };
  }, []);

  /** The slide on screen has been seen: marked here at once, saved with the next few (and any that failed before). */
  const markShown = () => {
    if (marks[slide.id] !== slide.hash) {
      setMarks((m) => ({ ...m, [slide.id]: slide.hash }));
      pending.current.set(slide.id, slide.hash);
    }
    if (!pending.current.size) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
  };
  const go = (to: number) => {
    if (to < 0 || to >= deck.slides.length || to === at) return;
    markShown();
    setAt(to);
  };
  const finish = () => {
    markShown();
    setFinished(true);
    void flush();
  };
  // The arrow keys move between the slides from anywhere on the page, but not while typing, choosing in a list or
  // in a dialog (where they do their own work).
  const onKey = (e: globalThis.KeyboardEvent) => {
    if (finished || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, select, textarea, [contenteditable="true"], [role="dialog"], [role="tablist"]')) return;
    if (e.key === 'ArrowRight' && !last) {
      e.preventDefault();
      go(at + 1);
    } else if (e.key === 'ArrowLeft' && at > 0) {
      e.preventDefault();
      go(at - 1);
    }
  };
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const listener = (e: globalThis.KeyboardEvent) => keyRef.current(e);
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, []);
  // Finishing takes the buttons away: focus goes to what replaces them.
  const done = useRef<HTMLElement>(null);
  useEffect(() => {
    if (finished) done.current?.focus();
  }, [finished]);

  const progress = progressOf(
    deck.slides.map((s) => [s.id, s.hash] as const),
    marks,
  );
  if (finished) {
    return (
      <section className="card deck-finished" ref={done} tabIndex={-1}>
        <p>
          <strong>{hp.deckFinished(deck.title)}</strong>
        </p>
        {saveFailed && <Notice tone="warn">{hp.savedFailed}</Notice>}
        <div className="deck-actions">
          <button
            type="button"
            className="btn btn-outlined"
            onClick={() => {
              setFinished(false);
              setAt(0);
            }}
          >
            {hp.deckAgain}
          </button>
          <Link to={paths.adminTraining} className="btn btn-filled">
            {hp.closeDeck}
          </Link>
        </div>
      </section>
    );
  }
  const state = marks[slide.id] === undefined ? null : marks[slide.id] === slide.hash ? 'seen' : 'changed';
  return (
    <div className="deck">
      <div className="deck-head">
        <p className="deck-position" role="status">
          {hp.slideOf(at + 1, deck.slides.length)}
          <span className="sr-only">: {slide.title}</span>
        </p>
        {state === 'seen' && <Badge tone="ok">{hp.slideSeen}</Badge>}
        {state === 'changed' && <Badge tone="warn">{hp.slideChanged}</Badge>}
        <progress value={progress.done} max={progress.total} aria-label={hp.progressLabel(deck.title)} />
      </div>
      <section className="card slide" aria-labelledby={`slide-${at}`}>
        <SlideBody slide={slide} headingId={`slide-${at}`} roles={roles} />
      </section>
      {saveFailed && <Notice tone="warn">{hp.savedFailed}</Notice>}
      <div className="deck-actions">
        <button type="button" className="btn btn-outlined" onClick={() => go(at - 1)} disabled={at === 0}>
          {hp.previous}
        </button>
        {last ? (
          <button type="button" className="btn btn-filled" onClick={finish}>
            {hp.finish}
          </button>
        ) : (
          <button type="button" className="btn btn-filled" onClick={() => go(at + 1)}>
            {hp.next}
          </button>
        )}
      </div>
      <p className="muted small">{hp.keysHint}</p>
    </div>
  );
}

function SlideBody({ slide, headingId, roles }: { slide: Slide; headingId: string; roles: string }) {
  const heading = (
    <h2 id={headingId} className="slide-title">
      {slide.title}
    </h2>
  );
  if (slide.kind === 'intro') {
    return (
      <>
        {heading}
        {slide.lines.map((l) => (
          <p key={l} className="slide-lead">
            {l}
          </p>
        ))}
        {slide.where && <p>{hp.introWhere(slide.where)}</p>}
        <p>{hp.introFor(roles)}</p>
      </>
    );
  }
  if (slide.kind === 'flow' && slide.flow) {
    return (
      <>
        {heading}
        <FlowChart flow={slide.flow} />
      </>
    );
  }
  if (slide.kind === 'steps') {
    return (
      <>
        {heading}
        <ol start={slide.firstStep ?? 1} className="slide-lines">
          {slide.lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ol>
      </>
    );
  }
  return (
    <>
      {heading}
      <ul className="slide-lines">
        {slide.lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </>
  );
}

function StaffProgress({ orgId }: { orgId: string }) {
  const { claims } = useAuth();
  const { myBranches, branch, modules } = useWorkspace();
  const choices = staffBranches(claims, orgId, myBranches);
  const [chosen, setChosen] = useState(() => (branch && choices.some((c) => c.value === branch.id) ? branch.id : (choices[0]?.value ?? '*')));
  const branchId = chosen === '*' ? null : chosen;
  const team = useAsync(() => teamTraining(orgId, branchId), [orgId, branchId]);
  const stateOf: ModuleStateOf = (key) => moduleStateAt(modules, key, branchId);
  return (
    <section aria-label={hp.tabStaff}>
      <p className="muted">{hp.staffIntro}</p>
      <div className="toolbar">
        <SelectField label={hp.staffBranch} value={chosen} options={choices} onChange={setChosen} name="branch" />
      </div>
      {team.loading ? (
        <SkeletonRows rows={4} />
      ) : team.error ? (
        <ErrorState message={hp.staffFailed} onRetry={team.reload} />
      ) : !team.data?.people.length ? (
        <EmptyState icon="people" title={hp.staffEmpty} message="" />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{hp.colPerson}</th>
                <th scope="col">{hp.colRoles}</th>
                <th scope="col">{hp.colDecks}</th>
                <th scope="col">{hp.colSlides}</th>
                <th scope="col">{hp.colLast}</th>
              </tr>
            </thead>
            <tbody>
              {team.data.people.map((p) => (
                <PersonRow key={p.uid} person={p} stateOf={stateOf} />
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}

function PersonRow({ person, stateOf }: { person: TeamMember; stateOf: ModuleStateOf }) {
  const decks = guidesFor({ roles: person.roles, perms: new Set(person.perms) }, stateOf);
  const training = trainingOf(decks, person.decks);
  return (
    <tr>
      <th scope="row">{person.name}</th>
      <td>{person.roles.length ? person.roles.map(roleName).join(', ') : hp.rolesOwn}</td>
      <td>
        {decks.length ? (
          <details className="person-decks">
            <summary>
              {training.finished} / {decks.length}
              <span className="sr-only"> ({hp.showDecks(person.name)})</span>
            </summary>
            <ul aria-label={hp.personDecks(person.name)}>
              {training.decks.map(({ entry, progress }) => (
                <li key={entry.key}>
                  {entry.title}: {hp.deckProgress(progress.done, progress.total)}
                  {progress.changed > 0 ? ` (${hp.deckChanged(progress.changed)})` : ''}
                </li>
              ))}
            </ul>
          </details>
        ) : (
          '—'
        )}
      </td>
      <td>
        {training.done} / {training.total}
      </td>
      <td>{person.updatedAt ? when(person.updatedAt) : hp.never}</td>
    </tr>
  );
}
