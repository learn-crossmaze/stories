// One incident (docs/INCIDENTS.md): what was recorded, the people involved, who handles it, its follow-up actions,
// photos and files, restricting it, closing it with an outcome and opening it again. Opening this page and each file
// is recorded in the audit log by the server. Notices about an incident link here (LINKS.incidents).
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import {
  addFollowUp,
  addIncidentFile,
  assignIncident,
  closeIncident,
  type FollowUp,
  getIncident,
  type Incident,
  type IncidentFile,
  incidentStaff,
  MAX_INCIDENT_FILE_BYTES,
  openIncidentFile,
  removeFollowUp,
  removeIncidentFile,
  reopenIncident,
  restrictIncident,
  setFollowUpDone,
} from '../../data/incidents';
import { todayIST } from '../../shared/dates';
import { when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { paths } from '../../paths';
import { inc } from '../../strings/incidents';
import { dayWords, FileField, fileTypeOk } from '../cash/parts';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { choiceWords } from '../../data/control';
import { useControl } from '../useControl';
import { useWorkspace } from '../Workspace';
import { IncidentDialog } from './IncidentForm';
import { SEVERITY_TONE, STATUS_TONE } from './IncidentsPage';

function StaffPick({
  orgId,
  incidentId,
  value,
  onChange,
  label,
  error,
  name,
}: {
  orgId: string;
  incidentId: string;
  value: string;
  onChange: (v: string) => void;
  label: string;
  error?: string;
  name: string;
}) {
  const staff = useAsync(() => incidentStaff(orgId, incidentId), [orgId, incidentId]);
  return (
    <SelectField
      name={name}
      label={label}
      value={value}
      onChange={onChange}
      options={[{ value: '', label: staff.loading ? '…' : inc.pickStaff }, ...(staff.data ?? []).map((s) => ({ value: s.uid, label: s.name }))]}
      error={error ?? staff.error ?? undefined}
    />
  );
}

function AssignDialog({ orgId, incident, onClose, onDone }: { orgId: string; incident: Incident; onClose: () => void; onDone: () => void }) {
  const [uid, setUid] = useState(incident.handler?.uid ?? '');
  const [touched, setTouched] = useState(false);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!uid) return;
    await assignIncident(orgId, incident.id, uid);
    onDone();
    onClose();
  });
  return (
    <Dialog title={inc.assignTitle} subtitle={inc.assignIntro} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <StaffPick name="handlerUid" orgId={orgId} incidentId={incident.id} value={uid} onChange={setUid} label={inc.handler} error={touched && !uid ? inc.pickStaffError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={inc.assign} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function ActionDialog({ orgId, incident, onClose, onDone }: { orgId: string; incident: Incident; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ text: '', ownerUid: '', dueOn: todayIST() });
  const [touched, setTouched] = useState(false);
  const problems = {
    text: f.text.trim().length >= 3 ? undefined : inc.actionTextError,
    ownerUid: f.ownerUid ? undefined : inc.pickStaffError,
    dueOn: /^\d{4}-\d{2}-\d{2}$/.test(f.dueOn) ? undefined : inc.dueError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(problems).some(Boolean)) return;
    await addFollowUp(orgId, incident.id, { ...f, text: f.text.trim() });
    onDone();
    onClose();
  });
  const err = (k: keyof typeof problems) => (touched ? problems[k] : undefined);
  return (
    <Dialog title={inc.addActionTitle} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="text" label={inc.actionText} value={f.text} onChange={(text) => setF((s) => ({ ...s, text }))} error={err('text')} />
        <StaffPick name="ownerUid" orgId={orgId} incidentId={incident.id} value={f.ownerUid} onChange={(ownerUid) => setF((s) => ({ ...s, ownerUid }))} label={inc.owner} error={err('ownerUid')} />
        <TextField name="dueOn" type="date" label={inc.dueOn} value={f.dueOn} onChange={(dueOn) => setF((s) => ({ ...s, dueOn }))} error={err('dueOn')} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={inc.addAction} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function CloseDialog({ orgId, incident, onClose, onDone }: { orgId: string; incident: Incident; onClose: () => void; onDone: () => void }) {
  const [outcome, setOutcome] = useState('');
  const [touched, setTouched] = useState(false);
  const bad = outcome.trim().length < 5;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (bad) return;
    await closeIncident(orgId, incident.id, outcome.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={inc.closeTitle} subtitle={inc.closeIntro} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <TextArea name="outcome" label={inc.outcome} value={outcome} onChange={setOutcome} rows={3} error={touched && bad ? inc.outcomeError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={inc.close} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function FileDialog({ orgId, incident, onClose, onDone }: { orgId: string; incident: Incident; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const bad = !file || !fileTypeOk(file) || file.size > MAX_INCIDENT_FILE_BYTES;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (bad || !file) return;
    await addIncidentFile(orgId, incident.id, file);
    onDone();
    onClose();
  });
  return (
    <Dialog title={inc.addFile} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <FileField name="file.content" label={inc.file} hint={inc.fileHint} file={file} onChange={setFile} error={touched && bad ? inc.fileError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={inc.addFile} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

type Open = { kind: 'edit' | 'assign' | 'action' | 'close' | 'file' | 'reopen' | 'restrict' } | { kind: 'removeAction'; action: FollowUp } | { kind: 'removeFile'; file: IncidentFile } | null;

function Body({ orgId, incidentId }: { orgId: string; incidentId: string }) {
  const { branchName } = useWorkspace();
  const { incidentKinds } = useControl();
  const { user } = useAuth();
  const got = useAsync(() => getIncident(orgId, incidentId), [orgId, incidentId]);
  const [open, setOpen] = useState<Open>(null);
  const [message, setMessage] = useState<string | null>(null);
  const act = useAction();
  if (got.loading && !got.data) return <SkeletonRows />;
  if (got.error && !got.data) return <ErrorState message={got.error} onRetry={got.reload} />;
  if (!got.data) return null;
  const { incident: i, files, can } = got.data;
  const done = () => {
    setMessage(inc.done);
    got.reload();
  };
  const close = () => setOpen(null);
  const today = todayIST();
  const toggle = (a: FollowUp) =>
    void act.run(async () => {
      await setFollowUpDone(orgId, i.id, a.id, !a.done);
      done();
    }, a.id);
  const view = (f: IncidentFile) => void act.run(() => openIncidentFile(orgId, i.id, f.id), f.id);
  return (
    <>
      <header className="page-header">
        <p>
          <Link to={paths.adminIncidents}>{inc.back}</Link>
        </p>
        <h1>
          {i.number} · {choiceWords(inc.kind, incidentKinds, i.kind)}
        </h1>
        <p className="row">
          <Badge tone={STATUS_TONE[i.status]}>{inc.status[i.status]}</Badge>
          <Badge tone={SEVERITY_TONE[i.severity]}>{inc.severity[i.severity]}</Badge>
          {i.restricted && <Badge tone="warn">{inc.restricted}</Badge>}
        </p>
        <p className="muted small">{i.restricted ? inc.restrictedHint : inc.openedAudited}</p>
      </header>
      {message && <Notice tone="ok">{message}</Notice>}
      {act.error && <Notice tone="error">{act.error}</Notice>}
      <div className="row">
        {can.edit && (
          <button type="button" className="btn btn-outlined" onClick={() => setOpen({ kind: 'edit' })}>
            {inc.edit}
          </button>
        )}
        {can.manage && i.status !== 'CLOSED' && (
          <button type="button" className="btn btn-outlined" onClick={() => setOpen({ kind: 'assign' })}>
            {i.handler ? inc.reassign : inc.assign}
          </button>
        )}
        {can.handle && (
          <button type="button" className="btn btn-filled" onClick={() => setOpen({ kind: 'close' })}>
            {inc.close}
          </button>
        )}
        {can.manage && i.status === 'CLOSED' && (
          <button type="button" className="btn btn-outlined" onClick={() => setOpen({ kind: 'reopen' })}>
            {inc.reopen}
          </button>
        )}
        {can.restrict && (
          <button type="button" className="btn btn-text" onClick={() => setOpen({ kind: 'restrict' })}>
            {i.restricted ? inc.unrestrict : inc.restrict}
          </button>
        )}
      </div>

      <section className="card">
        <h2>{inc.facts}</h2>
        <dl className="facts">
          <dt>{inc.branch}</dt>
          <dd>{branchName(i.branchId)}</dd>
          <dt>{inc.happened}</dt>
          <dd>
            {dayWords(i.occurredOn)} {i.occurredAt} · {i.place}
          </dd>
          <dt>{inc.reportedBy}</dt>
          <dd>
            {i.reportedBy.name}, {when(i.createdAt)}
          </dd>
          <dt>{inc.handler}</dt>
          <dd>{i.handler?.name ?? inc.nobody}</dd>
          <dt>{inc.people}</dt>
          <dd>{i.people.length ? i.people.map((p) => `${p.name} (${inc.personKind[p.kind]})`).join(', ') : '—'}</dd>
        </dl>
        <h3>{inc.description}</h3>
        <p className="note-text">{i.description}</p>
        {i.actionTaken && (
          <>
            <h3>{inc.actionTaken}</h3>
            <p className="note-text">{i.actionTaken}</p>
          </>
        )}
        {i.status === 'CLOSED' && (
          <>
            <h3>{inc.outcomeShown}</h3>
            <p className="note-text">{i.outcome}</p>
            <p className="muted small">{inc.closedOn(when(i.closedAt), i.closedBy?.name ?? '—')}</p>
          </>
        )}
      </section>

      <section className="card">
        <h2>{inc.actionsTitle}</h2>
        {!i.actions.length ? (
          <p className="muted">{inc.noActions}</p>
        ) : (
          <ul>
            {i.actions.map((a) => (
              <li key={a.id}>
                <strong>{a.text}</strong> · {a.owner.name} · {inc.due(dayWords(a.dueOn))} {!a.done && a.dueOn < today && <Badge tone="danger">{inc.overdue}</Badge>}
                {a.done && <div className="muted small">{inc.doneBy(a.doneBy?.name ?? '—', when(a.doneAt))}</div>}
                {i.status !== 'CLOSED' && (can.handle || a.owner.uid === user?.uid) && (
                  <div className="row">
                    <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => toggle(a)}>
                      {a.done ? inc.markNotDone : inc.markDone}
                    </button>
                    {can.handle && (
                      <button type="button" className="btn btn-text" onClick={() => setOpen({ kind: 'removeAction', action: a })}>
                        {inc.removeAction}
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {can.handle && (
          <button type="button" className="btn btn-outlined" onClick={() => setOpen({ kind: 'action' })}>
            {inc.addAction}
          </button>
        )}
      </section>

      <section className="card">
        <h2>{inc.filesTitle}</h2>
        {!files.length ? (
          <p className="muted">{inc.noFiles}</p>
        ) : (
          <ul>
            {files.map((f) => (
              <li key={f.id}>
                <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => view(f)}>
                  {inc.openFile(f.fileName)}
                </button>{' '}
                <span className="muted small">{inc.addedBy(f.addedBy.name, when(f.addedAt))}</span>
                {can.handle && (
                  <button type="button" className="btn btn-text" onClick={() => setOpen({ kind: 'removeFile', file: f })}>
                    {inc.removeFile(f.fileName)}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {can.addFile && (
          <button type="button" className="btn btn-outlined" onClick={() => setOpen({ kind: 'file' })}>
            {inc.addFile}
          </button>
        )}
      </section>

      {open?.kind === 'edit' && <IncidentDialog orgId={orgId} branchId={i.branchId} incident={i} onClose={close} onDone={done} />}
      {open?.kind === 'assign' && <AssignDialog orgId={orgId} incident={i} onClose={close} onDone={done} />}
      {open?.kind === 'action' && <ActionDialog orgId={orgId} incident={i} onClose={close} onDone={done} />}
      {open?.kind === 'close' && <CloseDialog orgId={orgId} incident={i} onClose={close} onDone={done} />}
      {open?.kind === 'file' && <FileDialog orgId={orgId} incident={i} onClose={close} onDone={done} />}
      {open?.kind === 'reopen' && (
        <ConfirmWithReason
          title={inc.reopen}
          body={inc.reopenBody}
          confirmLabel={inc.reopen}
          onClose={close}
          onConfirm={async (reason) => {
            await reopenIncident(orgId, i.id, reason);
            close();
            done();
          }}
        />
      )}
      {open?.kind === 'restrict' && (
        <ConfirmWithReason
          title={i.restricted ? inc.unrestrict : inc.restrict}
          body={i.restricted ? inc.unrestrictBody : inc.restrictBody}
          confirmLabel={i.restricted ? inc.unrestrict : inc.restrict}
          onClose={close}
          onConfirm={async (reason) => {
            await restrictIncident(orgId, i.id, !i.restricted, reason);
            close();
            done();
          }}
        />
      )}
      {open?.kind === 'removeAction' && (
        <ConfirmWithReason
          title={inc.removeAction}
          body={inc.removeActionBody}
          confirmLabel={inc.removeAction}
          onClose={close}
          onConfirm={async (reason) => {
            await removeFollowUp(orgId, i.id, open.action.id, reason);
            close();
            done();
          }}
        />
      )}
      {open?.kind === 'removeFile' && (
        <ConfirmWithReason
          title={inc.removeFile(open.file.fileName)}
          body={inc.removeFileBody}
          confirmLabel={inc.removeAction}
          onClose={close}
          onConfirm={async (reason) => {
            await removeIncidentFile(orgId, i.id, open.file.id, reason);
            close();
            done();
          }}
        />
      )}
    </>
  );
}

export function IncidentPage() {
  const { org } = useWorkspace();
  const { incidentId } = useParams();
  if (!org) return <NoOrgState />;
  if (!incidentId) return <EmptyState page icon="alert" title={inc.nav} message={inc.noMineHint} />;
  return <Body key={incidentId} orgId={org.id} incidentId={incidentId} />;
}
