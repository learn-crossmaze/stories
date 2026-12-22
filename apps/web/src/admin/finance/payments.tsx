// Paying a bill and the payments made (Purchases & payments; docs/EXPENSES.md §4): the payment form (in full or in part,
// in advance too, with TDS worked out on the amount before GST, the mode and the company account paid from), its
// correction with a reason, the reversal, and the table of payments used by the Payments tab and by a bill's own page.
// Server: functions/src/expenses/payments.ts.
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import {
  BANK_MODES,
  type BillKind,
  correctPayment,
  listBankAccounts,
  listPayments,
  type Mode,
  MODES,
  payBill,
  type Payment,
  type PaymentInput,
  payForm,
  reversePayment,
  tdsAt,
} from '../../data/finance';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { Badge, ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { fi } from '../../strings/finance';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import { PayAdvice } from '../tds/PayAdvice';
import { useWorkspace } from '../Workspace';
import { dayWords, paiseOrZero, rupeeText } from '../cash/parts';

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const TWO_DIGITS = /^\d{1,2}$/;
const SECTION = /^\d{3,4}[A-Z]{0,2}(?:\([A-Z]\))?$/;

/** "2" or "1.5" (per cent) as basis points (a whole number of hundredths of a per cent); null for anything else. */
export function bpOf(text: string): number | null {
  const s = text.trim();
  if (!s) return 0;
  const [whole, part, ...more] = s.split('.');
  if (more.length || !TWO_DIGITS.test(whole) || (part !== undefined && !TWO_DIGITS.test(part))) return null;
  return Number(whole) * 100 + Number((part ?? '').padEnd(2, '0'));
}
const rateText = (bp: number) => (bp ? String(bp / 100) : '');

/** Where a payment's bill opens: a bill without an order on its own page, a vendor's bill on its order's. */
export function billLink(p: Pick<Payment, 'bill'>, orderId?: string | null) {
  return p.bill.kind === 'EXPENSE' ? paths.adminExpense(p.bill.id) : orderId ? paths.adminPurchaseOrder(orderId) : null;
}

interface FormState {
  paidOn: string;
  amount: string;
  rate: string;
  tds: string;
  section: string;
  mode: Mode;
  accountId: string;
  reference: string;
  advance: boolean;
  note: string;
}

/**
 * The fields of a payment, shared by paying and correcting: TDS follows the rate typed (on the part before GST) until
 * changed by hand; the bank modes ask for the account and a reference.
 */
function PaymentFields({
  f,
  set,
  errors,
  modes,
  accounts,
  taxableMinor,
  tdsMaxBp,
  lockAmount,
}: {
  f: FormState;
  set: (patch: Partial<FormState>) => void;
  errors: Partial<Record<keyof FormState, string>>;
  modes: Mode[];
  accounts: { accountId: string; name: string; last4: string }[];
  taxableMinor: number;
  tdsMaxBp: number;
  lockAmount?: boolean;
}) {
  const bank = BANK_MODES.includes(f.mode);
  return (
    <>
      <SelectField name="mode" label={fi.mode} value={f.mode} onChange={(mode) => set({ mode })} options={modes.map((m) => ({ value: m, label: fi.modes[m] }))} disabled={lockAmount} />
      {f.mode === 'PETTY_CASH' ? (
        <p className="muted small" role="note">
          {fi.pettyNote}
        </p>
      ) : (
        <TextField name="paidOn" label={fi.paidOn} type="date" value={f.paidOn} onChange={(paidOn) => set({ paidOn })} error={errors.paidOn} />
      )}
      <TextField name="amountMinor" label={fi.amountPaid} hint={fi.amountPaidHint} value={f.amount} onChange={(amount) => set({ amount })} error={errors.amount} disabled={lockAmount} />
      <TextField
        name="tdsBp"
        label={fi.tdsRate}
        hint={fi.tdsRateHint(tdsMaxBp / 100)}
        value={f.rate}
        onChange={(rate) => {
          const bp = bpOf(rate);
          set({ rate, ...(bp !== null ? { tds: rupeeText(tdsAt(taxableMinor, bp)) } : {}) });
        }}
        error={errors.rate}
      />
      <TextField name="tdsMinor" label={fi.tdsAmount} hint={fi.tdsAmountHint} value={f.tds} onChange={(tds) => set({ tds })} error={errors.tds} />
      <TextField name="tdsSection" label={fi.tdsSection} hint={fi.tdsSectionHint} value={f.section} onChange={(section) => set({ section })} error={errors.section} />
      {bank && (
        <>
          <SelectField
            name="accountId"
            label={fi.account}
            hint={fi.accountHint}
            value={f.accountId}
            onChange={(accountId) => set({ accountId })}
            // Where the branch has accounts to pay from, one is chosen (the server asks the same).
            options={[{ value: '', label: accounts.length ? fi.accountChoose : fi.accountNone }, ...accounts.map((a) => ({ value: a.accountId, label: fi.accountShown(a.name, a.last4) }))]}
            error={errors.accountId}
          />
          <TextField name="reference" label={fi.reference} value={f.reference} onChange={(reference) => set({ reference })} error={errors.reference} />
        </>
      )}
      {f.mode === 'CASH' && <TextField name="reference" label={fi.referenceOptional} value={f.reference} onChange={(reference) => set({ reference })} />}
      <label className="check span-2">
        <input type="checkbox" checked={f.advance} onChange={(e) => set({ advance: e.target.checked })} /> {fi.advance}
      </label>
      <div className="span-2">
        <TextField name="note" label={fi.note} value={f.note} onChange={(note) => set({ note })} />
      </div>
    </>
  );
}

/**
 * The problems of a payment's fields, and what they come to (null when one is wrong). `hasAccounts`: the branch has
 * accounts to pay from, so a payment by bank names one.
 */
function checkPayment(f: FormState, owedMinor: number, tdsMaxBp: number, today: string, hasAccounts: boolean, keptTdsMinor: number | null = null) {
  const amount = paiseOrZero(f.amount);
  const tds = f.tds.trim() ? paiseOrZero(f.tds) : 0;
  const bp = bpOf(f.rate);
  const section = f.section.trim().toUpperCase();
  const errors: Partial<Record<keyof FormState, string>> = {
    amount: amount === null || (amount === 0 && !tds) ? fi.amountError : amount + (tds ?? 0) > owedMinor ? fi.tooMuch(money(owedMinor)) : undefined,
    // Section 288B: TDS is deducted, and deposited, in whole rupees (the server refuses paise).
    // A payment recorded before then may keep the TDS it has (its correction changes something else).
    tds: tds === null ? fi.amountError : tds % 100 !== 0 && tds !== keptTdsMinor ? fi.tdsWholeError : undefined,
    rate: bp === null || bp > tdsMaxBp ? fi.tdsRateError(tdsMaxBp / 100) : undefined,
    section: tds && !SECTION.test(section) ? fi.tdsSectionError : undefined,
    paidOn: f.mode !== 'PETTY_CASH' && (!isDay(f.paidOn) || f.paidOn > today) ? fi.paidOnError : undefined,
    reference: BANK_MODES.includes(f.mode) && f.reference.trim().length < 4 ? fi.referenceError : undefined,
    accountId: BANK_MODES.includes(f.mode) && hasAccounts && !f.accountId ? fi.accountError : undefined,
  };
  const ok = !Object.values(errors).some(Boolean);
  const input: PaymentInput | null = ok
    ? {
        paidOn: f.mode === 'PETTY_CASH' ? null : f.paidOn,
        amountMinor: amount!,
        tdsMinor: tds ?? 0,
        tdsBp: tds ? bp! : 0,
        tdsSection: tds ? section : '',
        mode: f.mode,
        reference: f.reference.trim(),
        accountId: BANK_MODES.includes(f.mode) && f.accountId ? f.accountId : null,
        advance: f.advance,
        note: f.note.trim(),
      }
    : null;
  return { errors, input };
}

/**
 * Pays a bill (either kind): what is still owed to start with, the vendor's bank account to pay to (its last digits),
 * the higher TDS rate where it has no PAN, and the accounts the bill's branch may pay from. `allowPetty`: the branch's
 * petty cash is offered (a bill without an order, for someone who keeps the cash book there).
 */
export function PayDialog({ orgId, kind, id, allowPetty, onClose, onDone }: { orgId: string; kind: BillKind; id: string; allowPetty: boolean; onClose: () => void; onDone: (note: string) => void }) {
  const form = useAsync(() => payForm(orgId, kind, id), [orgId, kind, id]);
  const { moduleState } = useWorkspace();
  const branchId = form.data?.bill.branchId ?? null;
  const accounts = useAsync(() => (branchId ? listBankAccounts(orgId, branchId) : Promise.resolve(null)), [orgId, branchId]);
  const today = todayIST();
  const [f, setF] = useState<FormState | null>(null);
  const [touched, setTouched] = useState(false);
  const data = form.data;
  // Starts once the bill is read: the rest still owed, paid by NEFT today.
  const state: FormState = f ?? { paidOn: today, amount: rupeeText(data?.bill.owedMinor), rate: '', tds: '', section: '', mode: 'NEFT', accountId: '', reference: '', advance: false, note: '' };
  const set = (patch: Partial<FormState>) => setF({ ...state, ...patch });
  const modes = MODES.filter((m) => m !== 'PETTY_CASH' || (allowPetty && kind === 'EXPENSE'));
  const usable = (accounts.data?.accounts ?? []).filter((a) => a.status === 'ACTIVE');
  const { errors, input } = checkPayment(state, data?.bill.owedMinor ?? 0, data?.tdsMaxBp ?? 3000, today, usable.length > 0);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!input) return;
    const r = await payBill(orgId, kind, id, input);
    onDone(fi.paid(r.number));
    onClose();
  });
  const shown = touched ? errors : {};
  const tds = paiseOrZero(state.tds) ?? 0;
  return (
    <Dialog title={fi.payTitle(data?.bill.number ?? '')} onClose={onClose} busy={busy} wide>
      {form.loading && !data ? (
        <SkeletonRows rows={3} />
      ) : form.error && !data ? (
        <ErrorState message={form.error} onRetry={form.reload} />
      ) : data ? (
        <Form onSubmit={submit} issues={issues} className="form-grid">
          <div className="span-2">
            <p>
              <strong>{data.bill.vendor}</strong> · {fi.payOwed(money(data.bill.owedMinor), money(data.bill.amountMinor))}
            </p>
            <p className="muted small">
              {fi.payTo}: {data.vendor?.bank ? fi.payToBank(data.vendor.bank.accountName, data.vendor.bank.bankName, data.vendor.bank.ifsc, data.vendor.bank.last4) : fi.payToNone}
            </p>
            {data.vendor && !data.vendor.pan && !data.vendor.nri && (
              <p className="notice notice-warn" role="note">
                {fi.noPan}
              </p>
            )}
            {data.vendor?.nri && (
              <p className="muted small" role="note">
                {fi.nriNote}
              </p>
            )}
            <div className="row">
              <button type="button" className="btn btn-text" onClick={() => set({ amount: rupeeText(data.bill.owedMinor), tds: '', rate: '' })}>
                {fi.useRest}
              </button>
              {tds > 0 && (
                <button type="button" className="btn btn-text" onClick={() => set({ amount: rupeeText(Math.max(0, data.bill.owedMinor - tds)) })}>
                  {fi.useRestWithTds}
                </button>
              )}
            </div>
          </div>
          {moduleState('tds') === 'ON' && branchId && (
            <PayAdvice
              orgId={orgId}
              branchId={branchId}
              vendorId={data.vendor?.id ?? null}
              paidOn={state.mode === 'PETTY_CASH' || !isDay(state.paidOn) ? today : state.paidOn}
              owedMinor={data.bill.owedMinor}
              amountMinor={data.bill.amountMinor}
              taxableMinor={data.taxableMinor}
              filled={!!state.section || !!state.tds}
              onUse={(c) => {
                // The advice is TDS on the whole amount still owed: where the payment settles all of it (the amount
                // it starts with), the amount paid becomes what is owed less the TDS, so the two still add up to it.
                const owed = data.bill.owedMinor;
                const settlesAll = (paiseOrZero(state.amount) ?? 0) + (state.tds.trim() ? (paiseOrZero(state.tds) ?? 0) : 0) === owed;
                set({ section: c.section, rate: rateText(c.rateBp), tds: rupeeText(c.tdsMinor), ...(settlesAll ? { amount: rupeeText(Math.max(0, owed - c.tdsMinor)) } : {}) });
              }}
            />
          )}
          <PaymentFields f={state} set={set} errors={shown} modes={modes} accounts={usable} taxableMinor={data.taxableMinor} tdsMaxBp={data.tdsMaxBp} />
          <div className="span-2">
            <FormError error={error} />
            <DialogActions busy={busy} submitLabel={fi.paySave} onCancel={onClose} />
          </div>
        </Form>
      ) : null}
    </Dialog>
  );
}

