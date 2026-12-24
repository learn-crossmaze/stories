// Facility → Reported problems (docs/FACILITY.md §1): the problems staff reported at the branch, for its managers to make
// tasks or set aside with a reason the reporter sees; and those set aside. Opening one shows its page, where both are
// done. Server: functions/src/upkeep (upkeep-reports, upkeep-makeTask, upkeep-setAside).
import { useState } from 'react';
import { Link } from 'react-router';

import { listReports, type ReportView, type UpkeepTask } from '../../data/upkeep';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { when } from '../../shared/format';
import { uk } from '../../strings/upkeep';
import { SelectField } from '../components/Dialog';
import { NeedBranch } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { UrgencyBadge } from './parts';

/** A list of reports, a page at a time. */
export function ReportTable({ orgId, branchId, view, label }: { orgId: string; branchId: string; view: ReportView; label: string }) {
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const list = useAsync(() => Promise.all(pages.map((after) => listReports(orgId, branchId, view, after))), [orgId, branchId, view, pages.length]);
  const rows: UpkeepTask[] = (list.data ?? []).flatMap((p) => p.reports);
  const next = list.data?.[list.data.length - 1]?.next ?? null;
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  if (!rows.length) return <p className="muted">{uk.reportsEmpty[view]}</p>;
  return (
    <>
      <TableWrap label={label}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{uk.colNumber}</th>
              <th scope="col">{uk.colWhat}</th>
              <th scope="col">{uk.colUrgency}</th>
              <th scope="col">{view === 'MINE' ? uk.colStatus : uk.colBy}</th>
              <th scope="col">{uk.colReported}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.taskId}>
                <td className="nowrap">
                  <Link to={paths.opsUpkeepTask(r.taskId)} aria-label={uk.open(r.number)}>
                    {r.number}
                  </Link>
                </td>
                <td>
                  {r.title}
                  <div className="small muted">{r.where}</div>
                  {r.setAside && <div className="small">{uk.setAsideWhy(r.setAside.reason)}</div>}
                </td>
                <td>
                  <UrgencyBadge status={r.urgency} />
                </td>
                <td>{view === 'MINE' ? uk.reportOutcome[r.status] : r.reportedBy.name}</td>
                <td className="nowrap">{r.createdAt ? when(r.createdAt) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {next && (
        <p>
          <button type="button" className="btn btn-outlined" onClick={() => setPages((p) => [...p, next])} disabled={list.loading}>
            {uk.loadMore}
          </button>
        </p>
      )}
    </>
  );
}

function BranchReports({ orgId, branchId }: { orgId: string; branchId: string }) {
  const [view, setView] = useState<ReportView>('WAITING');
  return (
    <>
      <div className="toolbar">
        <SelectField label={uk.reportsShow} value={view} onChange={setView} options={(['WAITING', 'SET_ASIDE'] as const).map((v) => ({ value: v, label: uk.reportView[v] }))} />
      </div>
      <ReportTable key={view} orgId={orgId} branchId={branchId} view={view} label={uk.reportView[view]} />
    </>
  );
}

/** Facility → Reported problems (the branch's managers). */
export function ReportsPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{uk.reportsTitle}</PageTitle>
        <p className="muted">{uk.reportsIntro}</p>
      </header>
      <NeedBranch>{(branchId) => <BranchReports key={branchId} orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}
