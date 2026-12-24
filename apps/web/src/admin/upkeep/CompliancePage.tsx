// Facility → Compliance (docs/FACILITY.md §4): how well the branch keeps up, for its managers. Tasks closed each month,
// their average days to close and how many nobody attested in time (from the branch's summary document), the tasks
// closed as not attested, and the checklists late or missed in the last 30 days. Server: functions/src/upkeep
// (upkeep-compliance) and functions/src/checklists.
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { inUse, moduleStateAt } from '../../data/modules';
import { upkeepCompliance } from '../../data/upkeep';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { uk } from '../../strings/upkeep';
import { NeedBranch } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';
import { FlaggedChecklists } from '../checklists/ChecklistsPage';
import { assigneeText } from './parts';

const monthFmt = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthWords = (month: string) => monthFmt.format(new Date(`${month}-01T12:00:00Z`));

function TaskCompliance({ orgId, branchId }: { orgId: string; branchId: string }) {
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const read = useAsync(() => Promise.all(pages.map((after) => upkeepCompliance(orgId, branchId, after))), [orgId, branchId, pages.length]);
  if (read.loading && !read.data) return <SkeletonRows />;
  if (!read.data) return <ErrorState message={read.error ?? ''} onRetry={read.reload} />;
  const months = read.data[0].months;
  const tasks = read.data.flatMap((p) => p.tasks);
  const next = read.data[read.data.length - 1].next;
  return (
    <>
      <section className="section" aria-labelledby="compliance-months">
        <h2 id="compliance-months">{uk.monthsTitle}</h2>
        <TableWrap label={uk.monthsTitle}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{uk.colMonth}</th>
                <th scope="col" className="num">
                  {uk.colClosedCount}
                </th>
                <th scope="col" className="num">
                  {uk.colAverageDays}
                </th>
                <th scope="col" className="num">
                  {uk.colUnattested}
                </th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.month}>
                  <th scope="row">{monthWords(m.month)}</th>
                  <td className="num">{m.closed}</td>
                  <td className="num">{m.averageDays ?? '—'}</td>
                  <td className={`num${m.unattested ? ' field-error' : ''}`}>{m.unattested}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </section>
      <section className="section" aria-labelledby="compliance-unattested">
        <h2 id="compliance-unattested">{uk.unattestedTitle}</h2>
        {!tasks.length ? (
          <p className="muted">{uk.unattestedEmpty}</p>
        ) : (
          <TableWrap label={uk.unattestedTitle}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{uk.colNumber}</th>
                  <th scope="col">{uk.colWhat}</th>
                  <th scope="col">{uk.colWho}</th>
                  <th scope="col">{uk.colClosed}</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((task) => (
                  <tr key={task.taskId}>
                    <td className="nowrap">
                      <Link to={paths.opsUpkeepTask(task.taskId)} aria-label={uk.open(task.number)}>
                        {task.number}
                      </Link>
                    </td>
                    <td>
                      {task.title}
                      <div className="small muted">{task.where}</div>
                    </td>
                    <td>{assigneeText(task)}</td>
                    <td className="nowrap">{task.closedOn ? dayWords(task.closedOn) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        {next && (
          <p>
            <button type="button" className="btn btn-outlined" onClick={() => setPages((p) => [...p, next])} disabled={read.loading}>
              {uk.loadMore}
            </button>
          </p>
        )}
      </section>
    </>
  );
}

function BranchCompliance({ orgId, branchId }: { orgId: string; branchId: string }) {
  const { claims } = useAuth();
  const { modules } = useWorkspace();
  // Each part follows its own module and right (the server checks both again).
  const tasks = inUse(moduleStateAt(modules, 'upkeep', branchId)) && can(claims, 'upkeep.manage', orgId, branchId);
  const checklists = inUse(moduleStateAt(modules, 'checklists', branchId)) && can(claims, 'checklists.manage', orgId, branchId);
  return (
    <>
      {tasks && <TaskCompliance orgId={orgId} branchId={branchId} />}
      {checklists && (
        <section className="section" aria-labelledby="compliance-checklists">
          <h2 id="compliance-checklists">{uk.checklistsTitle}</h2>
          <FlaggedChecklists orgId={orgId} branchId={branchId} />
        </section>
      )}
    </>
  );
}

/** Facility → Compliance (the branch's managers). */
export function CompliancePage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{uk.complianceTitle}</PageTitle>
        <p className="muted">{uk.complianceIntro}</p>
      </header>
      <NeedBranch>{(branchId) => <BranchCompliance key={branchId} orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}
