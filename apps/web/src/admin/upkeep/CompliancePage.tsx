// Facility → Compliance (docs/FACILITY.md §4 and §9): how well the branches keep up, for their managers. First every
// branch they see with its checklist score over 30, 60 or 90 days (sent on time, late, missed; tasks not attested),
// worst first, and each branch by checklist; then, for the chosen branch, tasks closed each month, their average days
// to close and how many nobody attested in time, the tasks closed as not attested, and the checklists late or missed in
// the last 30 days. All from summary documents. Server: functions/src/upkeep (upkeep-compliance) and
// functions/src/checklists (checklists-compliance, checklists-complianceBranch).
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { complianceOfBranch, type ComplianceDays, type ComplianceFigures, type ComplianceRow, complianceTable } from '../../data/checklists';
import { inUse, moduleStateAt } from '../../data/modules';
import { upkeepCompliance } from '../../data/upkeep';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { Badge, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { ck } from '../../strings/checklists';
import { uk } from '../../strings/upkeep';
import { Dialog, SelectField } from '../components/Dialog';
import { NeedBranch } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';
import { FlaggedChecklists } from '../checklists/ChecklistsPage';
import { assigneeText } from './parts';

const monthFmt = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthWords = (month: string) => monthFmt.format(new Date(`${month}-01T12:00:00Z`));

const WINDOWS: ComplianceDays[] = [30, 60, 90];

/** A score in words, toned by how good it is. */
function Score({ score }: { score: number | null }) {
  const tone = score === null ? 'muted' : score >= 90 ? 'ok' : score >= 70 ? 'warn' : 'danger';
  return <Badge tone={tone}>{ck.score(score)}</Badge>;
}

/** The figures of one row: on time, late, missed. */
function Figures({ f }: { f: ComplianceFigures }) {
  return (
    <>
      <td className="num">{f.onTime}</td>
      <td className={`num${f.late ? ' field-error' : ''}`}>{f.late}</td>
      <td className={`num${f.missed ? ' field-error' : ''}`}>{f.missed}</td>
    </>
  );
}

/** One branch by checklist, in a window. */
function BranchDrill({ orgId, row, days, onClose }: { orgId: string; row: ComplianceRow; days: ComplianceDays; onClose: () => void }) {
  const read = useAsync(() => complianceOfBranch(orgId, row.branchId, days), [orgId, row.branchId, days]);
  const title = ck.drillTitle(row.name);
  return (
    <Dialog title={title} onClose={onClose} wide>
      <p className="muted">{ck.window[days]}</p>
      {read.loading && !read.data ? (
        <SkeletonRows />
      ) : !read.data ? (
        <ErrorState message={read.error ?? ''} onRetry={read.reload} />
      ) : !read.data.checklists.length ? (
        <p className="muted">{ck.drillEmpty}</p>
      ) : (
        <TableWrap label={title}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ck.colChecklist}</th>
                <th scope="col">{ck.colScore}</th>
                <th scope="col" className="num">
                  {ck.colOnTime}
                </th>
                <th scope="col" className="num">
                  {ck.colLate}
                </th>
                <th scope="col" className="num">
                  {ck.colMissed}
                </th>
              </tr>
            </thead>
            <tbody>
              {read.data.checklists.map((c) => (
                <tr key={c.checklistId}>
                  <th scope="row">{c.name ?? ck.goneChecklist}</th>
                  <td>
                    <Score score={c.score} />
                  </td>
                  <Figures f={c} />
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-outlined" onClick={onClose}>
          {ck.drillClose}
        </button>
      </div>
    </Dialog>
  );
}

/** Every branch the person sees, worst checklist score first, with a drill-down by checklist. */
function BranchScores({ orgId }: { orgId: string }) {
  const [days, setDays] = useState<ComplianceDays>(30);
  const [open, setOpen] = useState<ComplianceRow | null>(null);
  const read = useAsync(() => complianceTable(orgId, days), [orgId, days]);
  return (
    <section className="section" aria-labelledby="compliance-scores">
      <h2 id="compliance-scores">{ck.scoreTitle}</h2>
      <p className="muted">{ck.scoreIntro}</p>
      <SelectField label={ck.windowLabel} value={String(days)} onChange={(v) => setDays(Number(v) as ComplianceDays)} options={WINDOWS.map((d) => ({ value: String(d), label: ck.window[d] }))} />
      {read.loading && !read.data ? (
        <SkeletonRows />
      ) : !read.data ? (
        <ErrorState message={read.error ?? ''} onRetry={read.reload} />
      ) : !read.data.branches.length ? (
        <p className="muted">{ck.scoreEmpty}</p>
      ) : (
        <TableWrap label={ck.scoreTitle}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ck.colBranch}</th>
                <th scope="col">{ck.colScore}</th>
                <th scope="col" className="num">
                  {ck.colOnTime}
                </th>
                <th scope="col" className="num">
                  {ck.colLate}
                </th>
                <th scope="col" className="num">
                  {ck.colMissed}
                </th>
                <th scope="col" className="num">
                  {ck.colUnattested}
                </th>
              </tr>
            </thead>
            <tbody>
              {read.data.branches.map((b) => (
                <tr key={b.branchId}>
                  <th scope="row">
                    {b.checklistsOn ? (
                      <button type="button" className="btn btn-text" onClick={() => setOpen(b)} aria-label={ck.drillOpen(b.name)}>
                        {b.name}
                      </button>
                    ) : (
                      b.name
                    )}
                  </th>
                  <td>{b.checklistsOn ? <Score score={b.score} /> : <span className="muted">{ck.off}</span>}</td>
                  <Figures f={b} />
                  <td className={`num${b.unattested ? ' field-error' : ''}`}>{b.unattested ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {open && <BranchDrill orgId={orgId} row={open} days={days} onClose={() => setOpen(null)} />}
    </section>
  );
}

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
  const { org, modules } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{uk.complianceTitle}</PageTitle>
        <p className="muted">{uk.complianceIntro}</p>
      </header>
      {inUse(moduleStateAt(modules, 'checklists')) && <BranchScores orgId={org.id} />}
      <NeedBranch>{(branchId) => <BranchCompliance key={branchId} orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}
