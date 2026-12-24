// Facility → one task (docs/FACILITY.md §3): what is wrong and where, its category, priority, due date and asset, who
// does it, its steps, photos and activity with comments; and what the person may do now: make a report a task or set
// it aside, give it to someone, change it, start it, put it on hold, mark it done with a photo, attest it or send it
// back, cancel it, record what it cost and (where bills are raised) raise the bill. Server: functions/src/upkeep.
import { Fragment, type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can as allowedTo } from '../../auth/claims';
import {
  addTaskPhoto,
  assignTask,
  cancelTask,
  commentOnTask,
  editSubtasks,
  fetchTaskPhoto,
  getTask,
  holdTask,
  makeTask,
  markTaskDone,
  reopenTask,
  setAsideReport,
  setTaskCost,
  signOffTask,
  startTask,
  tickSubtask,
  type UpkeepTask,
  updateTask,
  type Urgency,
} from '../../data/upkeep';
import { inUse, moduleStateAt } from '../../data/modules';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { viewFiles } from '../../shared/fileView';
import { money, when } from '../../shared/format';
import { PhoneLink } from '../../shared/PhoneLink';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { uk } from '../../strings/upkeep';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useControl } from '../useControl';
import { useWorkspace } from '../Workspace';
import { dayWords, FileField, paiseOf, PHOTO_ACCEPT, photoTypeOk } from '../cash/parts';
import { AssetField, assigneeText, CategoryField, categoryText, isDay, PriorityField, stepLines, StepsField, TaskBadge, UrgencyBadge, useAssignee } from './parts';

