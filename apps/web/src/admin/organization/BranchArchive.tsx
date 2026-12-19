import { useState } from 'react';
import { Link } from 'react-router';

import { call, command } from '../../data/api';
import type { Branch } from '../../data/org';
import { paths } from '../../paths';
import { ErrorState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { Dialog, DialogActions, FormError, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';

/** What branches-openWork counts, in the order the server lists it. */
export type OpenWorkKey =
  | 'subscriptions'
  | 'loans'
  | 'deposits'
  | 'copies'
  | 'deliveries'
  | 'transfersOut'
  | 'transfersIn'
  | 'staff'
  | 'paymentLinks'
  | 'cancelledLinks'
  | 'refundRequests'
  | 'refunds';

/** Where each kind of open work is finished or moved. */
const WHERE: Record<OpenWorkKey, string> = {
  subscriptions: paths.adminMembers,
  loans: paths.adminLendingOverview,
  deposits: paths.adminDeposits,
  copies: paths.adminInventory,
  deliveries: paths.opsDeliveries,
  transfersOut: paths.adminTransfers,
  transfersIn: paths.adminTransfers,
  staff: paths.adminPeople,
  paymentLinks: paths.adminPayments,
  cancelledLinks: paths.adminPayments,
  refundRequests: paths.adminPayments,
  refunds: paths.adminPayments,
};

const KEYS = Object.keys(WHERE) as OpenWorkKey[];

/**
 * Archiving a branch: first what is still open there, each with a link to where it is finished or moved; the reason
 * and the confirm button only once nothing is left (the server refuses the archive until then, D43).
 */
export function BranchArchiveDialog({ orgId, branch, onClose, onArchived }: { orgId: string; branch: Branch; onClose: () => void; onArchived: () => void }) {
  const work = useAsync(() => call<{ open: Record<OpenWorkKey, number>; clear: boolean }>('branches-openWork', { orgId, branchId: branch.id }), [orgId, branch.id]);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const invalid = reason.trim().length < 3;
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (invalid) return;
    await command('branches-archive', { orgId, branchId: branch.id, reason: reason.trim() });
    onArchived();
  });
  const open = work.data ? KEYS.filter((k) => (work.data?.open[k] ?? 0) > 0) : [];
  return (
    <Dialog title={t.branchArchiveTitle(branch.name)} onClose={onClose} narrow busy={busy}>
      {work.loading ? (
        <SkeletonRows rows={3} />
      ) : work.error || !work.data ? (
        <ErrorState message={work.error ?? t.errorGeneric} onRetry={work.reload} />
      ) : open.length ? (
        <>
          <Notice tone="warn">{t.branchOpenWorkIntro}</Notice>
          <ul className="plain-list">
            {open.map((k) => (
              <li key={k}>
                <Link to={WHERE[k]} onClick={onClose}>
                  {t.branchOpenWork[k](work.data?.open[k] ?? 0)}
                </Link>
              </li>
            ))}
          </ul>
          <div className="dialog-actions">
            <button type="button" className="btn btn-outlined btn-secondary" onClick={work.reload} disabled={work.refreshing}>
              {t.branchOpenWorkCheckAgain}
            </button>
            <button type="button" className="btn btn-filled" onClick={onClose}>
              {t.close}
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} noValidate>
          <p className="muted">{t.branchArchiveBody}</p>
          <TextField label={t.reasonLabel} hint={t.reasonHint} value={reason} onChange={setReason} error={touched && invalid ? t.required : undefined} />
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={t.archive} onCancel={onClose} danger />
        </form>
      )}
    </Dialog>
  );
}
