// The daily summary (docs/INSIGHTS.md): from 10 am each staff member is shown what is waiting for them and what
// happened yesterday at their branches. Required but never in the way: it opens when a page opens (never over another
// window), can be put off twice for half an hour, and then stays until "Got it", which is recorded. Today's summary
// stays on the Dashboard, where those who see their branches' staff also see who has read it.
// Server: functions/src/insights/summary.ts.
import { Component, type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { RENEWAL_DUE_DAYS } from '../../data/members';
import { moduleStateAt } from '../../data/modules';
import {
  readSummary,
  snoozeSummary,
  type Summary,
  SUMMARY_READ_EVENT,
  summaryReads,
  summaryToday,
  type SummaryToday,
  type WaitingKey,
} from '../../data/insights';
import { paths } from '../../paths';
import { firstName } from '../../shared/format';
import { reportError } from '../../shared/reportError';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { rt } from '../../strings/insights';
import { Dialog, FormError, useAction } from '../components/Dialog';
import { useWorkspace } from '../Workspace';

/** Asked again on opening a page at most this often (and as soon as a put-off ends). */
export const ASK_EVERY_MS = 5 * 60_000;

const WAITING_PAGE: Record<WaitingKey, string> = {
  deposits: paths.adminDeposits,
  leave: paths.adminLeave,
  corrections: paths.adminAttendance,
  payroll: paths.adminPayroll,
  documents: paths.adminDocuments,
  holds: paths.adminReservations,
  dispatch: paths.opsDeliveries,
  receive: `${paths.opsDeliveries}?tab=RETURNING`,
  renewals: `${paths.adminMembers}?renewal=DUE`,
};

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

const greeting = () => {
  const h = Number(new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
  return h < 12 ? t.goodMorning : h < 17 ? t.goodAfternoon : t.goodEvening;
};

/** Whether the daily summary is switched on where the person works (the server decides again on every call). */
export function useSummaryOn(): boolean {
  const { org, myBranches, modules } = useWorkspace();
  return !!org && myBranches.some((b) => moduleStateAt(modules, 'dailySummary', b.id) === 'ON');
}

/**
 * The lines this build knows how to word. Summaries are stored and kept 60 days, and this page may be older than the
 * server that wrote them: a line it has no words or page for is left out, never a reason to fail.
 */
export function knownLines(summary: Summary): Pick<Summary, 'waiting' | 'happened'> {
  return {
    waiting: summary.waiting.filter((w) => Object.hasOwn(rt.waiting, w.key) && Object.hasOwn(WAITING_PAGE, w.key)),
    happened: summary.happened.filter((h) => Object.hasOwn(rt.happened, h.key)),
  };
}

/** What waits and what happened: in the window (without links, so nothing opens under it) and on the Dashboard. */
export function SummaryBody({ summary, links }: { summary: Summary; links: boolean }) {
  // The window and the Dashboard's card can both be on screen.
  const id = useId();
  const { waiting, happened } = knownLines(summary);
  return (
    <div className="daily-summary">
      <section aria-labelledby={`${id}-waiting`}>
        <h3 id={`${id}-waiting`}>{rt.waitingTitle}</h3>
        {waiting.length ? (
          <ul className="summary-lines">
            {waiting.map((w) => {
              const text = rt.waiting[w.key](w.count, RENEWAL_DUE_DAYS);
              return <li key={w.key}>{links ? <Link to={WAITING_PAGE[w.key]}>{text}</Link> : text}</li>;
            })}
          </ul>
        ) : (
          <p className="muted">{rt.waitingNone}</p>
        )}
      </section>
      <section aria-labelledby={`${id}-happened`}>
        <h3 id={`${id}-happened`}>{rt.happenedTitle}</h3>
        {happened.length ? (
          <ul className="summary-lines">
            {happened.map((h) => (
              <li key={h.key}>{rt.happened[h.key](h.count, h.amountMinor)}</li>
            ))}
          </ul>
        ) : (
          <p className="muted">{rt.happenedNone}</p>
        )}
      </section>
    </div>
  );
}

/**
 * Around the window, which sits outside the page's own error boundary: it is a help, so if it fails to draw it is
 * reported and draws nothing, and the console stays usable.
 */
class Quietly extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    reportError(error, 'page', { where: 'daily-summary' });
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * The window, mounted once in the console's shell. Asked for when a page opens (at most every 5 minutes, or once a
 * put-off has ended); shown when the server says so and no other window is open.
 */
export function DailySummaryPrompt() {
  return (
    <Quietly>
      <Prompt />
    </Quietly>
  );
}

function Prompt() {
  const { user } = useAuth();
  const { org } = useWorkspace();
  const on = useSummaryOn();
  const { pathname } = useLocation();
  const [today, setToday] = useState<SummaryToday | null>(null);
  const [visible, setVisible] = useState(false);
  const action = useAction();
  const asked = useRef(0);
  const orgId = org?.id ?? null;
  // The person, not the object: a refreshed sign-in must not count as a page opening.
  const uid = user?.uid ?? null;

  const ask = useCallback(async (id: string) => {
    try {
      const answer = await summaryToday(id);
      setToday(answer);
      // Never over another window: asked again on the next page instead.
      const other = !!document.querySelector('.dialog-backdrop');
      setVisible(answer.show && !!answer.summary && !other);
      if (other) asked.current = 0;
    } catch {
      // A help, not the record: asked again on the next page.
      asked.current = 0;
    }
  }, []);

  // Another organization chosen: start again.
  useEffect(() => {
    setToday(null);
    setVisible(false);
    asked.current = 0;
  }, [orgId]);

  // The latest answer, read when a page opens (asked again only then: never in the middle of one).
  const latest = useRef(today);
  latest.current = today;
  useEffect(() => {
    if (!orgId || !on || !uid) return;
    const now = latest.current;
    if (now?.summary?.readAt) return;
    const until = now?.snoozedUntil ? Date.parse(now.snoozedUntil) : 0;
    const due = Date.now() - asked.current >= ASK_EVERY_MS || (!!until && Date.now() >= until);
    if (!due) return;
    asked.current = Date.now();
    void ask(orgId);
  }, [pathname, orgId, on, uid, ask]);

  const s = today?.summary;
  if (!visible || !today || !s || s.readAt || !orgId) return null;

  const snooze = () =>
    action.run(async () => {
      const r = await snoozeSummary(orgId, today.day);
      setToday({ ...today, snoozedUntil: r.snoozedUntil, snoozesLeft: r.snoozesLeft });
      setVisible(false);
    }, 'snooze');
  const read = () =>
    action.run(async () => {
      const r = await readSummary(orgId, today.day);
      setToday({ ...today, show: false, summary: { ...s, readAt: r.readAt } });
      setVisible(false);
      window.dispatchEvent(new Event(SUMMARY_READ_EVENT));
    }, 'read');
  // Closing it puts it off while that is allowed; after that it only hides it until a page opens 5 minutes on.
  const close = () => (today.snoozesLeft > 0 ? void snooze() : setVisible(false));

  return (
    <Dialog title={rt.summaryTitle(greeting(), firstName(user?.displayName ?? ''))} subtitle={rt.summarySubtitle(s.waitingCount)} onClose={close} busy={action.busy}>
      <SummaryBody summary={s} links={false} />
      <p className="muted small">{rt.summaryKept}</p>
      <FormError error={action.error} />
      <div className="dialog-actions">
        {today.snoozesLeft > 0 ? (
          <button type="button" className="btn btn-outlined btn-secondary" disabled={action.busy} onClick={() => void snooze()}>
            {action.pending === 'snooze' ? t.saving : rt.remindLater}
          </button>
        ) : (
          <span className="muted small">{rt.noMoreSnoozes}</span>
        )}
        <button type="button" className="btn btn-filled" disabled={action.busy} onClick={() => void read()}>
          {action.pending === 'read' ? t.saving : rt.gotIt}
        </button>
      </div>
    </Dialog>
  );
}

/** The Dashboard's card: today's summary with its links once it is out, and (for those who see staff) who has read it. */
export function SummaryCard() {
  const { claims } = useAuth();
  const { org } = useWorkspace();
  const on = useSummaryOn();
  const orgId = org?.id ?? null;
  const mine = useAsync(() => (orgId && on ? summaryToday(orgId) : Promise.resolve(null)), [orgId, on], { cache: 'dash.summary' });
  const staff = !!orgId && on && can(claims, 'staff.view', orgId);
  const reads = useAsync(() => (orgId && staff ? summaryReads(orgId) : Promise.resolve(null)), [orgId, staff], { cache: 'dash.summaryReads' });
  const { reload } = mine;
  useEffect(() => {
    window.addEventListener(SUMMARY_READ_EVENT, reload);
    return () => window.removeEventListener(SUMMARY_READ_EVENT, reload);
  }, [reload]);
  const s = mine.data?.summary;
  const state = mine.data?.state;
  // None today (not a member here, or off at their branches): the card would only promise one that never comes.
  const card = !!mine.data && state !== 'none';
  if (!on || (!card && !reads.data)) return null;
  return (
    <>
      {card && (
        <section className="card dash-card" aria-labelledby="dash-summary">
          <div className="dash-card-head">
            <h2 id="dash-summary">{rt.todayCard}</h2>
          </div>
          {s ? (
            <>
              <SummaryBody summary={s} links />
              {s.readAt && <p className="muted small">{rt.todayCardRead(timeOf(s.readAt))}</p>}
            </>
          ) : (
            <p className="muted">{state === 'empty' ? rt.todayCardEmpty : rt.todayCardNotYet}</p>
          )}
        </section>
      )}
      {reads.data && reads.data.total > 0 && (
        <section className="card dash-card" aria-labelledby="dash-reads">
          <div className="dash-card-head">
            <h2 id="dash-reads">{rt.readsTitle}</h2>
          </div>
          <p className="muted small">{rt.readsCount(reads.data.read, reads.data.total)}</p>
          <ul className="plain-list reads-list">
            {reads.data.people.map((p) => (
              <li key={p.uid}>
                <span>{p.name}</span>
                <span className={p.readAt ? 'muted small' : 'small'}>
                  {p.readAt ? rt.readsRead(timeOf(p.readAt)) : rt.readsUnread}
                  {p.snoozes > 0 && ` · ${rt.readsSnoozed(p.snoozes)}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
