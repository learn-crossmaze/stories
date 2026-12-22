// Cash and bills → Bills due (docs/EXPENSES.md §5): a branch's unpaid bills with a due date, the soonest first, overdue
// and due soon marked; those who pay are reminded each morning (functions/src/expenses/bills.ts). Exportable.
import { useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router';

import { billsDue, type DueBill } from '../../data/expenses';
import { paths } from '../../paths';
import { money } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { ex } from '../../strings/expenses';
import { ExportMenu } from '../components/ExportMenu';
import { NeedBranch, Stat } from '../components/kit';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';
import { AmountCell, ExpenseBadge } from './ExpensesPage';

function DueWhen({ b }: { b: DueBill }) {
  if (b.overdue) return <Badge tone="danger">{ex.overdue(-b.daysLeft)}</Badge>;
  if (b.daysLeft === 0) return <Badge tone="warn">{ex.dueToday}</Badge>;
  return <Badge tone={b.dueSoon ? 'warn' : 'muted'}>{ex.dueIn(b.daysLeft)}</Badge>;
}

function dueSheet(branchName: string, today: string, bills: DueBill[]) {
  const c = ex.exportCols;
  return {
    baseName: exportName('bills-due', branchName, today),
    sheet: {
      name: ex.sheetDue,
      rows: [
        [c.number, c.kind, c.vendor, c.description, c.category, c.billNumber, c.dueOn, c.amount, c.gst, c.status],
        ...bills.map((b) => [b.number, ex.kind[b.kind], b.vendor, b.description, b.category.name, b.billNumber, b.dueOn ?? '', inRupees(b.amountMinor), inRupees(b.gstMinor), ex.status[b.status]]),
      ],
    },
  };
}

function BranchDue({ orgId, branchId, branchName }: { orgId: string; branchId: string; branchName: string }) {
  const data = useAsync(() => billsDue(orgId, branchId), [orgId, branchId]);
  const d = data.data;
  if (data.loading && !d) return <SkeletonRows />;
  if (data.error && !d) return <ErrorState message={data.error} onRetry={data.reload} />;
  if (!d) return null;
  if (!d.bills.length) return <EmptyState icon="calendar" title={ex.noneDue} message={ex.noneDueHint} />;
  const overdue = d.bills.filter((b) => b.overdue).length;
  const soon = d.bills.filter((b) => b.dueSoon).length;
  return (
    <>
      <div className="stats">
        <Stat label={ex.dueTotal} value={money(d.bills.reduce((sum, b) => sum + b.amountMinor, 0))} />
        <Stat label={ex.overdueLabel} value={overdue} tone={overdue ? 'bad' : undefined} />
        <Stat label={ex.dueSoonLabel(d.dueSoonDays)} value={soon} tone={soon ? 'warn' : undefined} />
      </div>
      <div className="page-header-row">
        <h2>{ex.dueLabel}</h2>
        <ExportMenu what={ex.exportDue} build={() => dueSheet(branchName, d.today, d.bills)} />
      </div>
      <TableWrap label={ex.dueLabel}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{ex.colDue}</th>
              <th scope="col">{ex.colNumber}</th>
              <th scope="col">{ex.colWhat}</th>
              <th scope="col" className="num">
                {ex.colAmount}
              </th>
              <th scope="col">{ex.colStatus}</th>
            </tr>
          </thead>
          <tbody>
            {d.bills.map((b) => (
              <tr key={b.expenseId}>
                <td className="nowrap">
                  {dayWords(b.dueOn)}
                  <div>
                    <DueWhen b={b} />
                  </div>
                </td>
                <td className="nowrap">
                  <Link to={paths.adminExpense(b.expenseId)} aria-label={ex.open(b.number)}>
                    {b.number}
                  </Link>
                </td>
                <td>
                  {b.vendor}
                  <div className="small muted">
                    {b.category.name} · {b.description}
                  </div>
                </td>
                <AmountCell e={b} />
                <td>
                  <ExpenseBadge status={b.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </>
  );
}

export function BillsDuePage() {
  const { org, myBranches, branch, setBranchId } = useWorkspace();
  const [params] = useSearchParams();
  const askedBranch = params.get('branch');
  // The morning reminder names its branch: work there, if the person works there. Once per link, so choosing another
  // branch in the top bar afterwards isn't undone.
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (!askedBranch || followed.current === askedBranch || !myBranches.some((b) => b.id === askedBranch)) return;
    followed.current = askedBranch;
    if (askedBranch !== branch?.id) setBranchId(askedBranch);
  }, [askedBranch, branch?.id, myBranches, setBranchId]);
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{ex.navDue}</PageTitle>
        <p className="muted">{ex.dueIntro}</p>
      </header>
      <NeedBranch>{(branchId) => <BranchDue key={branchId} orgId={org.id} branchId={branchId} branchName={myBranches.find((b) => b.id === branchId)?.name ?? ''} />}</NeedBranch>
    </>
  );
}
