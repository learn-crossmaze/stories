// Members, Lending and Catalogue overviews (docs/INSIGHTS.md): a branch at a glance, counted on the server
// (functions/src/insights/overviews.ts), one call per page. Each needs the permission of the page it sums up.
import { PageTitle } from '../../shared/pageTitle';
import { type ReactNode } from 'react';
import { Link } from 'react-router';

import { catalogueOverview, COPY_STATUSES, lendingOverview, membersOverview } from '../../data/insights';
import { RENEWAL_DUE_DAYS } from '../../data/members';
import { paths } from '../../paths';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { rt } from '../../strings/insights';
import { NeedBranch, Stat } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { Bars, MonthColumns, StageStrip } from './charts';

const membersWith = (renewal: string) => `${paths.adminMembers}?renewal=${renewal}`;

/** A figure, or "Not counted" and why, where its module is switched off at the branch (the server sends null). */
function Counted({ value, label, to, off }: { value: number | null; label: string; to: string; off: string }) {
  return value === null ? <Stat value={rt.notCounted} label={label} note={off} tone="muted" /> : <Stat value={value} label={label} to={to} />;
}

/** A page of one branch's figures: its heading, then the figures once they are in. */
function OverviewPage<T>({
  title,
  intro,
  load,
  cache,
  children,
}: {
  title: string;
  intro: (branch: string) => string;
  load: (orgId: string, branchId: string) => Promise<T>;
  cache: string;
  children: (data: T) => ReactNode;
}) {
  const { org, branch } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{title}</PageTitle>
        {branch && <p className="muted">{intro(branch.name)}</p>}
      </header>
      <NeedBranch>{(branchId) => <Figures key={`${org.id}/${branchId}`} orgId={org.id} branchId={branchId} load={load} cache={cache} render={children} />}</NeedBranch>
    </>
  );
}

function Figures<T>({
  orgId,
  branchId,
  load,
  cache,
  render,
}: {
  orgId: string;
  branchId: string;
  load: (orgId: string, branchId: string) => Promise<T>;
  cache: string;
  render: (data: T) => ReactNode;
}) {
  const data = useAsync(() => load(orgId, branchId), [orgId, branchId], { cache: `${cache}.${orgId}.${branchId}` });
  if (data.loading && !data.data) return <SkeletonRows rows={6} />;
  if (data.error || !data.data) return <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />;
  return <>{render(data.data)}</>;
}

export function MembersOverviewPage() {
  return (
    <OverviewPage title={rt.navMembers} intro={rt.membersIntro} load={membersOverview} cache="ov.members">
      {(d) => {
        const s = d.stages;
        // The member list's "Active" holds everyone whose term has not ended, those ending soon too: "Paid up" here
        // leaves those out so the stages add up (its note says so), and opens that list.
        const paidUp = Math.max(0, s.active - s.endingSoon);
        return (
          <>
            <section className="card" aria-labelledby="ov-stages">
              <h2 id="ov-stages">{rt.stagesTitle}</h2>
              <p className="muted small">{rt.allMembers(s.all)}</p>
              <StageStrip
                label={rt.stagesTitle}
                stages={[
                  { key: 'active', label: rt.stageActive, count: paidUp, note: rt.stageActiveNote(RENEWAL_DUE_DAYS), to: membersWith('ACTIVE'), part: paidUp },
                  { key: 'ending', label: rt.stageEnding, count: s.endingSoon, note: rt.stageEndingNote(RENEWAL_DUE_DAYS, s.endingWeek), to: membersWith('DUE'), part: s.endingSoon },
                  { key: 'lapsed', label: rt.stageLapsed, count: s.lapsed, note: rt.stageLapsedNote, to: membersWith('EXPIRED'), part: s.lapsed },
                  { key: 'none', label: rt.stageNone, count: s.none, note: rt.stageNoneNote, to: membersWith('NONE'), part: s.none },
                ]}
              />
            </section>
            <section className="card section" aria-labelledby="ov-joined">
              <h2 id="ov-joined">{rt.joinedTitle}</h2>
              <MonthColumns title={rt.joinedTitle} months={d.months.map((m) => m.month)} series={[{ name: rt.joinedSeries, values: d.months.map((m) => m.joined) }]} />
            </section>
          </>
        );
      }}
    </OverviewPage>
  );
}

