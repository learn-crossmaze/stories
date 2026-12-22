// Branch work → Upkeep tasks (docs/BRANCH_OPS.md §1): a branch's problems by view (open, overdue, waiting to be
// signed off, closed), each opening its page; reporting a new one with a photo. Managers see every task at the
// branch, everyone else the ones they reported or were given. Server: functions/src/upkeep.
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { listTasks, reportProblem, type UpkeepStatus, type UpkeepTask, type UpkeepView, type Urgency, URGENCIES, VIEWS } from '../../data/upkeep';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { uk } from '../../strings/upkeep';
import { Dialog, Form, FormError, SelectField, TextArea, TextField, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords, FileField, PHOTO_ACCEPT, photoTypeOk } from '../cash/parts';

export const TaskBadge = makeStatusBadge<UpkeepStatus>({ REPORTED: 'warn', ASSIGNED: 'info', DONE: 'warn', CLOSED: 'ok', CANCELLED: 'muted' }, uk.status);
export const UrgencyBadge = makeStatusBadge<Urgency>({ LOW: 'muted', NORMAL: 'info', HIGH: 'warn', URGENT: 'danger' }, uk.urgency);

/** Who a task was given to, in words. */
export const assigneeText = (task: Pick<UpkeepTask, 'assignee'>) => (!task.assignee ? uk.nobody : task.assignee.kind === 'STAFF' ? task.assignee.name : uk.handyman(task.assignee.name));

/** A new problem at the branch, with a photo if there is one. */
function ReportDialog({ orgId, branchId, onClose, onDone }: { orgId: string; branchId: string; onClose: () => void; onDone: (r: { taskId: string; number: string }) => void }) {
  const [title, setTitle] = useState('');
  const [where, setWhere] = useState('');
  const [details, setDetails] = useState('');
  const [urgency, setUrgency] = useState<Urgency>('NORMAL');
  const [photo, setPhoto] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const errors = {
    title: title.trim().length >= 3 ? undefined : uk.titleError,
    where: where.trim().length >= 2 ? undefined : uk.whereError,
    photo: photo && !photoTypeOk(photo) ? uk.photoWrongType : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const r = await reportProblem(orgId, branchId, { title: title.trim(), where: where.trim(), details: details.trim(), urgency }, photo);
    onDone(r);
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={uk.reportTitle} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="title" label={uk.title} hint={uk.titleHint} value={title} onChange={setTitle} error={err('title')} />
        <TextField name="where" label={uk.where} hint={uk.whereHint} value={where} onChange={setWhere} error={err('where')} />
        <TextArea name="details" label={uk.details} value={details} onChange={setDetails} />
        <SelectField name="urgency" label={uk.urgencyLabel} value={urgency} onChange={setUrgency} options={URGENCIES.map((u) => ({ value: u, label: uk.urgency[u] }))} />
        <FileField name="photo.content" label={uk.photo} hint={uk.photoHint} file={photo} onChange={setPhoto} error={err('photo')} accept={PHOTO_ACCEPT} />
        <FormError error={error} />
        <div className="dialog-actions">
          <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
            {t.cancel}
          </button>
          <button type="submit" className="btn btn-filled" disabled={busy}>
            {busy ? t.saving : uk.report}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function TaskTable({ list }: { list: UpkeepTask[] }) {
  return (
    <TableWrap label={uk.listLabel}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{uk.colNumber}</th>
            <th scope="col">{uk.colWhat}</th>
            <th scope="col">{uk.colUrgency}</th>
            <th scope="col">{uk.colWho}</th>
            <th scope="col">{uk.colDue}</th>
            <th scope="col">{uk.colStatus}</th>
          </tr>
        </thead>
        <tbody>
          {list.map((task) => (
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
              <td>
                <UrgencyBadge status={task.urgency} />
              </td>
              <td>{assigneeText(task)}</td>
              <td className="nowrap">
                {task.dueOn ? dayWords(task.dueOn) : '—'}
                {task.overdue && <div className="small field-error">{uk.overdue}</div>}
              </td>
              <td>
                <TaskBadge status={task.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function BranchTasks({ orgId, branchId }: { orgId: string; branchId: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const asked = params.get('view');
  const view: UpkeepView = (VIEWS as readonly string[]).includes(asked ?? '') ? (asked as UpkeepView) : 'OPEN';
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const list = useAsync(() => listTasks(orgId, branchId, view), [orgId, branchId, view]);
  const rows = list.data?.tasks ?? [];
  const manager = list.data?.manager ?? false;
  return (
    <section className="section" aria-labelledby="upkeep-list">
      <div className="page-header-row">
        <h2 id="upkeep-list">{uk.listLabel}</h2>
        <div className="toolbar">
          <button type="button" className="btn btn-filled" onClick={() => setAdding(true)}>
            <Icon name="plus" /> {uk.report}
          </button>
        </div>
      </div>
      {list.data && <p className="muted">{manager ? uk.intro : uk.introStaff}</p>}
      {done && <Notice tone="ok">{done}</Notice>}
      <div className="toolbar">
        <SelectField label={uk.show} value={view} onChange={(v) => setParams(v === 'OPEN' ? {} : { view: v })} options={VIEWS.map((v) => ({ value: v, label: uk.views[v] }))} />
      </div>
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !rows.length ? (
        view === 'OPEN' || view === 'ALL' ? (
          <EmptyState icon="wrench" title={uk.empty} message={uk.emptyHint} />
        ) : (
          <p className="muted">{uk.emptyView}</p>
        )
      ) : (
        <TaskTable list={rows} />
      )}
      {adding && (
        <ReportDialog
          orgId={orgId}
          branchId={branchId}
          onClose={() => setAdding(false)}
          onDone={(r) => {
            setDone(uk.reported(r.number));
            navigate(paths.opsUpkeepTask(r.taskId));
          }}
        />
      )}
    </section>
  );
}

export function UpkeepPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{uk.nav}</PageTitle>
      </header>
      <NeedBranch>{(branchId) => <BranchTasks key={branchId} orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}
