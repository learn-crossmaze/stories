// Attendance → Exceptions: managers' changes made beyond the limits on hand-made changes, for HR (those who finalize
// months) to look at (docs/HRMS.md §8, "Limits on hand-made changes").
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { type AttendanceException, reviewException } from '../../data/attendance';
import { paths } from '../../paths';
import { day as dayFmt } from '../../shared/format';
import { EmptyState, ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import type { AsyncState } from '../../shared/useAsync';
import { t } from '../../strings';
import { atx } from '../../strings/attendance';
import { ct } from '../../strings/control';
import { ht } from '../../strings/hr';
import { Dialog, DialogActions, FormError, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

function ReviewDialog({ orgId, x, onClose, onDone }: { orgId: string; x: AttendanceException; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, submit } = useSubmit(async () => {
    await reviewException(orgId, x.id, note.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={atx.reviewTitle(x.employeeName, x.date)} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <p className="muted">{x.exception}</p>
        <TextField label={atx.reviewNote} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={atx.markReviewed} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

export function ExceptionsView({ orgId, scope, list }: { orgId: string; scope: string[] | 'ALL'; list: AsyncState<AttendanceException[]> }) {
  const { claims, user } = useAuth();
  const { branchName } = useWorkspace();
  const [reviewing, setReviewing] = useState<AttendanceException | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // A convenience only: the server decides (those who finalize the branch's months; never one's own change).
  const mayReview = (x: AttendanceException) =>
    x.by !== user?.uid && (x.branchId ? can(claims, 'attendance.finalize', orgId, x.branchId) : can(claims, 'attendance.finalize', orgId) && scope === 'ALL');
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  const rows = list.data ?? [];
  return (
    <>
      <p className="muted">{atx.exceptionsIntro}</p>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {!rows.length ? (
        <EmptyState icon="check" title={atx.exceptionsEmpty} message="" />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ht.colName}</th>
                <th scope="col">{ht.day}</th>
                <th scope="col">{atx.exceptionReason}</th>
                <th scope="col">
                  <span className="sr-only">{ct.actionsCol}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id}>
                  <td>
                    <Link to={paths.adminEmployee(x.employeeId)}>{x.employeeName}</Link>
                    <div className="muted small">{x.branchId ? branchName(x.branchId) : ht.headOffice}</div>
                  </td>
                  <td>
                    <span className="nowrap">{x.date}</span>
                    <div className="small">{atx.changedTo(x.checkIn, x.checkOut, ht.dayStatus[x.statusAfter] ?? x.statusAfter)}</div>
                    <div className="small warn-text">{x.why.map((w) => (w === 'MONTH_LIMIT' ? atx.whyMonth(x.editsBefore, x.limit) : atx.whyBack(x.daysBack))).join('; ')}</div>
                  </td>
                  <td>
                    {x.exception}
                    <div className="muted small">
                      {atx.managerReason}: {x.reason}
                    </div>
                    <div className="muted small">{atx.by(x.byEmail ?? '', x.at ? dayFmt(x.at) : '')}</div>
                  </td>
                  <td className="cell-actions">
                    {mayReview(x) && (
                      <button type="button" className="btn btn-text" onClick={() => setReviewing(x)} aria-label={atx.markReviewedFor(x.employeeName, x.date)}>
                        {atx.markReviewed}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {reviewing && (
        <ReviewDialog
          orgId={orgId}
          x={reviewing}
          onClose={() => setReviewing(null)}
          onDone={() => {
            setNotice(atx.reviewed);
            list.reload();
          }}
        />
      )}
      {list.error && <Notice tone="error">{list.error ?? t.errorGeneric}</Notice>}
    </>
  );
}