export function LendingOverviewPage() {
  return (
    <OverviewPage title={rt.navLending} intro={rt.lendingIntro} load={lendingOverview} cache="ov.lending">
      {(d) => (
        <>
          <div className="stats">
            <Counted value={d.onLoan} label={rt.onLoan} to={paths.adminDesk} off={rt.deskOffHere} />
            <Counted value={d.waiting} label={rt.reservationsWaiting} to={paths.adminReservations} off={rt.reservationsOffHere} />
            <Counted value={d.holds} label={rt.holdsReady} to={paths.adminReservations} off={rt.reservationsOffHere} />
          </div>
          <section className="card section" aria-labelledby="ov-lending">
            <h2 id="ov-lending">{rt.lendingTitle}</h2>
            {d.months ? (
              <>
                <MonthColumns
                  title={rt.lendingTitle}
                  months={d.months.map((m) => m.month)}
                  series={[
                    { name: rt.issuedSeries, values: d.months.map((m) => m.issued) },
                    { name: rt.returnedSeries, values: d.months.map((m) => m.returned) },
                  ]}
                />
                <p className="muted small">
                  {rt.exchanges}: {d.months.reduce((n, m) => n + m.exchanges, 0)}
                </p>
              </>
            ) : (
              <p className="muted">{rt.deskOffHere}</p>
            )}
          </section>
          <div className="overview-grid">
            <section className="card" aria-labelledby="ov-top">
              <h2 id="ov-top">{rt.mostBorrowedTitle}</h2>
              {!d.mostBorrowed ? (
                <p className="muted">{rt.deskOffHere}</p>
              ) : (
                <>
                  <p className="muted small">{rt.mostBorrowedNote}</p>
                  {d.mostBorrowed.length ? (
                    <Bars label={rt.mostBorrowedTitle} rows={d.mostBorrowed.map((b) => ({ key: b.bookId, name: b.title || b.bookId, value: b.loans, text: rt.loans(b.loans) }))} />
                  ) : (
                    <p className="muted">{rt.noLoansYet}</p>
                  )}
                </>
              )}
            </section>
            <section className="card" aria-labelledby="ov-trending">
              <h2 id="ov-trending">{rt.trendingTitle}</h2>
              <p className="muted small">{rt.trendingNote}</p>
              {d.trending.length ? (
                <ol className="ranked">
                  {d.trending.map((b) => (
                    <li key={b.bookId}>
                      <Link to={paths.adminBook(b.bookId)}>{b.title}</Link>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="muted">{rt.noLoansYet}</p>
              )}
            </section>
          </div>
        </>
      )}
    </OverviewPage>
  );
}

export function CatalogueOverviewPage() {
  return (
    <OverviewPage title={rt.navCatalogue} intro={rt.catalogueIntro} load={catalogueOverview} cache="ov.catalogue">
      {(d) => (
        <>
          <div className="stats">
            <Stat value={d.titles} label={rt.titles} to={paths.adminBooks} />
            <Stat value={d.copies} label={rt.copies} to={paths.adminInventory} />
          </div>
          <div className="overview-grid">
            <section className="card" aria-labelledby="ov-growth">
              <h2 id="ov-growth">{rt.growthTitle}</h2>
              <MonthColumns
                title={rt.growthTitle}
                months={d.months.map((m) => m.month)}
                series={[
                  { name: rt.titlesSeries, values: d.months.map((m) => m.titles) },
                  { name: rt.copiesSeries, values: d.months.map((m) => m.copies) },
                ]}
              />
            </section>
            <section className="card" aria-labelledby="ov-status">
              <h2 id="ov-status">{rt.byStatusTitle}</h2>
              {d.copies ? <Bars label={rt.byStatusTitle} rows={COPY_STATUSES.map((s) => ({ name: rt.copyStatus[s], value: d.byStatus[s] ?? 0 }))} /> : <p className="muted">{rt.noCopies}</p>}
            </section>
          </div>
        </>
      )}
    </OverviewPage>
  );
}