/** Corrects a payment with a reason. From the petty cash, its amount and mode stay as the cash book has them. */
export function CorrectPaymentDialog({ orgId, payment, onClose, onDone }: { orgId: string; payment: Payment; onClose: () => void; onDone: (note: string) => void }) {
  const form = useAsync(() => payForm(orgId, payment.bill.kind, payment.bill.id), [orgId, payment.bill.kind, payment.bill.id]);
  const accounts = useAsync(() => listBankAccounts(orgId, payment.branchId), [orgId, payment.branchId]);
  const today = todayIST();
  const [f, setF] = useState<FormState>({
    paidOn: payment.paidOn,
    amount: rupeeText(payment.amountMinor),
    rate: rateText(payment.tdsBp),
    tds: rupeeText(payment.tdsMinor),
    section: payment.tdsSection,
    mode: payment.mode,
    accountId: payment.account?.id ?? '',
    reference: payment.reference,
    advance: payment.advance,
    note: payment.note,
  });
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const petty = payment.mode === 'PETTY_CASH';
  // What may be settled: what is still owed, and what this payment settles now.
  const owed = (form.data?.bill.owedMinor ?? 0) + payment.amountMinor + payment.tdsMinor;
  const usable = (accounts.data?.accounts ?? []).filter((a) => a.status === 'ACTIVE');
  const { errors, input } = checkPayment(
    { ...f, paidOn: petty ? payment.paidOn : f.paidOn, mode: petty ? 'PETTY_CASH' : f.mode },
    owed,
    form.data?.tdsMaxBp ?? 3000,
    today,
    usable.length > 0 || !!payment.account,
    payment.tdsMinor,
  );
  const reasonError = reason.trim().length < 3 ? fi.correctReasonError : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!input || reasonError) return;
    await correctPayment(orgId, payment.billPaymentId, { ...input, paidOn: input.paidOn ?? payment.paidOn, reason: reason.trim() });
    onDone(fi.correctedDone);
    onClose();
  });
  // A bank account closed since stays offered for the payment that names it.
  const listed = usable;
  const withOwn =
    payment.account && !listed.some((a) => a.accountId === payment.account!.id) ? [...listed, { accountId: payment.account.id, name: payment.account.name, last4: payment.account.last4 }] : listed;
  return (
    <Dialog title={fi.correctTitle(payment.number)} onClose={onClose} busy={busy} wide>
      {form.loading && !form.data ? (
        <SkeletonRows rows={3} />
      ) : form.error && !form.data ? (
        <ErrorState message={form.error} onRetry={form.reload} />
      ) : (
        <Form onSubmit={submit} issues={issues} className="form-grid">
          <p className="span-2 muted">{petty ? fi.correctPettyHint : fi.correctHint}</p>
          <PaymentFields
            f={f}
            set={(patch) => setF((was) => ({ ...was, ...patch }))}
            errors={touched ? errors : {}}
            modes={petty ? ['PETTY_CASH'] : MODES.filter((m) => m !== 'PETTY_CASH')}
            accounts={withOwn}
            taxableMinor={form.data?.taxableMinor ?? 0}
            tdsMaxBp={form.data?.tdsMaxBp ?? 3000}
            lockAmount={petty}
          />
          <div className="span-2">
            <TextField name="reason" label={fi.correctReason} value={reason} onChange={setReason} error={touched ? reasonError : undefined} />
          </div>
          <div className="span-2">
            <FormError error={error} />
            <DialogActions busy={busy} submitLabel={fi.correctSave} onCancel={onClose} />
          </div>
        </Form>
      )}
    </Dialog>
  );
}

