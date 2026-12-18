// "Also away then": who else at the branch is on leave on the days of a request waiting for a decision (D44).
import { Link } from 'react-router';

import { alsoAway, type LeaveRequest } from '../../data/leave';
import { paths } from '../../paths';
import { day } from '../../shared/format';
import { ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { Dialog } from '../components/Dialog';
import { Notice } from '../components/kit';
import { LeaveBadge } from './leaveKit';

/** The list and the warning, with Approve and Reject right there so the decision is made looking at it. */
export function AlsoAwayDialog({
  orgId,
  request,
  busy,
  onApprove,
  onReject,
  onClose,
}: {
  orgId: string;
  request: LeaveRequest;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
  onClose: () => void;
}) {
  const found = useAsync(() => alsoAway(orgId, request.id), [orgId, request.id]);
  const a = found.data;
  return (
    <Dialog title={ht.alsoAwayTitle(request.employeeName)} subtitle={ht.leaveDates(request.from, request.to)} onClose={onClose} busy={busy}>
      {found.loading ? (
        <SkeletonRows rows={3} />
      ) : found.error || !a ? (
        <ErrorState message={found.error ?? t.errorGeneric} onRetry={found.reload} />
      ) : (
        <>
          {a.warn && (
            <Notice tone="warn">
              {a.department && a.department.share > a.warnPercent
                ? ht.alsoAwayWarnDepartment(a.department.away, a.department.staff, a.department.name ?? ht.alsoAwayTheirDepartment, day(a.department.busiestDate), a.warnPercent)
                : ht.alsoAwayWarn(a.branch.away, a.branch.staff, day(a.branch.busiestDate), a.warnPercent)}
            </Notice>
          )}
          <p className="muted">{ht.alsoAwaySummary(a.branch.away, a.branch.staff, day(a.branch.busiestDate))}</p>
          {!a.away.length ? (
            <p>{ht.alsoAwayNobody}</p>
          ) : (
            <TableWrap>
              <table className="table">
                <caption className="sr-only">{ht.alsoAwayCaption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{ht.colName}</th>
                    <th scope="col">{ht.leaveType}</th>
                    <th scope="col">{ht.alsoAwayDays}</th>
                    <th scope="col">{ht.colStatus}</th>
                  </tr>
                </thead>
                <tbody>
                  {a.away.map((r) => (
                    <tr key={r.leaveId}>
                      <td>
                        <Link to={paths.adminEmployee(r.employeeId)}>{r.employeeName}</Link>
                        {r.sameDepartment && <div className="muted small">{ht.alsoAwaySameDepartment}</div>}
                      </td>
                      <td>{r.typeName}</td>
                      <td>
                        {r.dates.length === 1 ? day(r.dates[0]) : `${day(r.dates[0])} – ${day(r.dates[r.dates.length - 1])}`}
                        <div className="muted small">{ht.alsoAwayOfTheirs(ht.leaveDates(r.from, r.to))}</div>
                      </td>
                      <td>
                        <LeaveBadge status={r.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
          {t.close}
        </button>
        <button type="button" className="btn btn-outlined" onClick={onReject} disabled={busy}>
          {ht.reject}
        </button>
        <button type="button" className="btn btn-filled" onClick={onApprove} disabled={busy || found.loading}>
          {busy ? t.saving : ht.approve}
        </button>
      </div>
    </Dialog>
  );
}
