// Bills without a purchase order (docs/EXPENSES.md), shown in Purchases & payments: adding or changing one with its
// bill, for a vendor on the list or a one-off payee; the table of them; and those waiting for the person's decision at
// any branch. Server: functions/src/expenses.
import { useRef, useState } from 'react';
import { Link } from 'react-router';

import { type Expense, expenseForm, type ExpenseKind, type ExpenseStatus, expensesToApprove, KINDS, saveExpense } from '../../data/expenses';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { ErrorState, makeStatusBadge, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ex } from '../../strings/expenses';
import { fi } from '../../strings/finance';
import { Dialog, Form, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import { useWorkspace } from '../Workspace';
import { dayWords, FileField, fileTypeOk, paiseOf, paiseOrZero, rupeeText } from '../cash/parts';

export const ExpenseBadge = makeStatusBadge<ExpenseStatus>({ DRAFT: 'muted', SUBMITTED: 'warn', APPROVED: 'warn', REJECTED: 'danger', PART_PAID: 'info', PAID: 'ok', CANCELLED: 'muted' }, ex.status);

/** The choice in the vendor list that means a one-off payee (a handyman, a shop paid once). */
const ONE_OFF = '';

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** The amount, with its GST under it when the bill shows one. */
export function AmountCell({ e }: { e: Pick<Expense, 'amountMinor' | 'gstMinor'> }) {
  return (
    <td className="num">
      {money(e.amountMinor)}
      {e.gstMinor > 0 && <div className="small muted">{ex.gstPart(money(e.gstMinor))}</div>}
    </td>
  );
}

/**
 * A new expense or bill, or changes to one still being written or sent back, with its bill; kept as a draft or sent
 * for approval. The categories and the branch's limit come from the branch's form.
 */
export function ExpenseDialog({
  orgId,
  branchId,
  existing,
  prefill,
  onClose,
  onSaved,
}: {
  orgId: string;
  branchId: string;
  existing?: Expense;
  /** A new one started from elsewhere (an upkeep task's bill): what it was for, who to and how much. */
  prefill?: { vendor: string; description: string; amount: string };
  onClose: () => void;
  onSaved: (r: { expenseId: string; number: string; status: ExpenseStatus }, sent: boolean) => void;
}) {
  const form = useAsync(() => expenseForm(orgId, branchId), [orgId, branchId]);
  const [kind, setKind] = useState<ExpenseKind>(existing?.kind ?? 'EXPENSE');
  const [categoryId, setCategoryId] = useState(existing?.category.id ?? '');
  const [vendorId, setVendorId] = useState(existing?.vendorId ?? ONE_OFF);
  const [vendor, setVendor] = useState(existing?.vendorId ? '' : (existing?.vendor ?? prefill?.vendor ?? ''));
  const [payeePhone, setPayeePhone] = useState(existing?.payeePhone ?? '');
  const [noOrder, setNoOrder] = useState(existing?.noOrderReason ?? '');
  const [description, setDescription] = useState(existing?.description ?? prefill?.description ?? '');
  const [billNumber, setBillNumber] = useState(existing?.billNumber ?? '');
  const [billDate, setBillDate] = useState(existing?.billDate ?? todayIST());
  const [amount, setAmount] = useState(existing ? rupeeText(existing.amountMinor) : (prefill?.amount ?? ''));
  const [gst, setGst] = useState(rupeeText(existing?.gstMinor));
  const [dueOn, setDueOn] = useState(existing?.dueOn ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [removeFile, setRemoveFile] = useState(false);
  const [noBill, setNoBill] = useState(existing?.noBillReason ?? '');
  const [touched, setTouched] = useState(false);
  // Which button sent the form: a ref, read when the form is sent (state set in the same click isn't there yet);
  // the state shows the last attempt's problems.
  const sendRef = useRef(true);
  const [sending, setSending] = useState(true);

  const categories = form.data?.categories ?? [];
  // One no longer in use stays chosen on an expense that has it.
  const options = [
    ...categories.map((c) => ({ value: c.id, label: c.name })),
    ...(existing && !categories.some((c) => c.id === existing.category.id) ? [{ value: existing.category.id, label: existing.category.name }] : []),
  ];
  const chosen = categoryId || options[0]?.value || '';
  const vendors = form.data?.vendors ?? [];
  // A vendor no longer in use stays chosen on a bill that has it.
  const vendorOptions = [
    { value: ONE_OFF, label: fi.vendorOneOff },
    ...vendors.map((v) => ({ value: v.vendorId, label: v.name })),
    ...(existing?.vendorId && !vendors.some((v) => v.vendorId === existing.vendorId) ? [{ value: existing.vendorId, label: existing.vendor }] : []),
  ];
  const picked = vendors.find((v) => v.vendorId === vendorId);
  const category = categories.find((c) => c.id === chosen);
  // A purchase order is asked for (its absence explained) for a vendor that needs one, or every bill by the settings,
  // unless the category needs none (rent, electricity).
  const needsOrder = !!(picked?.poRequired || form.data?.billsNeedOrder) && !category?.noOrder;
  const approval = form.data?.billsNeedApproval ?? true;
  // A bill to pay changed (Edit bill): saved as it is sent, never a draft again; where bills need approval, decided again.
  const toPay = existing?.status === 'APPROVED';
  const paise = paiseOf(amount);
  const gstPaise = gst.trim() ? paiseOrZero(gst) : 0;
  const kept = existing?.file && !removeFile && !file ? existing.file : null;
  const hasBill = !!file || !!kept;
  const today = todayIST();
  const problems = (send: boolean) => ({
    vendor: vendorId || vendor.trim().length >= 2 ? undefined : ex.vendorError,
    noOrder: !send || !needsOrder || noOrder.trim().length >= 10 ? undefined : fi.noOrderReasonError,
    description: description.trim().length >= 3 ? undefined : ex.descriptionError,
    billDate: isDay(billDate) && billDate <= today ? undefined : ex.billDateError,
    amount: paise ? undefined : ex.amountError,
    gst: gstPaise !== null && (!paise || gstPaise <= paise) ? undefined : ex.gstError,
    dueOn: kind === 'BILL' && !isDay(dueOn) ? ex.dueOnError : undefined,
    file: file && !fileTypeOk(file) ? ex.fileWrongType : undefined,
    // Only needed to send it: a draft can wait for its bill.
    noBill: !send || hasBill || noBill.trim().length >= 3 ? undefined : ex.noBillHint,
  });
  const errors = problems(sending);
  const { busy, error, issues, submit } = useSubmit(async () => {
    const send = sendRef.current || toPay;
    setSending(send);
    setTouched(true);
    if (Object.values(problems(send)).some(Boolean)) return;
    const r = await saveExpense(
      orgId,
      branchId,
      existing?.expenseId ?? null,
      {
        kind,
        categoryId: chosen,
        vendorId: vendorId || null,
        vendor: vendorId ? '' : vendor.trim(),
        payeePhone: vendorId ? '' : payeePhone.trim(),
        noOrderReason: needsOrder ? noOrder.trim() : '',
        description: description.trim(),
        billNumber: billNumber.trim(),
        billDate,
        amountMinor: paise!,
        gstMinor: gstPaise ?? 0,
        dueOn: isDay(dueOn) ? dueOn : null,
        noBillReason: hasBill ? '' : noBill.trim(),
      },
      { file, removeFile: !file && removeFile, submit: send },
    );
    onSaved(r, send);
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={existing ? ex.editTitle(existing.number) : ex.newTitle} onClose={onClose} busy={busy} wide>
      {form.loading && !form.data ? (
        <SkeletonRows rows={3} />
      ) : form.error && !form.data ? (
        <ErrorState message={form.error} onRetry={form.reload} />
      ) : (
        <Form onSubmit={submit} issues={issues} className="form-grid">
          <SelectField name="kind" label={ex.kindLabel} hint={ex.kindHint[kind]} value={kind} onChange={setKind} options={KINDS.map((k) => ({ value: k, label: ex.kind[k] }))} />
          <SelectField name="categoryId" label={ex.category} value={chosen} onChange={setCategoryId} options={options} />
          <SelectField name="vendorId" label={fi.vendorPick} value={vendorId} onChange={setVendorId} options={vendorOptions} />
          <TextField name="billNumber" label={ex.billNumber} value={billNumber} onChange={setBillNumber} />
          {!vendorId && (
            <>
              <TextField name="vendor" label={fi.payeeName} hint={ex.vendorHint} value={vendor} onChange={setVendor} error={err('vendor')} />
              <TextField name="payeePhone" label={fi.payeePhone} type="tel" value={payeePhone} onChange={setPayeePhone} />
            </>
          )}
          {needsOrder && (
            <div className="span-2">
              <TextField name="noOrderReason" label={fi.noOrderReason} hint={fi.noOrderReasonHint} value={noOrder} onChange={setNoOrder} error={err('noOrder')} />
            </div>
          )}
          <div className="span-2">
            <TextField name="description" label={ex.description} value={description} onChange={setDescription} error={err('description')} />
          </div>
          <TextField name="billDate" label={ex.billDate} type="date" value={billDate} onChange={setBillDate} error={err('billDate')} />
          <TextField name="dueOn" label={ex.dueOn} hint={ex.dueOnHint} type="date" value={dueOn} onChange={setDueOn} error={err('dueOn')} />
          <TextField name="amountMinor" label={ex.amount} hint={ex.amountHint} value={amount} onChange={setAmount} error={err('amount')} />
          <TextField name="gstMinor" label={ex.gst} hint={ex.gstHint} value={gst} onChange={setGst} error={err('gst')} />
          <div className="span-2">
            <FileField name="file.content" label={ex.bill} hint={kept ? ex.billKept(kept.fileName) : ex.billHint} file={file} onChange={setFile} error={err('file')} />
            {existing?.file && !file && (
              <label className="check">
                <input type="checkbox" checked={removeFile} onChange={(e) => setRemoveFile(e.target.checked)} /> {ex.removeBill}
              </label>
            )}
          </div>
          {!hasBill && (
            <div className="span-2">
              <TextField name="noBillReason" label={ex.noBillReason} hint={ex.noBillHint} value={noBill} onChange={setNoBill} error={err('noBill')} />
            </div>
          )}
          {form.data && (
            <p className="span-2 muted small" role="note">
              {toPay ? (approval ? fi.editToPayApproval : fi.editToPayNote) : approval ? ex.limitNote(money(form.data.limit.value)) : fi.straightToPay}
            </p>
          )}
          <div className="span-2">
            <FormError error={error} />
            <div className="dialog-actions">
              <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
                {t.cancel}
              </button>
              {!toPay && (
                <button type="submit" className="btn btn-outlined" disabled={busy} onClick={() => (sendRef.current = false)}>
                  {ex.saveDraft}
                </button>
              )}
              <button type="submit" className="btn btn-filled" disabled={busy} onClick={() => (sendRef.current = true)}>
                {approval ? ex.saveSubmit : toPay ? fi.saveBillChanges : fi.addBill}
              </button>
            </div>
          </div>
        </Form>
      )}
    </Dialog>
  );
}

/** The table of expenses, each opening its page. */
export function ExpenseTable({ list, label, showBranch }: { list: Expense[]; label: string; showBranch?: (branchId: string) => string }) {
  return (
    <TableWrap label={label}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{ex.colNumber}</th>
            {showBranch && <th scope="col">{ex.colBranch}</th>}
            <th scope="col">{ex.colDate}</th>
            <th scope="col">{ex.colWhat}</th>
            <th scope="col">{ex.colCategory}</th>
            <th scope="col" className="num">
              {ex.colAmount}
            </th>
            <th scope="col">{ex.colStatus}</th>
            <th scope="col">{ex.colBy}</th>
          </tr>
        </thead>
        <tbody>
          {list.map((e) => (
            <tr key={e.expenseId}>
              <td className="nowrap">
                <Link to={paths.adminExpense(e.expenseId)} aria-label={ex.open(e.number)}>
                  {e.number}
                </Link>
              </td>
              {showBranch && <td>{showBranch(e.branchId)}</td>}
              <td className="nowrap">{dayWords(e.billDate)}</td>
              <td>
                {e.vendor}
                <div className="small muted">
                  {ex.kind[e.kind]} · {e.description}
                </div>
              </td>
              <td>{e.category.name}</td>
              <AmountCell e={e} />
              <td>
                <ExpenseBadge status={e.status} />
              </td>
              <td className="small">{e.createdBy.name}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

/** Bills waiting for the person's decision, at every branch they approve at (never their own). */
export function ExpensesToApprove({ orgId }: { orgId: string }) {
  const { branches } = useWorkspace();
  const list = useAsync(() => expensesToApprove(orgId), [orgId]);
  const nameOf = (id: string) => branches.find((b) => b.id === id)?.name ?? id;
  return (
    <section aria-labelledby="bills-to-approve">
      <h3 id="bills-to-approve">{fi.billsToApprove}</h3>
      {list.loading && !list.data ? (
        <SkeletonRows rows={2} />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !list.data?.length ? (
        <p className="muted">{ex.noneToApprove}</p>
      ) : (
        <ExpenseTable list={list.data} label={fi.billsToApprove} showBranch={nameOf} />
      )}
    </section>
  );
}
