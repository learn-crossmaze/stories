import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { type DeleteKind, deleteRecord, loadDeletePlan, sameNumber } from '../../data/recordDelete';
import { Form } from '../../shared/formIssues';
import { ErrorState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { Dialog, DialogActions, FormError, TextArea, TextField, useSubmit } from './Dialog';

// "Delete" on a member's, an employee's and a copy's page, for a record added by mistake (Super Admins; the server:
// functions/src/core/recordDelete.ts). Shown only to those holding `records.delete` (Super Admins: it is in no role).
// The dialog first shows what would go, or why the record is kept; deleting asks for the record's number typed out
// and a reason, for the audit log.

/** The Delete button and its dialog; nothing for someone who may not delete records at this branch. */
export function DeleteRecordButton({
  kind,
  orgId,
  recordId,
  branchId,
  onDeleted,
}: {
  kind: DeleteKind;
  orgId: string;
  recordId: string;
  /** The record's branch (null: head office), where the permission is checked. */
  branchId: string | null;
  /** After the delete: the page leaves the record, which no longer exists. */
  onDeleted: (number: string) => void;
}) {
  const { claims } = useAuth();
  const [open, setOpen] = useState(false);
  if (!can(claims, 'records.delete', orgId, branchId ?? undefined)) return null;
  return (
    <>
      <button type="button" className="btn btn-text danger" onClick={() => setOpen(true)} aria-label={ct.recordDeleteRecordLabel(ct.recordDeleteKinds[kind])}>
        {ct.recordDeleteRecord}
      </button>
      {open && <DeleteRecordDialog kind={kind} orgId={orgId} recordId={recordId} onClose={() => setOpen(false)} onDeleted={onDeleted} />}
    </>
  );
}

export function DeleteRecordDialog({
  kind,
  orgId,
  recordId,
  onClose,
  onDeleted,
}: {
  kind: DeleteKind;
  orgId: string;
  recordId: string;
  onClose: () => void;
  onDeleted: (number: string) => void;
}) {
  const plan = useAsync(() => loadDeletePlan(kind, orgId, recordId), [kind, orgId, recordId]);
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const p = plan.data;
  const matches = !!p && sameNumber(typed, p.number);
  const reasonMissing = reason.trim().length < 3;
  const save = useSubmit(async () => {
    setTouched(true);
    if (!p || !matches || reasonMissing) return;
    const done = await deleteRecord(kind, orgId, recordId, typed, reason.trim());
    onDeleted(done.number);
  });

  return (
    <Dialog title={p ? ct.recordDeleteTitle(p.name, p.number) : ct.recordDeleteRecordLabel(ct.recordDeleteKinds[kind])} onClose={onClose} busy={save.busy}>
      {plan.loading ? (
        <>
          <p className="muted" role="status">
            {ct.recordDeleteLoading}
          </p>
          <SkeletonRows rows={3} />
        </>
      ) : plan.error || !p ? (
        <ErrorState message={plan.error ?? ''} onRetry={plan.reload} />
      ) : p.blockers.length ? (
        <>
          <h3>{ct.recordDeleteBlockedTitle}</h3>
          <p>{ct.recordDeleteBlockedIntro}</p>
          <ul>
            {p.blockers.map((b) => (
              <li key={`${b.reason}-${b.key}`}>{b.message}</li>
            ))}
          </ul>
          <div className="dialog-actions">
            <button type="button" className="btn btn-filled" onClick={onClose} data-autofocus>
              {t.close}
            </button>
          </div>
        </>
      ) : (
        <Form onSubmit={save.submit} issues={save.issues}>
          <p className="muted">{ct.recordDeleteIntro}</p>
          <h3>{ct.recordDeleteRemovesHeading}</h3>
          <ul>
            {p.removes.map((r) => (
              <li key={r.key}>{ct.recordDeleteCount(ct.recordDeleteParts[r.key] ?? r.key, r.count)}</li>
            ))}
            {p.files.length > 0 && <li>{ct.recordDeleteFiles(p.files.length)}</li>}
          </ul>
          <p>{p.numberReused ? ct.recordDeleteNumberReused(p.number) : ct.recordDeleteNumberKept(p.number)}</p>
          <TextField
            label={ct.recordDeleteConfirmLabel(p.number)}
            name="confirm"
            value={typed}
            onChange={setTyped}
            autoComplete="off"
            error={touched && !matches ? ct.recordDeleteConfirmMismatch : undefined}
          />
          <TextArea label={t.reasonLabel} hint={t.reasonHint} name="reason" value={reason} onChange={setReason} error={touched && reasonMissing ? t.required : undefined} />
          <FormError error={save.error} />
          <DialogActions busy={save.busy} submitLabel={ct.recordDeleteYes} onCancel={onClose} danger />
        </Form>
      )}
    </Dialog>
  );
}