/** A report made a task (a manager): its priority, category, due date, asset, who does it and its steps. */
function MakeTaskDialog({ orgId, task, onClose, onDone }: { orgId: string; task: UpkeepTask; onClose: () => void; onDone: () => void }) {
  const { facilityCategories } = useControl();
  const [urgency, setUrgency] = useState<Urgency>(task.urgency);
  const [category, setCategory] = useState(task.category ?? '');
  const [dueOn, setDueOn] = useState('');
  const [assetId, setAssetId] = useState('');
  const [steps, setSteps] = useState('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const who = useAssignee(orgId, task.branchId, null, true);
  const errors = { dueOn: dueOn && !(isDay(dueOn) && dueOn >= todayIST()) ? uk.dueError : undefined, to: who.error };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await makeTask(orgId, task.taskId, { urgency, category: category || null, dueOn: dueOn || null, assetId: assetId || null, to: who.to, subtasks: stepLines(steps), note: note.trim() });
    onDone();
    onClose();
  });
  return (
    <Dialog title={uk.makeTitle(task.number)} subtitle={task.title} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{uk.makeIntro}</p>
        <PriorityField value={urgency} onChange={setUrgency} />
        <CategoryField list={facilityCategories} value={category} onChange={setCategory} />
        <TextField name="dueOn" label={uk.dueLabel} hint={uk.dueHint} type="date" value={dueOn} onChange={setDueOn} error={touched ? errors.dueOn : undefined} />
        <AssetField orgId={orgId} branchId={task.branchId} value={assetId} onChange={setAssetId} />
        {who.fields(touched)}
        <StepsField value={steps} onChange={setSteps} />
        <TextField name="note" label={uk.noteLabel} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={uk.makeTask} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function AssignDialog({ orgId, task, onClose, onDone }: { orgId: string; task: UpkeepTask; onClose: () => void; onDone: () => void }) {
  const [dueOn, setDueOn] = useState('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const who = useAssignee(orgId, task.branchId, task.assignee, true);
  const errors = { dueOn: dueOn && !(isDay(dueOn) && dueOn >= todayIST()) ? uk.dueError : undefined, to: who.error };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await assignTask(orgId, task.taskId, who.to, dueOn || null, note.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={uk.assignTitle(task.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        {who.fields(touched)}
        <TextField name="dueOn" label={uk.dueLabel} hint={uk.assignDueHint} type="date" value={dueOn} onChange={setDueOn} error={touched ? errors.dueOn : undefined} />
        <TextField name="note" label={uk.assignNote} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={uk.assign} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function EditDialog({ orgId, task, onClose, onDone }: { orgId: string; task: UpkeepTask; onClose: () => void; onDone: () => void }) {
  const { facilityCategories } = useControl();
  const [title, setTitle] = useState(task.title);
  const [where, setWhere] = useState(task.where);
  const [details, setDetails] = useState(task.details);
  const [urgency, setUrgency] = useState<Urgency>(task.urgency);
  const [category, setCategory] = useState(task.category ?? '');
  const [dueOn, setDueOn] = useState(task.dueOn ?? '');
  const [assetId, setAssetId] = useState(task.asset?.assetId ?? '');
  const [touched, setTouched] = useState(false);
  const errors = {
    title: title.trim().length >= 3 ? undefined : uk.titleError,
    where: where.trim().length >= 2 ? undefined : uk.whereError,
    dueOn: isDay(dueOn) ? undefined : uk.editDueError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await updateTask(orgId, task.taskId, { title: title.trim(), where: where.trim(), details: details.trim(), urgency, category: category || null, dueOn, assetId: assetId || null });
    onDone();
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={uk.editTitle(task.number)} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="title" label={uk.title} value={title} onChange={setTitle} error={err('title')} />
        <TextField name="where" label={uk.where} value={where} onChange={setWhere} error={err('where')} />
        <TextArea name="details" label={uk.details} value={details} onChange={setDetails} />
        <PriorityField value={urgency} onChange={setUrgency} />
        <CategoryField list={facilityCategories} value={category} onChange={setCategory} />
        <TextField name="dueOn" label={uk.dueOn} type="date" value={dueOn} onChange={setDueOn} error={err('dueOn')} />
        <AssetField orgId={orgId} branchId={task.branchId} value={assetId} onChange={setAssetId} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function StepsDialog({ orgId, task, onClose, onDone }: { orgId: string; task: UpkeepTask; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState(task.subtasks.map((s) => s.text).join('\n'));
  const { busy, error, issues, submit } = useSubmit(async () => {
    // A step kept as it was keeps its id, so it stays ticked; a changed or new one starts not done.
    const old = new Map(task.subtasks.map((s) => [s.text, s.id]));
    await editSubtasks(
      orgId,
      task.taskId,
      stepLines(text).map((line) => ({ id: old.get(line) ?? null, text: line })),
    );
    onDone();
    onClose();
  });
  return (
    <Dialog title={uk.editSteps} subtitle={task.number} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <StepsField value={text} onChange={setText} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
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

/** Purchases & payments → Bills, opened with the task's bill filled in (added and paid there as any other). */
export const expenseLinkFor = (task: Pick<UpkeepTask, 'number' | 'title' | 'where' | 'assignee' | 'cost'>) => {
  const q = new URLSearchParams({ new: '1', description: `${task.number}: ${task.title} (${task.where})` });
  if (task.assignee?.kind === 'HANDYMAN') q.set('vendor', task.assignee.name);
  if (task.cost) q.set('amount', String(task.cost.amountMinor / 100));
  q.set('tab', 'bills');
  return `${paths.adminFinance}?${q.toString()}`;
};

type Open = 'make' | 'setAside' | 'assign' | 'edit' | 'hold' | 'steps' | 'done' | 'signOff' | 'reopen' | 'cancel' | 'cost' | 'photo' | null;

/** The task's steps: ticked off by whoever works on it. */
function Steps({ orgId, task, mayTick, onChanged }: { orgId: string; task: UpkeepTask; mayTick: boolean; onChanged: () => void }) {
  const action = useAction();
  if (!task.subtasks.length) return <p className="muted">{uk.noSteps}</p>;
  return (
    <>
      <ul className="plain-list">
        {task.subtasks.map((step) => (
          <li key={step.id}>
            {mayTick ? (
              <label className="check">
                <input
                  type="checkbox"
                  checked={step.done}
                  disabled={action.busy}
                  onChange={(e) => void action.run(() => tickSubtask(orgId, task.taskId, step.id, e.target.checked).then(onChanged), step.id)}
                />{' '}
                {step.text}
              </label>
            ) : (
              <span>
                {step.done ? <span className="sr-only">{uk.stepDone(step.text)}</span> : null}
                <span aria-hidden={step.done || undefined}>
                  {step.done ? '✓ ' : '○ '}
                  {step.text}
                </span>
              </span>
            )}
          </li>
        ))}
      </ul>
      <FormError error={action.error} />
    </>
  );
}

/** What happened to the task, and the comments, oldest first; a new comment for those who may write one. */
function Activity({
  orgId,
  task,
  items,
  mayComment,
  onAdded,
}: {
  orgId: string;
  task: UpkeepTask;
  items: { id: string; event: string; text: string; by: string | null; at: string | null }[];
  mayComment: boolean;
  onAdded: () => void;
}) {
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    setSaved(false);
    if (!text.trim()) return;
    await commentOnTask(orgId, task.taskId, text.trim());
    setText('');
    setTouched(false);
    setSaved(true);
    onAdded();
  });
  return (
    <>
      {items.length ? (
        <ol className="plain-list activity">
          {items.map((a) => (
            <li key={a.id} className={a.event === 'COMMENT' ? 'activity-comment' : undefined}>
              <span>{a.text}</span> <span className="muted small">{uk.activityBy(a.by, a.at ? when(a.at) : '')}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted">{uk.noActivity}</p>
      )}
      {mayComment && (
        <Form onSubmit={submit} issues={issues}>
          <TextArea name="text" label={uk.commentLabel} hint={uk.commentHint} value={text} onChange={setText} rows={2} error={touched && !text.trim() ? uk.commentError : undefined} />
          <FormError error={error} />
          <p role="status" className={saved ? 'muted small' : 'sr-only'}>
            {saved ? uk.commentAdded : ''}
          </p>
          <button type="submit" className="btn btn-outlined" disabled={busy}>
            {busy ? t.saving : uk.addComment}
          </button>
        </Form>
      )}
    </>
  );
}

export function UpkeepTaskPage() {
  const { taskId = '' } = useParams();
  const { claims } = useAuth();
  const { org, branchName, modules } = useWorkspace();
  const { facilityCategories } = useControl();
  const one = useAsync(() => (org ? getTask(org.id, taskId) : Promise.resolve(null)), [org?.id, taskId]);
  const [open, setOpen] = useState<Open>(null);
  const [done, setDone] = useState<string | null>(null);
  const starting = useAction();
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
  const stamp = (d: { by: { name: string }; at: string | null } | null) => (d ? `${d.by.name}${d.at ? ` · ${when(d.at)}` : ''}` : null);
  const fields: [string, ReactNode][] = [
    [uk.where, task.where],
    [uk.details, task.details || null],
    [uk.priorityLabel, <UrgencyBadge key="u" status={task.urgency} />],
    [uk.categoryLabel, task.category ? categoryText(facilityCategories, task.category) : null],
    [uk.asset, task.asset ? uk.assetText(task.asset.tag, task.asset.name) : null],
    [uk.reportedBy, task.fromReport ? `${task.reportedBy.name} · ${uk.fromReport}` : task.reportedBy.name],
    [uk.reportedOn, task.createdAt ? when(task.createdAt) : null],
    [
      uk.givenTo,
      task.status === 'REPORTED' || task.status === 'SET_ASIDE' ? null : (
        <>
          {assigneeText(task)}
          {handyman && (
            <>
              {' · '}
              <PhoneLink number={handyman.phone} name={handyman.name} />
            </>
          )}
        </>
      ),
    ],
    [uk.dueOn, task.dueOn ? `${dayWords(task.dueOn)}${task.overdue ? ` · ${uk.overdue}` : ''}` : null],
    [uk.assignedBy, task.assignedBy?.name ?? null],
    [uk.onHold, task.status === 'ON_HOLD' && task.hold ? uk.holdBy(task.hold.by.name, task.hold.reason) : null],
    [uk.setAsideLabel, task.setAside ? `${task.setAside.reason} (${task.setAside.by.name})` : null],
    [uk.doneBy, stamp(task.done)],
    [uk.doneNote, task.done?.note || null],
    [uk.attestByLabel, task.status === 'DONE' && task.attestBy ? dayWords(task.attestBy) : null],
    [uk.cost, task.cost ? `${uk.costBy(money(task.cost.amountMinor), task.cost.by.name)}${task.cost.note ? ` · ${task.cost.note}` : ''}` : null],
    [uk.signedOffBy, task.signedOff ? `${stamp(task.signedOff)}${task.signedOff.note ? ` · ${task.signedOff.note}` : ''}` : null],
    [uk.unattestedOn, task.unattested ? dayWords(task.unattested.on) : null],
    [uk.cancelledBy, task.cancelled ? `${task.cancelled.by.name} · ${task.cancelled.reason}` : null],
    [uk.reopenedLabel, task.reopened ? uk.reopenedTimes(task.reopened) : null],
  ];
  // The bill, raised by someone who raises bills at the branch, where Purchases & payments is on.
  const expenseOn = inUse(moduleStateAt(modules, 'expenses', task.branchId)) && allowedTo(claims, 'expenses.submit', org.id, task.branchId);
  const billable = expenseOn && (task.status === 'DONE' || task.status === 'CLOSED' || task.status === 'CLOSED_UNATTESTED');
  const openPhoto = (photoId: string) => {
    const shown = data.photos.map((p) => ({ key: p.photoId, name: `${task.number} · ${uk.photoStage[p.stage]}`, load: () => fetchTaskPhoto(org.id, task.taskId, p.photoId) }));
    const at = shown.findIndex((p) => p.key === photoId);
    void viewFiles([...shown.slice(at), ...shown.slice(0, at)]);
  };
  const start = () => void starting.run(() => startTask(org.id, task.taskId).then(() => after(uk.started)));
  const button = (show: boolean, label: string, onClick: () => void, filled = false) =>
    show && (
      <button type="button" className={`btn ${filled ? 'btn-filled' : 'btn-outlined'}`} onClick={onClick} disabled={starting.busy}>
        {label}
      </button>
    );
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <p className="muted small">
            <Link to={paths.opsFacility}>{uk.back}</Link>
          </p>
          <h1>
            {task.number} <TaskBadge status={task.status} />
          </h1>
          <p className="muted">
            {task.title} · {branchName(task.branchId)}
          </p>
        </div>
        <div className="toolbar">
          {button(can.triage, uk.makeTask, () => setOpen('make'), true)}
          {button(can.triage, uk.setAside, () => setOpen('setAside'))}
          {button(can.start, task.status === 'ON_HOLD' ? uk.resume : uk.start, start, true)}
          {button(can.markDone, uk.markDone, () => setOpen('done'), true)}
          {button(can.signOff, uk.signOff, () => setOpen('signOff'), true)}
          {button(can.reopen, uk.reopen, () => setOpen('reopen'))}
          {button(can.hold, uk.hold, () => setOpen('hold'))}
          {button(can.assign, task.assignee ? uk.reassign : uk.assign, () => setOpen('assign'))}
          {button(can.edit, uk.edit, () => setOpen('edit'))}
          {button(can.setCost, uk.setCost, () => setOpen('cost'))}
          {button(can.cancel, uk.cancel, () => setOpen('cancel'))}
        </div>
      </header>
      <FormError error={starting.error} />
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
      {(task.subtasks.length > 0 || can.edit) && (
        <section className="card" aria-labelledby="task-steps">
          <div className="page-header-row">
            <h2 id="task-steps" className="h3">
              {uk.stepsTitle}
            </h2>
            {can.edit && (
              <button type="button" className="btn btn-outlined" onClick={() => setOpen('steps')}>
                {uk.editSteps}
              </button>
            )}
          </div>
          <Steps orgId={org.id} task={task} mayTick={can.tick} onChanged={one.reload} />
        </section>
      )}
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
                <button type="button" className="btn btn-text" onClick={() => openPhoto(p.photoId)}>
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
      <section className="card" aria-labelledby="task-activity">
        <h2 id="task-activity" className="h3">
          {uk.activityTitle}
        </h2>
        <Activity orgId={org.id} task={task} items={data.activity} mayComment={can.comment} onAdded={one.reload} />
      </section>
      {open === 'make' && <MakeTaskDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.madeTask)} />}
      {open === 'assign' && <AssignDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.assigned)} />}
      {open === 'edit' && <EditDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.edited)} />}
      {open === 'steps' && <StepsDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.stepsSaved)} />}
      {open === 'done' && <DoneDialog orgId={org.id} task={task} manager={can.recordCost} onClose={close} onDone={() => after(uk.doneSaved)} />}
      {open === 'signOff' && <SignOffDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.signedOff)} />}
      {open === 'reopen' && <ReopenDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.reopened)} />}
      {open === 'cost' && <CostDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.costSaved)} />}
      {open === 'photo' && <PhotoDialog orgId={org.id} task={task} onClose={close} onDone={() => after(uk.photoAdded)} />}
      {open === 'setAside' && (
        <ConfirmWithReason
          title={uk.setAsideTitle(task.number)}
          body={uk.setAsideBody}
          confirmLabel={uk.setAside}
          onClose={close}
          onConfirm={async (reason) => {
            await setAsideReport(org.id, task.taskId, reason);
            close();
            after(uk.setAsideDone);
          }}
        />
      )}
      {open === 'hold' && (
        <ConfirmWithReason
          title={uk.holdTitle(task.number)}
          body={uk.holdBody}
          confirmLabel={uk.hold}
          onClose={close}
          onConfirm={async (reason) => {
            await holdTask(org.id, task.taskId, reason);
            close();
            after(uk.held);
          }}
        />
      )}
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
