// Cash and bills → Expense reports (docs/EXPENSES.md §6): a month's approved and paid expenses by branch and by
// category, for one branch or every branch the person approves or pays at. Each table saves as Excel or CSV. Server:
// functions/src/expenses/bills.ts (report).
import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { branchScope } from '../../auth/claims';
import { expenseReport, type Report } from '../../data/expenses';
import { monthIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { ex } from '../../strings/expenses';
import { SelectField } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { Stat } from '../components/kit';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';

function branchesSheet(r: Report, scope: string) {
  const c = ex.exportCols;
  return {
    baseName: exportName('expenses-by-branch', scope, r.month),
    sheet: {
      name: ex.sheetBranches,
      rows: [
        [c.branch, c.approved, c.gst, c.approvedCount, c.paid, c.petty, c.bank, c.tds],
        ...r.branches.map((b) => [
          b.name,
          inRupees(b.approvedMinor),
          inRupees(b.gstMinor),
          b.approvedCount,
          inRupees(b.paidMinor),
          inRupees(b.pettyCashMinor),
          inRupees(b.bankMinor),
          inRupees(b.tdsMinor),
        ]),
        [
          ex.total,
          inRupees(r.totals.approvedMinor),
          inRupees(r.totals.gstMinor),
          r.totals.approvedCount,
          inRupees(r.totals.paidMinor),
          inRupees(r.branches.reduce((sum, b) => sum + b.pettyCashMinor, 0)),
          inRupees(r.branches.reduce((sum, b) => sum + b.bankMinor, 0)),
          inRupees(r.branches.reduce((sum, b) => sum + b.tdsMinor, 0)),
        ],
      ],
      boldRows: [1, r.branches.length + 2],
    },
    count: r.branches.length,
  };
}

/** One row per branch and category, so the file can be sorted or pivoted either way. */
function categoriesSheet(r: Report, scope: string) {
  const c = ex.exportCols;
  const rows = r.branches.flatMap((b) => b.categories.map((k) => [b.name, k.name, inRupees(k.amountMinor), inRupees(k.gstMinor), k.count]));
  return {
    baseName: exportName('expenses-by-category', scope, r.month),
    sheet: {
      name: ex.sheetCategories,
      rows: [[c.branch, c.category, c.approved, c.gst, c.count], ...rows],
    },
    count: rows.length,
  };
}

export function ExpenseReportsPage() {
  const { org, branch } = useWorkspace();
  const { claims } = useAuth();
  const [month, setMonth] = useState(monthIST());
  // Those who see more than one branch start with all of them; one branch's staff with theirs.
  const seesMany = !!org && (branchScope(claims, org.id) === 'ALL' || (branchScope(claims, org.id) as string[]).length > 1);
  const [where, setWhere] = useState<'ALL' | 'BRANCH'>(seesMany ? 'ALL' : 'BRANCH');
  const branchId = where === 'BRANCH' ? (branch?.id ?? null) : null;
  const report = useAsync(() => (org && (where === 'ALL' || branchId) ? expenseReport(org.id, month, branchId) : Promise.resolve(null)), [org?.id, month, where, branchId]);
  if (!org) return <NoOrgState />;
  const r = report.data;
  const scope = where === 'BRANCH' ? (branch?.name ?? '') : 'all';
  return (
    <>
      <header className="page-header">
        <PageTitle>{ex.navReports}</PageTitle>
        <p className="muted">{ex.reportsIntro}</p>
      </header>
      <div className="toolbar">
        <label className="field-inline">
          {ex.month}
          <input type="month" value={month} max={monthIST()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
        {branch && (
          <SelectField
            label={ex.where}
            value={where}
            onChange={setWhere}
            options={[
              { value: 'ALL', label: ex.everyBranch },
              { value: 'BRANCH', label: ex.thisBranch(branch.name) },
            ]}
          />
        )}
      </div>
      {report.loading && !r ? (
        <SkeletonRows />
      ) : report.error && !r ? (
        <ErrorState message={report.error} onRetry={report.reload} />
      ) : !r || !r.branches.length ? (
        <EmptyState icon="sheet" title={ex.noReport} message={ex.noReportHint} />
      ) : (
        <>
          <div className="stats">
            <Stat label={ex.approvedTotal} value={money(r.totals.approvedMinor)} note={ex.approvedNote(r.totals.approvedCount)} />
            <Stat label={ex.gstTotal} value={money(r.totals.gstMinor)} />
            <Stat label={ex.paidTotal} value={money(r.totals.paidMinor)} />
          </div>
          <section className="section" aria-labelledby="by-branch">
            <div className="page-header-row">
              <h2 id="by-branch">{ex.byBranch}</h2>
              <ExportMenu what={ex.exportBranches} build={() => branchesSheet(r, scope)} />
            </div>
            <TableWrap label={ex.byBranch}>
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{ex.colBranch}</th>
                    <th scope="col" className="num">
                      {ex.colApproved}
                    </th>
                    <th scope="col" className="num">
                      {ex.colGst}
                    </th>
                    <th scope="col" className="num">
                      {ex.colPaid}
                    </th>
                    <th scope="col" className="num">
                      {ex.colPetty}
                    </th>
                    <th scope="col" className="num">
                      {ex.colBank}
                    </th>
                    <th scope="col" className="num">
                      {ex.colTds}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {r.branches.map((b) => (
                    <tr key={b.branchId}>
                      <td>
                        {b.name}
                        <div className="small muted">{ex.approvedNote(b.approvedCount)}</div>
                      </td>
                      <td className="num">{money(b.approvedMinor)}</td>
                      <td className="num">{money(b.gstMinor)}</td>
                      <td className="num">{money(b.paidMinor)}</td>
                      <td className="num">{money(b.pettyCashMinor)}</td>
                      <td className="num">{money(b.bankMinor)}</td>
                      <td className="num">{money(b.tdsMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </section>
          <section className="section" aria-labelledby="by-category">
            <div className="page-header-row">
              <h2 id="by-category">{ex.byCategory}</h2>
              <ExportMenu what={ex.exportCategories} build={() => categoriesSheet(r, scope)} />
            </div>
            <TableWrap label={ex.byCategory}>
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{ex.colCategory}</th>
                    <th scope="col" className="num">
                      {ex.colApproved}
                    </th>
                    <th scope="col" className="num">
                      {ex.colGst}
                    </th>
                    <th scope="col" className="num">
                      {ex.colCount}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {r.categories.map((k) => (
                    <tr key={k.categoryId}>
                      <td>{k.name}</td>
                      <td className="num">{money(k.amountMinor)}</td>
                      <td className="num">{money(k.gstMinor)}</td>
                      <td className="num">{k.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </section>
        </>
      )}
    </>
  );
}
