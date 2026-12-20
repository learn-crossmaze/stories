// Cash and bills → Expenses → one expense (docs/EXPENSES.md): its details and bill, who decides it, and what the
// person may do now: change it and send it, take it back, approve it or send it back with a reason, or mark it paid
// from the branch's petty cash (an entry in the cash book) or by bank. Server: functions/src/expenses/expenses.ts.
import { Fragment, type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';

import { approveExpense, type Expense, fetchBill, getExpense, payExpense, type PayMethod, rejectExpense, withdrawExpense } from '../../data/expenses';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { viewFiles } from '../../shared/fileView';
import { money, when } from '../../shared/format';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ex } from '../../strings/expenses';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';
import { ExpenseBadge, ExpenseDialog } from './ExpensesPage';

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

function ApproveDialog({ orgId, e, onClose, onDone }: { orgId: string; e: Expense; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, issues, submit } = useSubmit(async () => {
    await approveExpense(orgId, e.expenseId, note.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={ex.approveTitle(e.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{ex.approveBody(money(e.amountMinor), e.vendor)}</p>
        <TextField name="note" label={ex.approveNote} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ex.approve} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function PayDialog({ orgId, e, fromPetty, onClose, onDone }: { orgId: string; e: Expense; fromPetty: boolean; onClose: () => void; onDone: () => void }) {
  const [method, setMethod] = useState<PayMethod>('BANK');
  const [paidOn, setPaidOn] = useState(todayIST());
  const [reference, setReference] = useState('');
  const [touched, setTouched] = useState(false);
  const bank = method === 'BANK';
  const errors = {
    paidOn: bank && !(isDay(paidOn) && paidOn <= todayIST()) ? ex.paidOnError : undefined,
    // The server's own minimum (expenses-pay): a UTR or cheque number is never shorter.
    reference: bank && reference.trim().length < 4 ? ex.bankReferenceError : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.paidOn || errors.reference) return;
    await payExpense(orgId, e.expenseId, bank ? { method, paidOn, reference: reference.trim() } : { method, paidOn: null, reference: '' });
    onDone();
    onClose();
  });
  return (
    <Dialog title={ex.payTitle(e.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{ex.payBody(money(e.amountMinor), e.vendor)}</p>
        {fromPetty ? (
          <SelectField
            name="method"
            label={ex.payHow}
            value={method}
            onChange={setMethod}
            options={[
              { value: 'BANK', label: ex.payBank },
              { value: 'PETTY_CASH', label: ex.payPetty },
            ]}
          />
        ) : (
          <p className="muted small">{ex.payBankOnly}</p>
        )}
        {bank && (
          <>
            <TextField name="paidOn" label={ex.paidOn} type="date" value={paidOn} onChange={setPaidOn} error={touched ? errors.paidOn : undefined} />
            <TextField name="reference" label={ex.bankReference} value={reference} onChange={setReference} error={touched ? errors.reference : undefined} />
          </>
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ex.paySave} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

type Open = 'edit' | 'withdraw' | 'approve' | 'reject' | 'pay' | null;

export function ExpensePage() {
  const { expenseId = '' } = useParams();
  const { org, branchName } = useWorkspace();
  const one = useAsync(() => (org ? getExpense(org.id, expenseId) : Promise.resolve(null)), [org?.id, expenseId]);
  const [open, setOpen] = useState<Open>(null);
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  if (!org) return <NoOrgState />;
  if (one.loading && !one.data) return <SkeletonRows />;
  const data = one.data;
  if (!data) return <ErrorState message={one.error ?? ex.notFound} onRetry={one.reload} />;
  const e = data.expense;
  const after = (note: string) => {
    setDone(note);
    one.reload();
  };
  const openBill = () => void action.run(() => viewFiles([{ key: `bill:${e.expenseId}`, name: `${e.number} ${e.vendor}`, load: () => fetchBill(org.id, e.expenseId) }]));
  const fields: [string, ReactNode][] = [
    [ex.kindLabel, ex.kind[e.kind]],
    [ex.category, e.category.name],
    [ex.colBranch, branchName(e.branchId)],
    [ex.vendor, e.vendor],
    [ex.description, e.description],
    [ex.billNumber, e.billNumber],
    [ex.billDate, dayWords(e.billDate)],
    [ex.colAmount, money(e.amountMinor)],
    [ex.gst, e.gstMinor ? money(e.gstMinor) : null],
    [ex.dueOn, e.dueOn ? dayWords(e.dueOn) : null],
    [
      ex.bill,
      e.file ? (
        <button type="button" className="btn btn-text" onClick={openBill} disabled={action.busy}>
          {ex.openBill} ({e.file.fileName})
        </button>
      ) : e.noBillReason ? (
        ex.noBill(e.noBillReason)
      ) : null,
    ],
    [ex.raisedBy, e.createdBy.name],
    [ex.sentOn, e.submittedAt ? when(e.submittedAt) : null],
    [ex.approvalBy, e.approval ? ex.approvalText(e.approval.level, money(e.approval.limitMinor)) : null],
    [ex.decision, e.decidedBy ? ex.decidedBy(e.decidedBy.name, when(e.decidedAt)) : null],
    [ex.decisionNote, e.decisionNote || null],
    [ex.paidHow, e.paid ? ex.paidText(ex.method[e.paid.method], dayWords(e.paid.paidOn), e.paid.by) : null],
    [ex.reference, e.paid?.reference || null],
  ];
  const { can } = data;
  const sendable = e.status === 'DRAFT' || e.status === 'REJECTED';
  // With the raiser's manager first until its hours pass (the server decides who may approve).
  const withManager = e.line?.escalateAt && Date.parse(e.line.escalateAt) > Date.now() ? e.line : null;
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <p className="muted small">
            <Link to={paths.adminExpenses}>{ex.back}</Link>
          </p>
          <h1>
            {e.number} <ExpenseBadge status={e.status} />
          </h1>
          <p className="muted">
            {e.vendor} · {money(e.amountMinor)}
          </p>
        </div>
        <div className="toolbar">
          {can.edit && sendable && (
            <button type="button" className="btn btn-filled" onClick={() => setOpen('edit')}>
              {e.status === 'DRAFT' ? ex.edit : ex.sendForApproval}
            </button>
          )}
          {can.withdraw && (
            <button type="button" className="btn btn-outlined" onClick={() => setOpen('withdraw')}>
              {ex.withdraw}
            </button>
          )}
          {can.decide && (
            <>
              <button type="button" className="btn btn-filled" onClick={() => setOpen('approve')}>
                {ex.approve}
              </button>
              <button type="button" className="btn btn-outlined" onClick={() => setOpen('reject')}>
                {ex.reject}
              </button>
            </>
          )}
          {can.pay && (
            <button type="button" className="btn btn-filled" onClick={() => setOpen('pay')}>
              {ex.pay}
            </button>
          )}
        </div>
      </header>
      {done && <Notice tone="ok">{done}</Notice>}
      {action.error && <Notice tone="error">{action.error}</Notice>}
      {e.status === 'REJECTED' && e.decisionNote && <Notice tone="warn">{e.decisionNote}</Notice>}
      {e.status === 'SUBMITTED' && withManager?.escalateAt && <Notice tone="warn">{ex.withManager(withManager.managerName, when(withManager.escalateAt))}</Notice>}
      {e.paid?.entryId && <p className="muted">{ex.inCashBook}</p>}
      <section className="card" aria-labelledby="expense-details">
        <h2 id="expense-details" className="h3">
          {ex.details}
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
      </section>
      {open === 'edit' && (
        <ExpenseDialog orgId={org.id} branchId={e.branchId} existing={e} onClose={() => setOpen(null)} onSaved={(r, sent) => after(sent ? ex.submitted(r.number) : ex.saved(r.number))} />
      )}
      {open === 'withdraw' && (
        <Dialog title={ex.withdrawTitle} onClose={() => setOpen(null)} narrow busy={action.busy}>
          <p className="muted">{ex.withdrawBody}</p>
          <FormError error={action.error} />
          <div className="dialog-actions">
            <button type="button" className="btn btn-outlined btn-secondary" onClick={() => setOpen(null)} disabled={action.busy}>
              {t.cancel}
            </button>
            <button
              type="button"
              className="btn btn-filled"
              disabled={action.busy}
              onClick={async () => {
                if (await action.run(() => withdrawExpense(org.id, e.expenseId))) {
                  setOpen(null);
                  after(ex.withdrawn);
                }
              }}
            >
              {ex.withdraw}
            </button>
          </div>
        </Dialog>
      )}
      {open === 'approve' && <ApproveDialog orgId={org.id} e={e} onClose={() => setOpen(null)} onDone={() => after(ex.approved)} />}
      {open === 'reject' && (
        <ConfirmWithReason
          title={ex.rejectTitle(e.number)}
          body={ex.rejectBody}
          confirmLabel={ex.reject}
          onClose={() => setOpen(null)}
          onConfirm={async (reason) => {
            await rejectExpense(org.id, e.expenseId, reason);
            setOpen(null);
            after(ex.rejected);
          }}
        />
      )}
      {open === 'pay' && <PayDialog orgId={org.id} e={e} fromPetty={data.can.payFromPetty} onClose={() => setOpen(null)} onDone={() => after(ex.paidDone)} />}
    </>
  );
}
