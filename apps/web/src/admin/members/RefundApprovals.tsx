// Payments & refunds → Waiting for approval: refunds above the limit, asked for by one person and approved or
// rejected by someone else who may approve refunds at the branch (docs/DECISIONS.md D40). Server:
// functions/src/billing/refundApprovals.ts.
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { decideRefund, type RefundRequest, withdrawRefundRequest } from '../../data/billing';
import { label } from '../../data/common';
import { paths } from '../../paths';
import { money, when } from '../../shared/format';
import { EmptyState, ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import type { AsyncState } from '../../shared/useAsync';
import { t } from '../../strings';
import { lt } from '../../strings/library';
import { Dialog, DialogActions, FormError, TextField, useSubmit } from '../components/Dialog';

type Deciding = { kind: 'APPROVE' | 'REJECT' | 'WITHDRAW'; req: RefundRequest };

const methodName = (m: string) => lt.paymentMethods[m] ?? label(m.replace(/^(OFFLINE|ONLINE)_/, ''));

function DecideDialog({ orgId, deciding, onClose, onDone }: { orgId: string; deciding: Deciding; onClose: () => void; onDone: (msg: string) => void }) {
  const { kind, req } = deciding;
  const [note, setNote] = useState('');
  const [reference, setReference] = useState('');
  const [touched, setTouched] = useState(false);
  const noteMissing = kind === 'REJECT' && note.trim().length < 3;
  // A UPI or bank transfer is sent on approving: the approver records its reference (D40).
  const transfer = kind === 'APPROVE' && (req.method === 'OFFLINE_UPI' || req.method === 'OFFLINE_BANK_TRANSFER');
  const referenceMissing = transfer && reference.trim().length < 4;
  const who = req.memberName ?? req.memberCode ?? '';
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (noteMissing || referenceMissing) return;
    if (kind === 'WITHDRAW') {
      await withdrawRefundRequest(orgId, req.id);
      onDone(lt.refundWithdrawn);
    } else {
      await decideRefund(orgId, req.id, kind, note.trim(), transfer ? reference.trim() : '');
      onDone(kind === 'APPROVE' ? lt.refundApproved(money(req.amountMinor)) : lt.refundRejected);
    }
    onClose();
  });
  const title = kind === 'APPROVE' ? lt.approveRefundTitle : kind === 'REJECT' ? lt.rejectRefundTitle : lt.withdrawRefundTitle;
  return (
    <Dialog title={title} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <dl className="facts">
          <dt>{lt.memberCol}</dt>
          <dd>{who}</dd>
          <dt>{lt.amountCol}</dt>
          <dd>
            {money(req.amountMinor)}
            {req.depositMinor > 0 && ` · ${lt.refundInclDeposit(money(req.depositMinor))}`}
          </dd>
          <dt>{lt.method}</dt>
          <dd>{methodName(req.method)}</dd>
          <dt>{lt.refundReason}</dt>
          <dd>{req.reason}</dd>
        </dl>
        {kind === 'APPROVE' && <p>{transfer ? lt.approveTransferBody(money(req.amountMinor), who) : lt.approveRefundBody(money(req.amountMinor), who, req.method === 'RAZORPAY')}</p>}
        {transfer && (
          <TextField
            label={lt.approveTransferReference}
            hint={lt.approveTransferHint}
            value={reference}
            onChange={setReference}
            error={touched && referenceMissing ? lt.refundReferenceNeeded : undefined}
          />
        )}
        {kind === 'WITHDRAW' && <p className="muted">{lt.withdrawRefundBody}</p>}
        {kind === 'REJECT' && (
          <TextField label={lt.rejectRefundNote} hint={lt.rejectRefundHint} value={note} onChange={setNote} error={touched && noteMissing ? t.required : undefined} />
        )}
        <FormError error={error} />
        <DialogActions
          busy={busy}
          submitLabel={kind === 'APPROVE' ? lt.approveRefund : kind === 'REJECT' ? lt.rejectRefund : lt.withdrawRefund}
          onCancel={onClose}
          danger={kind !== 'APPROVE'}
        />
      </form>
    </Dialog>
  );
}

/** The refunds waiting at the branch, oldest first, with what the person looking may do about each. */
export function WaitingRefunds({
  orgId,
  branchId,
  list,
  limitMinor,
  onChanged,
}: {
  orgId: string;
  branchId: string;
  list: AsyncState<RefundRequest[]>;
  limitMinor: number | null;
  onChanged: (msg: string) => void;
}) {
  const { user, claims } = useAuth();
  const canApprove = can(claims, 'payments.approveRefund', orgId, branchId);
  const canRefund = can(claims, 'payments.refund', orgId, branchId);
  const [deciding, setDeciding] = useState<Deciding | null>(null);
  const rows = list.data ?? [];
  return (
    <>
      <p className="muted small">{limitMinor === null ? lt.waitingHintNoLimit : lt.waitingHint(money(limitMinor))}</p>
      {list.loading ? (
        <SkeletonRows rows={3} />
      ) : list.error ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !rows.length ? (
        <EmptyState icon="payments" title={lt.waitingEmpty} message="" />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{lt.date}</th>
                <th scope="col">{lt.memberCol}</th>
                <th scope="col">{lt.amountCol}</th>
                <th scope="col">{lt.method}</th>
                <th scope="col">{lt.refundReason}</th>
                <th scope="col">{lt.askedByCol}</th>
                <th scope="col">
                  <span className="sr-only">{lt.actionsCol}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const mine = r.requestedBy === user?.uid;
                return (
                  <tr key={r.id}>
                    <td className="nowrap">{when(r.requestedAt)}</td>
                    <td>
                      <Link to={paths.adminMember(r.memberId)}>{r.memberName ?? r.memberCode}</Link>
                      <div className="muted small mono">{r.memberCode}</div>
                    </td>
                    <td className="nowrap">
                      {money(r.amountMinor)}
                      {r.depositMinor > 0 && <div className="muted small">{lt.refundInclDeposit(money(r.depositMinor))}</div>}
                      {(r.refundedBeforeMinor ?? 0) > 0 && <div className="muted small">{lt.refundRefundedBefore(money(r.refundedBeforeMinor ?? 0))}</div>}
                    </td>
                    <td>
                      {methodName(r.method)}
                      {r.reference && <div className="muted small mono">{r.reference}</div>}
                    </td>
                    <td>{r.reason}</td>
                    <td>
                      {r.requestedByEmail}
                      {mine && <div className="muted small">{lt.askedByYou}</div>}
                    </td>
                    <td className="cell-actions">
                      {canApprove && !mine && (
                        <>
                          <button type="button" className="btn btn-outlined" onClick={() => setDeciding({ kind: 'APPROVE', req: r })}>
                            {lt.approveRefund}
                          </button>
                          <button type="button" className="btn btn-text" onClick={() => setDeciding({ kind: 'REJECT', req: r })}>
                            {lt.rejectRefund}
                          </button>
                        </>
                      )}
                      {mine && canRefund && (
                        <button type="button" className="btn btn-text" onClick={() => setDeciding({ kind: 'WITHDRAW', req: r })}>
                          {lt.withdrawRefund}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {deciding && (
        <DecideDialog
          orgId={orgId}
          deciding={deciding}
          onClose={() => setDeciding(null)}
          onDone={(msg) => {
            onChanged(msg);
            list.reload();
          }}
        />
      )}
    </>
  );
}
