// Members → Discount approvals (docs/INVOICES.md §6): plans sold with a discount above the organization's limit, at
// the branches the person approves discounts for. Approving lets the payment be taken; rejecting cancels the plan, to
// be sold again. Nobody decides a discount they gave. Notices of a discount to approve link here. Server:
// functions/src/billing/discounts.ts (toApprove, decide).
import { useState } from 'react';
import { Link } from 'react-router';

import { DURATION_LABELS } from '../../data/common';
import { decideDiscount, discountsToApprove, type WaitingDiscount } from '../../data/invoices';
import { paths } from '../../paths';
import { money, when } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { iv } from '../../strings/invoices';
import { Dialog, DialogActions, Form, FormError, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

function RejectDialog({ orgId, row, onClose, onDone }: { orgId: string; row: WaitingDiscount; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const short = note.trim().length < 3;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (short) return;
    await decideDiscount(orgId, row.subscriptionId, 'REJECT', note.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={iv.rejectTitle(row.memberName)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted small">{iv.rejectHint}</p>
        <TextField name="note" label={iv.rejectReason} value={note} onChange={setNote} error={touched && short ? iv.rejectReasonError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={iv.reject} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

export function DiscountApprovalsPage() {
  const { org, branchName } = useWorkspace();
  const list = useAsync(() => (org ? discountsToApprove(org.id) : Promise.resolve(null)), [org?.id]);
  const action = useAction();
  const [rejecting, setRejecting] = useState<WaitingDiscount | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  if (!org) return <NoOrgState />;
  const rows = list.data?.waiting ?? [];
  return (
    <>
      <header className="page-header">
        <PageTitle>{iv.approvalsTitle}</PageTitle>
        <p className="muted">{iv.approvalsIntro}</p>
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={action.error} />
      {list.loading && !list.data ? (
        <SkeletonRows rows={3} />
      ) : list.error ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !rows.length ? (
        <EmptyState icon="payments" title={iv.approvalsEmpty} message="" />
      ) : (
        <TableWrap label={iv.approvalsTitle}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{iv.colMember}</th>
                <th scope="col">{iv.colPlan}</th>
                <th scope="col">{iv.colName}</th>
                <th scope="col" className="num">
                  {iv.colOff}
                </th>
                <th scope="col" className="num">
                  {iv.colDue}
                </th>
                <th scope="col">{iv.colGivenBy}</th>
                <th scope="col">
                  <span className="sr-only">{iv.colActions}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.subscriptionId}>
                  <td>
                    <Link to={paths.adminMember(r.memberId)}>{r.memberName}</Link>
                    <div className="small muted mono">{r.memberCode}</div>
                  </td>
                  <td>
                    {r.planName}
                    {r.duration && <span className="muted"> · {DURATION_LABELS[r.duration]}</span>}
                    <div className="small muted">{branchName(r.branchId)}</div>
                  </td>
                  <td>{r.discount.name}</td>
                  <td className="num">{money(r.discount.offMinor)}</td>
                  <td className="num">{money(r.amountDue.totalMinor)}</td>
                  <td>
                    {r.discount.givenBy.name}
                    <div className="small muted">{when(r.createdAt)}</div>
                  </td>
                  <td className="cell-actions">
                    {r.givenByMe ? (
                      <span className="small muted">{iv.yours}</span>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn btn-filled"
                          disabled={action.busy}
                          aria-label={iv.approveOf(r.memberName)}
                          onClick={() =>
                            void action.run(async () => {
                              await decideDiscount(org.id, r.subscriptionId, 'APPROVE', '');
                              setNotice(iv.approved(r.memberName));
                              list.reload();
                            }, r.subscriptionId)
                          }
                        >
                          {action.pending === r.subscriptionId ? t.saving : iv.approve}
                        </button>
                        <button type="button" className="btn btn-outlined" disabled={action.busy} aria-label={iv.rejectOf(r.memberName)} onClick={() => setRejecting(r)}>
                          {iv.reject}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {rejecting && (
        <RejectDialog
          orgId={org.id}
          row={rejecting}
          onClose={() => setRejecting(null)}
          onDone={() => {
            setNotice(iv.rejected(rejecting.memberName));
            list.reload();
          }}
        />
      )}
    </>
  );
}
