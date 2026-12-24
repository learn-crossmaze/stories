// Finance → Cash reports (docs/CASHBOOK.md §7): a branch's month day by day (what the drawer and the petty cash
// opened with, took in, paid out and closed with, the counts at the closes) with its totals by kind, and the cash at
// every branch the person sees. Both are saved as Excel or CSV. Server: functions/src/cashbook/reports.ts.
import { useState } from 'react';

import { cashOverview, ENTRY_KINDS, type Held, type MonthReport, monthReport, type Overview } from '../../data/cash';
import { monthIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { cb } from '../../strings/cash';
import { ExportMenu } from '../components/ExportMenu';
import { BranchOrAll, OneBranchPart, Stat } from '../components/kit';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';
import { dayWords } from './parts';

const differenceText = (diffMinor: number) => (diffMinor ? cb.flagged(diffMinor, money) : cb.none);

function monthSheet(branchName: string, r: MonthReport) {
  const c = cb.exportCols;
  return {
    baseName: exportName('cash', branchName, r.month),
    sheet: {
      name: cb.sheetMonth,
      rows: [
        [c.day, c.drawerOpen, c.drawerIn, c.drawerOut, c.drawerClose, c.counted, c.difference, c.pettyOpen, c.pettyIn, c.pettyOut, c.pettyClose, c.entries],
        ...r.rows.map((d) => [
          d.day,
          inRupees(d.drawer.openMinor),
          inRupees(d.drawer.inMinor),
          inRupees(d.drawer.outMinor),
          inRupees(d.drawer.closeMinor),
          d.counted ? inRupees(d.counted.countedMinor) : '',
          d.counted ? inRupees(d.counted.differenceMinor) : '',
          inRupees(d.petty.openMinor),
          inRupees(d.petty.inMinor),
          inRupees(d.petty.outMinor),
          inRupees(d.petty.closeMinor),
          d.entryCount,
        ]),
        [
          cb.total,
          inRupees(r.totals.drawer.openMinor),
          inRupees(r.totals.drawer.inMinor),
          inRupees(r.totals.drawer.outMinor),
          inRupees(r.totals.drawer.closeMinor),
          '',
          inRupees(r.totals.differenceMinor),
          inRupees(r.totals.petty.openMinor),
          inRupees(r.totals.petty.inMinor),
          inRupees(r.totals.petty.outMinor),
          inRupees(r.totals.petty.closeMinor),
          r.rows.reduce((sum, d) => sum + d.entryCount, 0),
        ],
      ],
      boldRows: [1, r.rows.length + 2],
    },
    count: r.rows.length,
  };
}

/** Why a branch should hand its cash over: held too long (with the days) or too much. */
const heldWords = (h: Held) => (h.overDays && h.days !== null ? cb.heldDays(h.days) : cb.toHandOver);

function branchesSheet(o: Overview) {
  const c = cb.exportCols;
  return {
    baseName: exportName('cash', 'branches', o.today),
    sheet: {
      name: cb.sheetBranches,
      rows: [
        [c.branch, c.code, c.drawer, c.petty, c.inTransit, c.lastClose, c.counted, c.difference, c.toHandOver],
        ...o.branches.map((b) => [
          b.name,
          b.code,
          inRupees(b.drawerMinor),
          inRupees(b.pettyMinor),
          inRupees(b.inTransitMinor),
          b.lastClose?.day ?? '',
          b.lastClose ? inRupees(b.lastClose.countedMinor) : '',
          b.lastClose ? inRupees(b.lastClose.differenceMinor) : '',
          b.held.toHandOver ? heldWords(b.held) : '',
        ]),
        [cb.total, '', inRupees(o.totals.drawerMinor), inRupees(o.totals.pettyMinor), inRupees(o.totals.inTransitMinor), '', '', '', ''],
      ],
      boldRows: [1, o.branches.length + 2],
    },
    count: o.branches.length,
  };
}

/** One branch's month, day by day. */
function BranchMonth({ orgId, branchId, branchName }: { orgId: string; branchId: string; branchName: string }) {
  const [month, setMonth] = useState(monthIST());
  const report = useAsync(() => monthReport(orgId, branchId, month), [orgId, branchId, month]);
  const r = report.data;
  const kinds = r ? ENTRY_KINDS.filter((k) => r.kinds[k]?.count) : [];
  return (
    <section className="section" aria-labelledby="cash-month">
      <div className="page-header-row">
        <h2 id="cash-month">{cb.monthLabel}</h2>
        {r && r.rows.length > 0 && <ExportMenu what={cb.exportMonth} build={() => monthSheet(branchName, r)} />}
      </div>
      <div className="toolbar">
        <label className="field-inline">
          {cb.month}
          <input type="month" value={month} max={monthIST()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
      </div>
      {report.loading && !r ? (
        <SkeletonRows />
      ) : report.error && !r ? (
        <ErrorState message={report.error} onRetry={report.reload} />
      ) : r && !r.rows.length ? (
        <EmptyState icon="calendar" title={cb.noDays} message={cb.noDaysHint} />
      ) : r ? (
        <>
          <div className="stats">
            <Stat label={cb.dayOpened} value={money(r.totals.drawer.openMinor)} note={cb.drawer} />
            <Stat label={cb.dayIn} value={money(r.totals.drawer.inMinor)} note={cb.drawer} />
            <Stat label={cb.dayOut} value={money(r.totals.drawer.outMinor)} note={cb.drawer} />
            <Stat label={cb.dayClose} value={money(r.totals.drawer.closeMinor)} note={cb.daysClosed(r.totals.daysClosed)} />
            <Stat label={cb.petty} value={money(r.totals.petty.closeMinor)} note={cb.colPettyClose} />
          </div>
          {r.totals.differenceMinor !== 0 && <p className="muted">{cb.monthTotals(differenceText(r.totals.differenceMinor))}</p>}
          <TableWrap label={cb.monthLabel}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{cb.colDay}</th>
                  <th scope="col" className="num">
                    {cb.colOpen}
                  </th>
                  <th scope="col" className="num">
                    {cb.colIn}
                  </th>
                  <th scope="col" className="num">
                    {cb.colOut}
                  </th>
                  <th scope="col" className="num">
                    {cb.colClose}
                  </th>
                  <th scope="col" className="num">
                    {cb.colCounted}
                  </th>
                  <th scope="col" className="num">
                    {cb.colPettyClose}
                  </th>
                  <th scope="col" className="num">
                    {cb.colEntries}
                  </th>
                </tr>
              </thead>
              <tbody>
                {r.rows.map((d) => (
                  <tr key={d.day}>
                    <td className="nowrap">{dayWords(d.day)}</td>
                    <td className="num">{money(d.drawer.openMinor)}</td>
                    <td className="num">{money(d.drawer.inMinor)}</td>
                    <td className="num">{money(d.drawer.outMinor)}</td>
                    <td className="num">{money(d.drawer.closeMinor)}</td>
                    <td className="num">
                      {d.counted ? money(d.counted.countedMinor) : cb.none}
                      {d.counted && d.counted.differenceMinor !== 0 && <div className="small muted">{differenceText(d.counted.differenceMinor)}</div>}
                    </td>
                    <td className="num">{money(d.petty.closeMinor)}</td>
                    <td className="num">{d.entryCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {kinds.length > 0 && (
            <>
              <h3>{cb.byKind}</h3>
              <TableWrap label={cb.byKind}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{cb.colKind}</th>
                      <th scope="col" className="num">
                        {cb.colIn}
                      </th>
                      <th scope="col" className="num">
                        {cb.colOut}
                      </th>
                      <th scope="col" className="num">
                        {cb.colCount}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {kinds.map((k) => (
                      <tr key={k}>
                        <td>{cb.kind[k]}</td>
                        <td className="num">{r.kinds[k]?.inMinor ? money(r.kinds[k].inMinor) : cb.none}</td>
                        <td className="num">{r.kinds[k]?.outMinor ? money(r.kinds[k].outMinor) : cb.none}</td>
                        <td className="num">{r.kinds[k]?.count ?? 0}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </>
          )}
        </>
      ) : null}
    </section>
  );
}

/** The cash at every branch the person sees (also the Cash book's view under "All branches", D181). */
export function EveryBranch({ orgId }: { orgId: string }) {
  const data = useAsync(() => cashOverview(orgId), [orgId]);
  const o = data.data;
  return (
    <section className="section" aria-labelledby="cash-branches">
      <div className="page-header-row">
        <h2 id="cash-branches">{cb.allBranches}</h2>
        {o && o.branches.length > 0 && <ExportMenu what={cb.exportBranches} build={() => branchesSheet(o)} />}
      </div>
      <p className="muted">{cb.allBranchesIntro}</p>
      {data.loading && !o ? (
        <SkeletonRows />
      ) : data.error && !o ? (
        <ErrorState message={data.error} onRetry={data.reload} />
      ) : o ? (
        <TableWrap label={cb.allBranches}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{cb.colBranch}</th>
                <th scope="col" className="num">
                  {cb.drawer}
                </th>
                <th scope="col" className="num">
                  {cb.petty}
                </th>
                <th scope="col" className="num">
                  {cb.inTransit}
                </th>
                <th scope="col">{cb.colLastClose}</th>
                <th scope="col">{cb.toHandOver}</th>
              </tr>
            </thead>
            <tbody>
              {o.branches.map((b) => (
                <tr key={b.branchId}>
                  <td>
                    {b.name} <span className="muted small">{b.code}</span>
                  </td>
                  <td className="num">{money(b.drawerMinor)}</td>
                  <td className="num">{money(b.pettyMinor)}</td>
                  <td className="num">{money(b.inTransitMinor)}</td>
                  <td className="small">
                    {b.lastClose ? dayWords(b.lastClose.day) : cb.notClosedYet}
                    {b.lastClose && b.lastClose.differenceMinor !== 0 && <div className="muted">{differenceText(b.lastClose.differenceMinor)}</div>}
                  </td>
                  <td className="small">{b.held.toHandOver ? <span className="badge badge-warn">{heldWords(b.held)}</span> : null}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">{cb.total}</th>
                <td className="num">{money(o.totals.drawerMinor)}</td>
                <td className="num">{money(o.totals.pettyMinor)}</td>
                <td className="num">{money(o.totals.inTransitMinor)}</td>
                <td />
                <td />
              </tr>
            </tfoot>
          </table>
        </TableWrap>
      ) : null}
    </section>
  );
}

export function CashReportsPage() {
  const { org, myBranches } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{cb.navReports}</PageTitle>
        <p className="muted">{cb.reportsIntro}</p>
      </header>
      {/* Under "All branches" (D181) the month's report waits for a branch; the table of every branch below stays. */}
      <BranchOrAll>
        {(branchId) =>
          branchId ? <BranchMonth key={branchId} orgId={org.id} branchId={branchId} branchName={myBranches.find((b) => b.id === branchId)?.name ?? ''} /> : <OneBranchPart what={cb.monthReportWhat} />
        }
      </BranchOrAll>
      <EveryBranch orgId={org.id} />
    </>
  );
}
