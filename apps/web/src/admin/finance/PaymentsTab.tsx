// Purchases & payments → Payments (docs/EXPENSES.md §4): the register of money paid out at a branch, the newest
// first, between two days and for one vendor or all: each payment with its bill, the TDS and its section, the mode and
// the account paid from; reversed ones stay, marked. Saved as Excel for the accountant. Server:
// functions/src/expenses/payments.ts.
import { useState } from 'react';

import { listPayments } from '../../data/finance';
import { addDays, todayIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { EmptyState, ErrorState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { fi } from '../../strings/finance';
import { TextField } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { Notice, Stat } from '../components/kit';
import { exportName } from '../exports';
import { useWorkspace } from '../Workspace';
import { paymentHeader, paymentRow, PaymentsTable } from './payments';

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

export function PaymentsTab({ orgId, branchId, branchName, vendorId }: { orgId: string; branchId: string; branchName: string; vendorId: string | null }) {
  const { branches } = useWorkspace();
  const today = todayIST();
  // The last three months to start with.
  const [from, setFrom] = useState(addDays(today, -90));
  const [to, setTo] = useState(today);
  const [done, setDone] = useState<string | null>(null);
  const datesOk = isDay(from) && isDay(to) && from <= to;
  const list = useAsync(() => (datesOk ? listPayments(orgId, branchId, { vendorId, from, to }) : Promise.resolve(null)), [orgId, branchId, vendorId, from, to, datesOk]);
  const payments = list.data?.payments ?? [];
  const kept = payments.filter((p) => p.status === 'RECORDED');
  const nameOf = (id: string) => branches.find((b) => b.id === id)?.name ?? id;
  return (
    <section className="section" aria-labelledby="payments-heading">
      <div className="page-header-row">
        <h2 id="payments-heading">{fi.paymentsLabel}</h2>
        <div className="toolbar">
          {payments.length > 0 && (
            <ExportMenu
              what={fi.exportPayments}
              build={() => ({ baseName: exportName('payments', branchName, from, to), sheet: { name: fi.sheetPayments, rows: [paymentHeader(), ...payments.map((p) => paymentRow(p, nameOf))] } })}
            />
          )}
        </div>
      </div>
      <p className="muted small">{fi.paymentsIntro}</p>
      <div className="toolbar">
        <TextField label={fi.from} type="date" value={from} onChange={setFrom} error={datesOk ? undefined : fi.datesError} />
        <TextField label={fi.to} type="date" value={to} onChange={setTo} />
      </div>
      {done && <Notice tone="ok">{done}</Notice>}
      {list.data && payments.length > 0 && (
        <div className="stats">
          <Stat label={fi.totalPaid} value={money(kept.reduce((n, p) => n + p.amountMinor, 0))} />
          <Stat label={fi.totalTds} value={money(kept.reduce((n, p) => n + p.tdsMinor, 0))} />
        </div>
      )}
      {list.data?.full && <p className="muted small">{fi.paymentsFull}</p>}
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !payments.length ? (
        <EmptyState icon="payments" title={fi.noPayments} message={fi.noPaymentsHint} />
      ) : (
        <PaymentsTable
          orgId={orgId}
          payments={payments}
          label={fi.paymentsLabel}
          onChanged={(note) => {
            setDone(note);
            list.reload();
          }}
        />
      )}
    </section>
  );
}
