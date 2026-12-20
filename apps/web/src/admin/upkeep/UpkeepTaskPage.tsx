// Branch work → Upkeep tasks → one task (docs/BRANCH_OPS.md §1): the problem and its photos, who it was given to and
// by when, and what the person may do now: give it to someone, mark it done with a photo, sign it off or reopen it,
// cancel it, record what it cost and (with Expenses on) raise the bill as an expense. Server: functions/src/upkeep.
import { Fragment, type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can as allowedTo } from '../../auth/claims';
import { addTaskPhoto, assignTask, cancelTask, fetchTaskPhoto, getTask, markTaskDone, reopenTask, setTaskCost, signOffTask, type UpkeepTask, upkeepStaff } from '../../data/upkeep';
import { moduleStateAt } from '../../data/modules';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { viewFiles } from '../../shared/fileView';
import { money, when } from '../../shared/format';
import { PhoneLink } from '../../shared/PhoneLink';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { uk } from '../../strings/upkeep';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords, FileField, paiseOf, PHOTO_ACCEPT, photoTypeOk } from '../cash/parts';
import { assigneeText, TaskBadge, UrgencyBadge } from './UpkeepPage';

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const PHONE = /^\+?[0-9 ]{8,16}$/;

function AssignDialog({ orgId, task, onClose, onDone }: { orgId: string; task: UpkeepTask; onClose: () => void; onDone: () => void }) {
  const staff = useAsync(() => upkeepStaff(orgId, task.branchId), [orgId, task.branchId]);
  const [kind, setKind] = useState<'STAFF' | 'HANDYMAN'>(task.assignee?.kind ?? 'STAFF');
  const [uid, setUid] = useState(task.assignee?.kind === 'STAFF' ? task.assignee.uid : '');
  const [name, setName] = useState(task.assignee?.kind === 'HANDYMAN' ? task.assignee.name : '');
  const [phone, setPhone] = useState(task.assignee?.kind === 'HANDYMAN' ? task.assignee.phone : '');
  const [dueOn, setDueOn] = useState(task.dueOn ?? todayIST());
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const people = staff.data ?? [];
  const chosen = uid || people[0]?.uid || '';
  const errors = {
    uid: kind === 'STAFF' && !chosen ? uk.staffNone : undefined,
    name: kind === 'HANDYMAN' && name.trim().length < 2 ? uk.handymanNameError : undefined,
    phone: kind === 'HANDYMAN' && !PHONE.test(phone.trim()) ? uk.handymanPhoneError : undefined,
    dueOn: isDay(dueOn) && dueOn >= todayIST() ? undefined : uk.dueError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await assignTask(orgId, task.taskId, kind === 'STAFF' ? { kind, uid: chosen } : { kind, name: name.trim(), phone: phone.trim() }, dueOn, note.trim());
    onDone();
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={uk.assignTitle(task.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <SelectField
          name="to.kind"
          label={uk.toKind}
          value={kind}
          onChange={setKind}
          options={[
            { value: 'STAFF', label: uk.toStaff },
            { value: 'HANDYMAN', label: uk.toHandyman },
          ]}
        />
        {kind === 'STAFF' ? (
          staff.loading && !staff.data ? (
            <SkeletonRows rows={1} />
          ) : (
            <SelectField name="to.uid" label={uk.staffLabel} value={chosen} onChange={setUid} options={people.map((p) => ({ value: p.uid, label: p.name }))} error={err('uid')} />
          )
        ) : (
          <>
            <TextField name="to.name" label={uk.handymanName} value={name} onChange={setName} error={err('name')} />
            <TextField name="to.phone" label={uk.handymanPhone} type="tel" value={phone} onChange={setPhone} error={err('phone')} />
          </>
        )}
        <TextField name="dueOn" label={uk.dueLabel} type="date" value={dueOn} onChange={setDueOn} error={err('dueOn')} />
        <TextField name="note" label={uk.assignNote} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={uk.assign} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function DoneDialog({ orgId, task, manager, onClose, onDone }: { orgId: string; task: UpkeepTask; manager: boolean; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [cost, setCost] = useState('');
  const [costNote, setCostNote] = useState('');
  const [touched, setTouched] = useState(false);
  const costMinor = cost.trim() ? paiseOf(cost) : null;
  const errors = {
    note: note.trim().length >= 3 ? undefined : uk.doneNoteError,
    photo: !photo ? uk.donePhotoError : !photoTypeOk(photo) ? uk.photoWrongType : undefined,
    cost: cost.trim() && costMinor === null ? uk.costError : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await markTaskDone(orgId, task.taskId, { note: note.trim(), photo, costMinor: manager ? costMinor : null, costNote: manager ? costNote.trim() : '' });
    onDone();
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={uk.doneTitle(task.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <TextArea name="note" label={uk.doneNoteLabel} value={note} onChange={setNote} error={err('note')} />
        <FileField name="photo.content" label={uk.donePhoto} hint={uk.donePhotoHint} file={photo} onChange={setPhoto} error={err('photo')} accept={PHOTO_ACCEPT} />
        {manager && (
          <>
            <TextField name="costMinor" label={uk.costLabel} hint={uk.costHint} value={cost} onChange={setCost} error={err('cost')} />
            <TextField name="costNote" label={uk.costNote} value={costNote} onChange={setCostNote} />
          </>
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={uk.markDone} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function SignOffDialog({ orgId, task, onClose, onDone }: { orgId: string; task: UpkeepTask; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, issues, submit } = useSubmit(async () => {
    await signOffTask(orgId, task.taskId, note.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={uk.signOffTitle(task.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{uk.signOffBody}</p>
        <TextField name="note" label={uk.signOffNote} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={uk.signOff} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function ReopenDialog({ orgId, task, onClose, onDone }: { orgId: string; task: UpkeepTask; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [dueOn, setDueOn] = useState('');
  const [touched, setTouched] = useState(false);
  const errors = { reason: reason.trim().length >= 3 ? undefined : t.required, dueOn: dueOn && !(isDay(dueOn) && dueOn >= todayIST()) ? uk.dueError : undefined };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await reopenTask(orgId, task.taskId, reason.trim(), dueOn || null);
    onDone();
    onClose();
  });
  return (
    <Dialog title={uk.reopenTitle(task.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{uk.reopenBody}</p>
        <TextField name="reason" label={t.reasonLabel} value={reason} onChange={setReason} error={touched ? errors.reason : undefined} />
        <TextField name="dueOn" label={uk.reopenNewDue} type="date" value={dueOn} onChange={setDueOn} error={touched ? errors.dueOn : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={uk.reopen} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function CostDialog({ orgId, task, onClose, onDone }: { orgId: string; task: UpkeepTask; onClose: () => void; onDone: () => void }) {
  const [cost, setCost] = useState(task.cost ? String(task.cost.amountMinor / 100) : '');
  const [note, setNote] = useState(task.cost?.note ?? '');
  const [touched, setTouched] = useState(false);
  const costMinor = paiseOf(cost);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (costMinor === null) return;
    await setTaskCost(orgId, task.taskId, costMinor, note.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={uk.costTitle(task.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="amountMinor" label={uk.costLabel} value={cost} onChange={setCost} error={touched && costMinor === null ? uk.costError : undefined} />
        <TextField name="note" label={uk.costNote} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={uk.setCost} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function PhotoDialog({ orgId, task, onClose, onDone }: { orgId: string; task: UpkeepTask; onClose: () => void; onDone: () => void }) {
  const [photo, setPhoto] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const problem = !photo || !photoTypeOk(photo) ? uk.photoWrongType : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (problem || !photo) return;
    await addTaskPhoto(orgId, task.taskId, photo);
    onDone();
    onClose();
  });
  return (
    <Dialog title={uk.addPhoto} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <FileField name="photo.content" label={uk.photo} hint={uk.photoHint} file={photo} onChange={setPhoto} error={touched ? problem : undefined} accept={PHOTO_ACCEPT} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={uk.addPhoto} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Expenses, opened with the task's bill filled in (the expense is raised and approved there as any other). */
export const expenseLinkFor = (task: Pick<UpkeepTask, 'number' | 'title' | 'where' | 'assignee' | 'cost'>) => {
  const q = new URLSearchParams({ new: '1', description: `${task.number}: ${task.title} (${task.where})` });
  if (task.assignee?.kind === 'HANDYMAN') q.set('vendor', task.assignee.name);
  if (task.cost) q.set('amount', String(task.cost.amountMinor / 100));
  return `${paths.adminExpenses}?${q.toString()}`;
};

type Open = 'assign' | 'done' | 'signOff' | 'reopen' | 'cancel' | 'cost' | 'photo' | null;

export function UpkeepTaskPage() {
  const { taskId = '' } = useParams();
  const { claims } = useAuth();
  const { org, branchName, modules } = useWorkspace();
  const one = useAsync(() => (org ? getTask(org.id, taskId) : Promise.resolve(null)), [org?.id, taskId]);
  const [open, setOpen] = useState<Open>(null);
  const [done, setDone] = useState<string | null>(null);
  if (!org) return <NoOrgState />;
  if (one.loading && !one.data) return <SkeletonRows />;
  const data = one.data;
  if (!data) return <ErrorState message={one.error ?? uk.notFound} onRetry={one.reload} />;
  const task = data.task;
  const { can } = data;
  const after = (note: string) => {
    setDone(note);
    one.reload();
  };
  const close = () => setOpen(null);
  const handyman = task.assignee?.kind === 'HANDYMAN' ? task.assignee : null;
  const fields: [string, ReactNode][] = [
    [uk.where, task.where],
    [uk.details, task.details || null],
    [uk.urgencyLabel, <UrgencyBadge key="u" status={task.urgency} />],
    [uk.reportedBy, task.reportedBy.name],
    [uk.reportedOn, task.createdAt ? when(task.createdAt) : null],
    [
      uk.givenTo,
      task.assignee ? (
        <>
          {assigneeText(task)}
          {handyman && (
            <>
              {' · '}
              <PhoneLink number={handyman.phone} name={handyman.name} />
            </>
          )}
        </>
      ) : null,
    ],
    [uk.dueOn, task.dueOn ? `${dayWords(task.dueOn)}${task.overdue ? ` · ${uk.overdue}` : ''}` : null],
    [uk.assignedBy, task.assignedBy?.name ?? null],
    [uk.doneBy, task.done ? `${task.done.by.name}${task.done.at ? ` · ${when(task.done.at)}` : ''}` : null],
    [uk.doneNote, task.done?.note || null],
    [uk.cost, task.cost ? `${uk.costBy(money(task.cost.amountMinor), task.cost.by.name)}${task.cost.note ? ` · ${task.cost.note}` : ''}` : null],
    [uk.signedOffBy, task.signedOff ? `${task.signedOff.by.name}${task.signedOff.at ? ` · ${when(task.signedOff.at)}` : ''}${task.signedOff.note ? ` · ${task.signedOff.note}` : ''}` : null],
    [uk.cancelledBy, task.cancelled ? `${task.cancelled.by.name} · ${task.cancelled.reason}` : null],
    [uk.reopenedLabel, task.reopened ? uk.reopenedTimes(task.reopened) : null],
  ];
  // The bill, raised as an expense by someone who raises them at the branch, where Expenses is on.
  const expenseOn = moduleStateAt(modules, 'expenses', task.branchId) === 'ON' && allowedTo(claims, 'expenses.submit', org.id, task.branchId);
  const billable = expenseOn && (task.status === 'DONE' || task.status === 'CLOSED');
  const openPhoto = (photoId: string) => {
    const shown = data.photos.map((p) => ({ key: p.photoId, name: `${task.number} · ${uk.photoStage[p.stage]}`, load: () => fetchTaskPhoto(org.id, task.taskId, p.photoId) }));
    const at = shown.findIndex((p) => p.key === photoId);
    void viewFiles([...shown.slice(at), ...shown.slice(0, at)]);
  };
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <p className="muted small">
            <Link to={paths.opsUpkeep}>{uk.back}</Link>
          </p>
          <h1>
            {task.number} <TaskBadge status={task.status} />
          </h1>
          <p className="muted">
            {task.title} · {branchName(task.branchId)}
          </p>
        </div>
        <div className="toolbar">
          {can.assign && (
            <button type="button" className="btn btn-filled" onClick={() => setOpen('assign')}>
              {task.assignee ? uk.reassign : uk.assign}
            </button>
          )}
          {can.markDone && (
            <button type="button" className="btn btn-filled" onClick={() => setOpen('done')}>
              {uk.markDone}
            </button>
          )}
          {can.signOff && (
            <button type="button" className="btn btn-filled" onClick={() => setOpen('signOff')}>
              {uk.signOff}
            </button>
          )}
          {can.reopen && (
            <button type="button" className="btn btn-outlined" onClick={() => setOpen('reopen')}>
              {uk.reopen}
            </button>
          )}
          {can.setCost && (
            <button type="button" className="btn btn-outlined" onClick={() => setOpen('cost')}>
              {uk.setCost}
            </button>
          )}
          {can.cancel && (
            <button type="button" className="btn btn-outlined" onClick={() => setOpen('cancel')}>
              {uk.cancel}
            </button>
          )}
        </div>
      </header>
      {done && <Notice tone="ok">{done}</Notice>}
      {task.overdue && <Notice tone="warn">{uk.overdue}</Notice>}
      <section className="card" aria-labelledby="task-details">
        <h2 id="task-details" className="h3">
          {uk.detailsTitle}
        </h2>
        <dl className="facts">
          {fields
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <Fragment key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </Fragment>
            ))}
        </dl>
        {billable && (
          <p>
            <Link className="btn btn-outlined" to={expenseLinkFor(task)}>
              {uk.raiseExpense}
            </Link>{' '}
            <span className="muted small">{uk.raiseExpenseHint}</span>
          </p>
        )}
      </section>
      <section className="card" aria-labelledby="task-photos">
        <div className="page-header-row">
          <h2 id="task-photos" className="h3">
            {uk.photosTitle}
          </h2>
          {can.addPhoto && (
            <button type="button" className="btn btn-outlined" onClick={() => setOpen('photo')}>
              {uk.addPhoto}
            </button>
          )}
        </div>
        {data.photos.length ? (
          <ul className="plain-list">
            {data.photos.map((p) => (
              <li key={p.photoId}>
                <button type="button" className="btn btn-text" onClick={() => openPhoto(p.photoId)} aria-label={uk.openPhoto(p.fileName)}>
                  {uk.photoStage[p.stage]}: {p.fileName}
                </button>{' '}
                <span className="muted small">{p.by}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">{uk.noPhotos}</p>
        )}
      </section>
      {open === 'assign' && <AssignDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.assigned)} />}
      {open === 'done' && <DoneDialog orgId={org.id} task={task} manager={can.recordCost} onClose={close} onDone={() => after(uk.doneSaved)} />}
      {open === 'signOff' && <SignOffDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.signedOff)} />}
      {open === 'reopen' && <ReopenDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.reopened)} />}
      {open === 'cost' && <CostDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.costSaved)} />}
      {open === 'photo' && <PhotoDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.photoAdded)} />}
      {open === 'cancel' && (
        <ConfirmWithReason
          title={uk.cancelTitle(task.number)}
          body={uk.cancelBody}
          confirmLabel={uk.cancel}
          onClose={close}
          onConfirm={async (reason) => {
            await cancelTask(org.id, task.taskId, reason);
            close();
            after(uk.cancelled);
          }}
        />
      )}
    </>
  );
}
