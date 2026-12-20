// Vendor bills on screen (docs/PURCHASING.md §7): recording one against an order, its table with what was flagged, and
// marking one paid or cancelling one recorded by mistake. Used by an order's page and by Purchasing → Vendor bills.
import { useState } from 'react';
import { Link } from 'react-router';

import { type Bill, type BillFlag, cancelBill, lineFigures, type Order, payBill, saveBill } from '../../data/purchasing';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { Badge, makeStatusBadge, TableWrap } from '../../shared/ui';
import { pu } from '../../strings/purchasing';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, TextField, useSubmit } from '../components/Dialog';
import { dayWords, paiseOf, paiseOrZero } from '../cash/parts';

export const BillBadge = makeStatusBadge<Bill['status']>({ UNPAID: 'warn', PAID: 'ok', CANCELLED: 'muted' }, pu.billStatus);

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** A flag in plain words. */
export function flagText(f: BillFlag): string {
  if (f.kind === 'AMOUNT_DIFFERS') return pu.differs(money(Math.abs(f.differenceMinor)), f.differenceMinor > 0);
  if (f.kind === 'SAME_NUMBER') return pu.sameNumber(f.orderNumbers);
  return pu.moreThanReceived(f.title, f.billed, f.received);
}

/** A bill against an order: what it bills line by line (what came and isn't billed yet, to start with), its amount, and why it differs. */
export function BillDialog({ orgId, order, onClose, onDone }: { orgId: string; order: Order; onClose: () => void; onDone: (dueOn: string) => void }) {
  const [billNumber, setBillNumber] = useState('');
  const [billDate, setBillDate] = useState(todayIST());
  const [dueOn, setDueOn] = useState('');
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(order.lines.map((l) => [l.lineId, String(Math.max(0, l.receivedQty - l.billedQty))])));
  const [amount, setAmount] = useState('');
  const [gst, setGst] = useState('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const billed = order.lines.flatMap((l) => {
    const q = Number(qty[l.lineId] ?? 0);
    return Number.isInteger(q) && q > 0 ? [{ line: l, quantity: q }] : [];
  });
  const expected = billed.reduce((n, b) => n + lineFigures(b.line, b.quantity).totalMinor, 0);
  const paise = paiseOf(amount);
  const gstPaise = gst.trim() ? paiseOrZero(gst) : 0;
  const problems = {
    billNumber: billNumber.trim() ? undefined : pu.billNumber,
    billDate: isDay(billDate) && billDate <= todayIST() ? undefined : pu.billDate,
    lines: billed.length ? undefined : pu.needLine,
    amount: paise ? undefined : pu.priceError,
    gst: gstPaise !== null && (!paise || gstPaise <= paise) ? undefined : pu.priceError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(problems).some(Boolean)) return;
    const r = await saveBill(orgId, order.orderId, {
      billNumber: billNumber.trim(),
      billDate,
      dueOn: isDay(dueOn) ? dueOn : null,
      lines: billed.map((b) => ({ lineId: b.line.lineId, quantity: b.quantity })),
      amountMinor: paise!,
      gstMinor: gstPaise ?? 0,
      differenceNote: note.trim(),
    });
    onDone(r.dueOn);
    onClose();
  });
  const err = (k: keyof typeof problems) => (touched ? problems[k] : undefined);
  return (
    <Dialog title={pu.billTitle(order.number)} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="billNumber" label={pu.billNumber} value={billNumber} onChange={setBillNumber} error={err('billNumber')} />
        <TextField name="billDate" label={pu.billDate} type="date" value={billDate} onChange={setBillDate} error={err('billDate')} />
        <TextField name="dueOn" label={pu.dueOn} hint={pu.dueOnHint(order.vendor.paymentTermsDays)} type="date" value={dueOn} onChange={setDueOn} />
        <div className="span-2">
          <TableWrap label={pu.linesLegend}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{pu.colItem}</th>
                  <th scope="col" className="num">
                    {pu.colReceived}
                  </th>
                  <th scope="col" className="num">
                    {pu.colBilled}
                  </th>
                  <th scope="col">{pu.billQty}</th>
                </tr>
              </thead>
              <tbody>
                {order.lines.map((l, i) => (
                  <tr key={l.lineId}>
                    <td>{l.title}</td>
                    <td className="num">{l.receivedQty}</td>
                    <td className="num">{l.billedQty}</td>
                    <td>
                      <TextField name={`lines.${i}.quantity`} label={pu.billQty} value={qty[l.lineId] ?? ''} onChange={(v) => setQty((q) => ({ ...q, [l.lineId]: v }))} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {touched && problems.lines && <p className="field-error">{problems.lines}</p>}
        </div>
        <TextField name="amountMinor" label={pu.billAmount} value={amount} onChange={setAmount} error={err('amount')} />
        <TextField name="gstMinor" label={pu.billGst} value={gst} onChange={setGst} error={err('gst')} />
        <p className="span-2 muted small" role="note">
          {pu.expected(money(expected))}
          {paise !== null && paise !== expected && ` ${pu.differs(money(Math.abs(paise - expected)), paise > expected)}`}
        </p>
        <div className="span-2">
          <TextField name="differenceNote" label={pu.differenceNote} hint={pu.differenceHint} value={note} onChange={setNote} />
        </div>
        <div className="span-2">
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={pu.saveBill} onCancel={onClose} />
        </div>
      </Form>
    </Dialog>
  );
}

/** Marks a bill paid: the day and the bank's reference. */
export function PayBillDialog({ orgId, bill, onClose, onDone }: { orgId: string; bill: Bill; onClose: () => void; onDone: () => void }) {
  const [paidOn, setPaidOn] = useState(todayIST());
  const [reference, setReference] = useState('');
  const [touched, setTouched] = useState(false);
  const refError = reference.trim().length < 4 ? pu.referenceError : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (refError || !isDay(paidOn)) return;
    await payBill(orgId, bill.billId, paidOn, reference.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={pu.payTitle(bill.billNumber)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">
          {bill.vendor.name} · {money(bill.amountMinor)}
        </p>
        <TextField name="paidOn" label={pu.paidOn} type="date" value={paidOn} onChange={setPaidOn} />
        <TextField name="reference" label={pu.reference} value={reference} onChange={setReference} error={touched ? refError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={pu.pay} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Bills in a table, each with what can be done with it now. */
export function BillTable({
  orgId,
  bills,
  label,
  canManage,
  showOrder,
  onChanged,
}: {
  orgId: string;
  bills: Bill[];
  label: string;
  canManage: boolean;
  showOrder?: boolean;
  onChanged: (note: string) => void;
}) {
  const [paying, setPaying] = useState<Bill | null>(null);
  const [cancelling, setCancelling] = useState<Bill | null>(null);
  return (
    <>
      <TableWrap label={label}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{pu.colBillNo}</th>
              {showOrder && <th scope="col">{pu.colOrder}</th>}
              <th scope="col">{pu.colVendor}</th>
              <th scope="col">{pu.billDate}</th>
              <th scope="col">{pu.colDue}</th>
              <th scope="col" className="num">
                {pu.colAmount}
              </th>
              <th scope="col">{pu.colStatus}</th>
              {canManage && (
                <th scope="col">
                  <span className="sr-only">{pu.colActions}</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {bills.map((b) => (
              <tr key={b.billId}>
                <td className="nowrap">
                  {b.billNumber}
                  {b.flags.length > 0 && (
                    <div className="small">
                      <Badge tone="warn">{pu.billFlagged}</Badge> {b.flags.map(flagText).join(' ')}
                      {b.differenceNote && <div className="muted">{b.differenceNote}</div>}
                    </div>
                  )}
                </td>
                {showOrder && (
                  <td className="nowrap">
                    <Link to={paths.adminPurchaseOrder(b.orderId)} aria-label={pu.open(b.orderNumber)}>
                      {b.orderNumber}
                    </Link>
                  </td>
                )}
                <td>{b.vendor.name}</td>
                <td className="nowrap">{dayWords(b.billDate)}</td>
                <td className="nowrap">
                  {dayWords(b.dueOn)}
                  {b.overdue && (
                    <div>
                      <Badge tone="danger">{pu.overdue}</Badge>
                    </div>
                  )}
                </td>
                <td className="num">
                  {money(b.amountMinor)}
                  {b.gstMinor > 0 && <div className="small muted">{pu.gstPart(money(b.gstMinor))}</div>}
                </td>
                <td>
                  <BillBadge status={b.status} />
                  {b.paid && <div className="small muted">{pu.bankRef(b.paid.reference, dayWords(b.paid.paidOn))}</div>}
                </td>
                {canManage && (
                  <td className="row">
                    {b.status === 'UNPAID' && (
                      <>
                        <button type="button" className="btn btn-text" onClick={() => setPaying(b)}>
                          {pu.pay}
                          <span className="sr-only"> {b.billNumber}</span>
                        </button>
                        <button type="button" className="btn btn-text" onClick={() => setCancelling(b)}>
                          {pu.cancelBill}
                          <span className="sr-only"> {b.billNumber}</span>
                        </button>
                      </>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {paying && <PayBillDialog orgId={orgId} bill={paying} onClose={() => setPaying(null)} onDone={() => onChanged(pu.paid)} />}
      {cancelling && (
        <ConfirmWithReason
          title={pu.cancelBillTitle}
          body={pu.cancelBillHint}
          confirmLabel={pu.cancelBill}
          onClose={() => setCancelling(null)}
          onConfirm={async (reason) => {
            await cancelBill(orgId, cancelling.billId, reason);
            setCancelling(null);
            onChanged(pu.billCancelled);
          }}
        />
      )}
    </>
  );
}
