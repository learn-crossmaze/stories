// Library rules → Refunds that need a second person: the largest refund one person makes alone, the organization's and
// each branch's own (docs/DECISIONS.md D40, D31). Server: functions/src/billing/refundApprovals.ts (payments-setRefundLimit).
import { useState } from 'react';

import { refundLimits, setRefundLimit } from '../../data/billing';
import type { Branch } from '../../data/org';
import { money, toMinor } from '../../shared/format';
import { ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { lt } from '../../strings/library';
import { Dialog, DialogActions, FormError, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { OverrideField, SourceBadge, sourceOf } from '../components/override';
import { useSettingsScope } from './scope';

/** ₹1 to ₹1,00,000, in paise, as the server takes it. */
const inRange = (minor: number) => Number.isFinite(minor) && minor >= 100 && minor <= 10_000_000;
const shown = (minor: number | null) => (minor === null ? lt.refundLimitNone : money(minor));

/** The organization's limit (branch null: empty means no limit) or one branch's own. */
function LimitDialog({
  orgId,
  branch,
  own,
  orgValue,
  onClose,
  onSaved,
}: {
  orgId: string;
  branch: Branch | null;
  own: number | null;
  orgValue: number | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [mine, setMine] = useState(own !== null);
  const start = own ?? orgValue;
  const [value, setValue] = useState(start === null ? '' : String(start / 100));
  const [touched, setTouched] = useState(false);
  const minor = value.trim() ? toMinor(value) : null;
  const bad = branch === null ? minor !== null && !inRange(minor) : mine && (minor === null || !inRange(minor));
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (bad) return;
    await setRefundLimit(orgId, branch?.id ?? null, branch === null || mine ? minor : null);
    onSaved();
    onClose();
  });
  const field = (
    <TextField label={lt.refundLimitLabel} value={value} onChange={setValue} type="number" error={touched && bad ? (branch ? lt.refundLimitBranchInvalid : lt.refundLimitInvalid) : undefined} />
  );
  return (
    <Dialog title={branch ? lt.refundLimitAt(branch.name) : lt.refundLimitOrg} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        {branch ? (
          <OverrideField label={lt.refundLimitLabel} own={mine} onOwn={setMine} orgText={shown(orgValue)} disabled={busy}>
            {field}
          </OverrideField>
        ) : (
          field
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

export function RefundLimitSection({ orgId, branches }: { orgId: string; branches: Branch[] }) {
  // Master Control set to one branch: its row alone (the branches given are already that one).
  const atBranch = useSettingsScope().branchId !== null;
  const limits = useAsync(() => refundLimits(orgId), [orgId]);
  const [editing, setEditing] = useState<Branch | 'org' | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const orgValue = limits.data?.org ?? null;
  return (
    <section className="section" aria-labelledby="refund-limit">
      <h2 id="refund-limit">{lt.refundLimitTitle}</h2>
      <p className="muted">{lt.refundLimitIntro}</p>
      {saved && <Notice tone="ok">{saved}</Notice>}
      {limits.loading ? (
        <SkeletonRows rows={2} />
      ) : limits.error || !limits.data ? (
        <ErrorState message={limits.error ?? t.errorGeneric} onRetry={limits.reload} />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ct.colBranch}</th>
                <th scope="col">{lt.refundLimitLabel}</th>
                <th scope="col">
                  <span className="sr-only">{ct.actionsCol}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {!atBranch && (
                <tr>
                  <th scope="row">{lt.refundLimitOrg}</th>
                  <td>{shown(orgValue)}</td>
                  <td className="cell-actions">
                    <button type="button" className="btn btn-text" onClick={() => setEditing('org')} aria-label={`${ct.change}: ${lt.refundLimitOrg}`}>
                      {ct.change}
                    </button>
                  </td>
                </tr>
              )}
              {branches.map((b) => {
                const own = limits.data?.branches[b.id];
                return (
                  <tr key={b.id}>
                    <th scope="row">{b.name}</th>
                    <td>
                      {shown(own ?? orgValue)}
                      <div>
                        <SourceBadge from={sourceOf(own)} />
                      </div>
                    </td>
                    <td className="cell-actions">
                      <button type="button" className="btn btn-text" onClick={() => setEditing(b)} aria-label={`${ct.change}: ${b.name}`}>
                        {ct.change}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && (
        <LimitDialog
          orgId={orgId}
          branch={editing === 'org' ? null : editing}
          own={editing === 'org' ? orgValue : (limits.data?.branches[editing.id] ?? null)}
          orgValue={orgValue}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setSaved(editing === 'org' ? lt.refundLimitSaved : ct.savedFor(editing.name));
            limits.reload();
          }}
        />
      )}
    </section>
  );
}