/**
 * Payments in a table: number (reversed ones marked), day, the bill, the vendor, what was paid and the TDS, the mode
 * and the account; with Correct and Reverse for those who may change it. `showBill` false on a bill's own page.
 */
export function PaymentsTable({ orgId, payments, label, showBill = true, onChanged }: { orgId: string; payments: Payment[]; label: string; showBill?: boolean; onChanged: (note: string) => void }) {
  const [correcting, setCorrecting] = useState<Payment | null>(null);
  const [reversing, setReversing] = useState<Payment | null>(null);
  const anyChange = payments.some((p) => p.canChange);
  return (
    <>
      <TableWrap label={label}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{fi.colPayNumber}</th>
              <th scope="col">{fi.colPaidOn}</th>
              {showBill && <th scope="col">{fi.colBill}</th>}
              {showBill && <th scope="col">{fi.colVendor}</th>}
              <th scope="col" className="num">
                {fi.colPaid}
              </th>
              <th scope="col" className="num">
                {fi.colTds}
              </th>
              <th scope="col">{fi.colMode}</th>
              <th scope="col">{fi.colFrom}</th>
              {anyChange && (
                <th scope="col">
                  <span className="sr-only">{fi.colActions}</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {payments.map((p) => {
              const to = billLink(p);
              return (
                <tr key={p.billPaymentId}>
                  <td className="nowrap">
                    {p.number}
                    {p.status === 'REVERSED' && (
                      <div>
                        <Badge tone="danger">{fi.reversed}</Badge>
                      </div>
                    )}
                    {p.advance && (
                      <div>
                        <Badge tone="info">{fi.advanceBadge}</Badge>
                      </div>
                    )}
                    {p.corrections.length > 0 && <div className="small muted">{fi.corrected(p.corrections.length)}</div>}
                    {p.earlier && <div className="small muted">{fi.earlierPayment}</div>}
                  </td>
                  <td className="nowrap">{dayWords(p.paidOn)}</td>
                  {showBill && (
                    <td className="nowrap">
                      {to ? (
                        <Link to={to} aria-label={fi.openBill(p.bill.number)}>
                          {p.bill.number}
                        </Link>
                      ) : (
                        p.bill.number
                      )}
                      {p.bill.billNumber && <div className="small muted">{fi.billOf(p.bill.billNumber)}</div>}
                    </td>
                  )}
                  {showBill && (
                    <td>
                      {p.vendor.name}
                      {p.vendor.pan && <div className="small muted">{p.vendor.pan}</div>}
                    </td>
                  )}
                  <td className="num">{money(p.amountMinor)}</td>
                  <td className="num">{p.tdsMinor ? fi.tdsText(money(p.tdsMinor), p.tdsSection) : '—'}</td>
                  <td>
                    {fi.modesShort[p.mode]}
                    {p.reference && <div className="small muted">{p.reference}</div>}
                  </td>
                  <td className="small">{p.account ? fi.accountShown(p.account.name, p.account.last4) : '—'}</td>
                  {anyChange && (
                    <td className="row">
                      {p.canChange && (
                        <>
                          <button type="button" className="btn btn-text" onClick={() => setCorrecting(p)} aria-label={fi.correctWhat(p.number)}>
                            {fi.correct}
                          </button>
                          <button type="button" className="btn btn-text" onClick={() => setReversing(p)} aria-label={fi.reverseWhat(p.number)}>
                            {fi.reverse}
                          </button>
                        </>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
      {correcting && <CorrectPaymentDialog orgId={orgId} payment={correcting} onClose={() => setCorrecting(null)} onDone={onChanged} />}
      {reversing && (
        <ConfirmWithReason
          title={fi.reverseTitle(reversing.number)}
          body={fi.reverseBody}
          confirmLabel={fi.reverse}
          onClose={() => setReversing(null)}
          onConfirm={async (reason) => {
            await reversePayment(orgId, reversing.billPaymentId, reason);
            setReversing(null);
            onChanged(fi.reversedDone);
          }}
        />
      )}
    </>
  );
}

/** A payment as a row of the register's export. */
export function paymentRow(p: Payment, branchName: (id: string) => string) {
  return [
    p.number,
    p.paidOn,
    branchName(p.branchId),
    p.bill.number,
    p.bill.billNumber,
    p.bill.orderNumber ?? '',
    p.bill.category ?? '',
    p.vendor.name,
    p.vendor.pan ?? '',
    p.vendor.nri ? fi.yes : '',
    p.amountMinor / 100,
    p.tdsMinor / 100,
    p.tdsBp ? p.tdsBp / 100 : '',
    p.tdsSection,
    fi.modesShort[p.mode],
    p.reference,
    p.account ? fi.accountShown(p.account.name, p.account.last4) : '',
    p.advance ? fi.yes : '',
    p.status === 'REVERSED' ? fi.reversed : fi.statusRecorded,
    p.createdBy.name,
  ];
}

/** The header of the register's export, in the order of `paymentRow`. */
export const paymentHeader = () => {
  const c = fi.exportCols;
  return [
    c.number,
    c.paidOn,
    c.branch,
    c.bill,
    c.vendorBill,
    c.order,
    c.category,
    c.vendor,
    c.pan,
    c.nri,
    c.paid,
    c.tds,
    c.tdsRate,
    c.section,
    c.mode,
    c.reference,
    c.account,
    c.advance,
    c.status,
    c.by,
  ];
};

/**
 * The payments made on bills, on a bill's own page or an order's (its bills): for those who pay or approve bills at
 * the branch (finance-payments decides), with Correct and Reverse for those who may.
 */
export function BillPayments({ orgId, branchId, bills, onChanged }: { orgId: string; branchId: string; bills: { kind: BillKind; id: string }[]; onChanged: (note: string) => void }) {
  const { claims } = useAuth();
  const sees = can(claims, 'expenses.pay', orgId, branchId) || can(claims, 'expenses.approve', orgId, branchId);
  const key = bills.map((b) => b.id).join(',');
  const list = useAsync(
    async () => (sees && bills.length ? (await Promise.all(bills.map((bill) => listPayments(orgId, branchId, { bill })))).flatMap((r) => r.payments) : []),
    // The bills are named by `key`, so a new array with the same bills reads nothing again.
    [orgId, branchId, sees, key],
  );
  if (!sees || !bills.length) return null;
  const payments = list.data ?? [];
  return (
    <section className="section" aria-labelledby="bill-payments">
      <h2 id="bill-payments">{fi.billPayments}</h2>
      {list.loading && !list.data ? (
        <SkeletonRows rows={1} />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !payments.length ? (
        <p className="muted">{fi.noBillPayments}</p>
      ) : (
        <PaymentsTable
          orgId={orgId}
          payments={payments}
          label={fi.billPayments}
          showBill={bills.length > 1}
          onChanged={(note) => {
            list.reload();
            onChanged(note);
          }}
        />
      )}
    </section>
  );
}
