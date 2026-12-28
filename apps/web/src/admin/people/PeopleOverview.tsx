// People → Overview: headcount, today, what is waiting, and this month at a glance (scoped to the viewer's branches).
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { dayRecords, pendingCorrections } from '../../data/attendance';
import { monthIST, todayIST } from '../../shared/dates';
import { listEmployees, STAGES, STAGE_STATUSES } from '../../data/hr';
import { countHeadcount, headcountDocs, movesByMonth } from '../../data/headcount';
import { statusNow as joiningStatusNow } from '../../data/joining';
import { pendingDocuments } from '../../data/hrDocuments';
import { approvedLeaveIn, daysLabel, pendingLeave } from '../../data/leave';
import { approvedRuns, monthName, submittedRuns } from '../../data/payroll';
import type { Permission } from '../../generated/rbac';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { rupees } from '../../shared/format';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { Notice, Stat } from '../components/kit';
import { useAction } from '../components/Dialog';
import { confirmAsk } from '../../shared/askHost';
import { jn } from '../../strings/joining';
import { JoiningBadge } from './JoiningLink';
import { Bars } from '../insights/charts';
import { useWorkspace } from '../Workspace';

const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];

const tally = (names: string[]) => {
  const m = new Map<string, number>();
  for (const n of names) m.set(n, (m.get(n) ?? 0) + 1);
  return [...m.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
};

export function PeopleOverviewPage() {
  const { claims, user } = useAuth();
  const { org, branchName } = useWorkspace();
  const orgId = org?.id ?? '';
  const scope = org ? branchScope(claims, org.id) : 'ALL';
  const may = (p: Permission) => !!org && can(claims, p, org.id);
  const month = monthIST();
  const notMine = <T extends { employeeUid?: string | null }>(xs: T[] | null) => xs?.filter((x) => x.employeeUid !== user?.uid).length ?? 0;

  const data = useAsync(async () => {
    if (!org) return null;
    // A part that fails leaves the rest on screen, with a note that the page is incomplete.
    let failed = false;
    const optional = <T,>(ok: boolean, load: () => Promise<T>) =>
      ok
        ? load().catch((e: unknown) => {
            console.error(e);
            failed = true;
            return null;
          })
        : Promise.resolve(null);
    const [people, today, leave, corrections, docs, runs, away, paid, moves] = await Promise.all([
      listEmployees(orgId, scope),
      optional(may('attendance.view'), () => dayRecords(orgId, todayIST(), scope)),
      optional(may('leave.approve'), () => pendingLeave(orgId, scope)),
      optional(may('corrections.approve'), () => pendingCorrections(orgId, scope)),
      // Only the documents waiting (the viewer's own uploads are taken out below, so a count would not do).
      optional(may('documents.verify'), () => pendingDocuments(orgId, scope)),
      optional(may('payroll.approve'), () => submittedRuns(orgId, scope)),
      optional(may('attendance.view'), () => approvedLeaveIn(orgId, month, scope)),
      optional(may('salary.view'), () => approvedRuns(orgId, scope)),
      // Joiners and leavers by month, from the summary the server keeps (D147): a few documents, not every record.
      optional(true, () => headcountDocs(orgId, scope)),
    ]);
    return { people, today, leave, corrections, docs, runs, away, paid, moves, failed };
  }, [orgId, JSON.stringify(scope)]);

  const recount = useAction();
  const [recounted, setRecounted] = useState(false);
  if (!org) return <NoOrgState />;
  if (data.loading && !data.data) return <SkeletonRows rows={6} />;
  if (data.error || !data.data) return <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />;
  const d = data.data;

  const working = d.people.filter((p) => WORKING.includes(p.status));
  const count = (...s: string[]) => d.people.filter((p) => s.includes(p.status)).length;
  const records = new Map((d.today ?? []).map((r) => [r.employeeId, r]));
  const onLeave = working.filter((p) => records.get(p.id)?.status === 'ON_LEAVE').length;
  const checkedIn = working.filter((p) => records.get(p.id)?.checkIn).length;

  const waiting = [
    { n: notMine(d.leave), label: ht.todoLeave, to: paths.adminLeave },
    { n: notMine(d.corrections), label: ht.todoCorrections, to: paths.adminAttendance },
    { n: d.docs?.filter((x) => x.uploadedBy !== user?.uid).length ?? 0, label: ht.todoDocsPending, to: paths.adminDocuments },
    { n: d.runs?.filter((r) => r.preparedBy !== user?.uid && r.submittedBy !== user?.uid).length ?? 0, label: ht.todoPayroll, to: paths.adminPayroll },
  ].filter((w) => w.n > 0);

  // Leave days that fall in this month, by type.
  const leaveByType = new Map<string, number>();
  for (const r of d.away ?? []) {
    const inMonth = r.dates.filter((x) => x.startsWith(month)).length * (r.halfDay === 'NONE' ? 1 : 0.5);
    leaveByType.set(r.typeName, (leaveByType.get(r.typeName) ?? 0) + inMonth);
  }
  const leaveRows = [...leaveByType.entries()].map(([name, value]) => ({ name, value, text: daysLabel(value) })).sort((a, b) => b.value - a.value);

  const trend = d.moves ? movesByMonth(d.moves, month) : null;
  const byTitle = tally(working.map((p) => p.designationName ?? jn.noTitle));
  const stages = STAGES.filter((s) => s !== 'EVERYONE').map((s) => ({ stage: s, n: d.people.filter((p) => STAGE_STATUSES[s].includes(p.status)).length }));
  const linkCounts = new Map<string, number>();
  for (const p of d.people) {
    const st = p.status === 'OFFBOARDED' ? null : joiningStatusNow(p.joiningLink, todayIST());
    if (st && st !== 'ACCEPTED' && st !== 'REVOKED') linkCounts.set(st, (linkCounts.get(st) ?? 0) + 1);
  }
  const recountAll = async () => {
    if (!(await confirmAsk({ title: jn.countPast, message: jn.countPastAsk, confirmLabel: jn.countPast }))) return;
    if (
      await recount.run(async () => {
        await countHeadcount(orgId);
      })
    ) {
      setRecounted(true);
      data.reload();
    }
  };

  const lastMonth = d.paid?.[0]?.month ?? null;
  const lastRuns = d.paid?.filter((r) => r.month === lastMonth) ?? [];
  const sum = (k: 'net' | 'gross' | 'employerCost') => lastRuns.reduce((n, r) => n + r.totals[k], 0);

  return (
    <>
      <header className="page-header">
        <PageTitle>{ht.navOverview}</PageTitle>
        <p className="muted">{ht.overviewIntro}</p>
      </header>
      {d.failed && (
        <p className="notice notice-warn" role="alert">
          {t.dashboardPartial}{' '}
          <button type="button" className="btn btn-text" onClick={data.reload}>
            {t.retry}
          </button>
        </p>
      )}

      <section aria-labelledby="ov-headcount">
        <h2 id="ov-headcount">{ht.headcount}</h2>
        <div className="stats">
          <Stat value={count('ACTIVE')} label={ht.statActive} to={paths.adminPeople} />
          <Stat value={count('ONBOARDING')} label={ht.statOnboarding} />
          <Stat value={count('NOTICE_PERIOD', 'OFFBOARDING')} label={ht.statLeaving} />
          <Stat value={d.people.filter((p) => p.joiningDate?.startsWith(month)).length} label={ht.statJoined} />
          <Stat value={d.people.filter((p) => p.exitDate?.startsWith(month)).length} label={ht.statLeft} />
        </div>
      </section>

      <section className="section" aria-labelledby="ov-stages">
        <h2 id="ov-stages">{jn.stagesTitle}</h2>
        {/* Each stage opens the People list at that stage (its "Show" choice is kept in the address). Named by what it
            shows (WCAG 2.5.3), with the words that say where it goes for those who don't see it. */}
        <ul className="stage-strip">
          {stages.map(({ stage, n }) => (
            <li key={stage}>
              <Link to={`${paths.adminPeople}?show=${stage}`}>
                <strong>{n}</strong> <span>{ht.stages[stage]}</span>
                <span className="sr-only">{jn.stageOpenList}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {d.today && (
        <section className="section" aria-labelledby="ov-today">
          <h2 id="ov-today">{ht.today}</h2>
          <div className="stats">
            <Stat value={checkedIn} label={ht.todayIn} to={paths.adminAttendance} />
            <Stat value={onLeave} label={ht.todayOnLeave} to={paths.adminLeave} />
            <Stat value={Math.max(0, working.length - checkedIn - onLeave)} label={ht.todayNotIn} to={paths.adminAttendance} />
          </div>
        </section>
      )}

      <div className="overview-grid">
        <section className="card" aria-labelledby="ov-waiting">
          <h2 id="ov-waiting">{ht.waitingOnYou}</h2>
          {waiting.length ? (
            <ul className="todo-list">
              {waiting.map((w) => (
                <li key={w.to}>
                  <Link to={w.to}>
                    <span>{w.label(w.n)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{ht.nothingWaiting}</p>
          )}
        </section>

        <section className="card" aria-labelledby="ov-branch">
          <h2 id="ov-branch">{ht.byBranch}</h2>
          <Bars label={ht.byBranch} rows={tally(working.map((p) => (p.branchId ? branchName(p.branchId) : ht.headOffice)))} />
        </section>

        <section className="card" aria-labelledby="ov-title">
          <h2 id="ov-title">{jn.byTitleTitle}</h2>
          <Bars label={jn.byTitleTitle} rows={byTitle} />
        </section>

        {trend && (
          <section className="card" aria-labelledby="ov-trend">
            <h2 id="ov-trend">{jn.trendTitle}</h2>
            <p className="muted small">{jn.trendIntro}</p>
            {recounted && <Notice tone="ok">{jn.counted}</Notice>}
            {trend.some((r) => r.joined || r.left) ? (
              <table className="table trend-table">
                <thead>
                  <tr>
                    <th scope="col">{jn.trendMonth}</th>
                    <th scope="col" className="num">
                      {jn.trendJoined}
                    </th>
                    <th scope="col" className="num">
                      {jn.trendLeft}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {trend.map((r) => (
                    <tr key={r.month}>
                      <th scope="row">{monthName(r.month)}</th>
                      <td className="num">{r.joined}</td>
                      <td className="num">{r.left}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">{jn.trendNone}</p>
            )}
            {may('employees.edit') && scope === 'ALL' && (
              <button type="button" className="btn btn-text" disabled={recount.busy} onClick={() => void recountAll()}>
                {recount.busy ? t.saving : jn.countPast}
              </button>
            )}
            {recount.error && (
              <p className="form-error" role="alert">
                {recount.error}
              </p>
            )}
          </section>
        )}

        {linkCounts.size > 0 && (
          <section className="card" aria-labelledby="ov-links">
            <h2 id="ov-links">{jn.joiningLinksTitle}</h2>
            <ul className="plain-list">
              {[...linkCounts.entries()].map(([st, n]) => (
                <li key={st}>
                  <JoiningBadge status={st as Parameters<typeof JoiningBadge>[0]['status']} /> {n}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="card" aria-labelledby="ov-dept">
          <h2 id="ov-dept">{ht.byDepartment}</h2>
          <Bars label={ht.byDepartment} rows={tally(working.map((p) => p.departmentName ?? ht.noDepartment))} />
        </section>

        {d.away && (
          <section className="card" aria-labelledby="ov-leave">
            <h2 id="ov-leave">{ht.leaveThisMonth(monthName(month))}</h2>
            {leaveRows.length ? <Bars label={ht.leaveThisMonth(monthName(month))} rows={leaveRows} /> : <p className="muted">{ht.noLeaveThisMonth}</p>}
          </section>
        )}

        {d.paid && (
          <section className="card" aria-labelledby="ov-pay">
            <h2 id="ov-pay">{ht.lastPayroll}</h2>
            {lastMonth ? (
              <>
                <p className="muted small">{ht.payrollSummary(monthName(lastMonth), lastRuns.map((r) => (r.branchId ? branchName(r.branchId) : ht.headOffice)).join(', '))}</p>
                <dl className="run-summary">
                  <div>
                    <dt>{ht.totalsGross}</dt>
                    <dd>{rupees(sum('gross'))}</dd>
                  </div>
                  <div>
                    <dt>{ht.totalsNet}</dt>
                    <dd>{rupees(sum('net'))}</dd>
                  </div>
                  <div>
                    <dt>{ht.totalsEmployerCost}</dt>
                    <dd>{rupees(sum('employerCost'))}</dd>
                  </div>
                </dl>
              </>
            ) : (
              <p className="muted">{ht.noApprovedPayroll}</p>
            )}
          </section>
        )}
      </div>
    </>
  );
}
