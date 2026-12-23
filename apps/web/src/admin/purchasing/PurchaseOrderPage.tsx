// Purchasing → Purchase orders → one order (docs/PURCHASING.md §3–§7): its lines with what came, what is short and
// what came beyond it, its deliveries and bills, and what the person may do now: change it and send it for approval,
// take it back, approve it or send it back, send it to the vendor (by email with the PDF, on WhatsApp from the staff
// member's own phone (D112), or by hand), record other items received, record a bill and pay it (in parts too, with
// the payments made listed), close or cancel it. Books come in through Receive books, which picks the
// order. Server: functions/src/purchasing.
import { Fragment, type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';

import { approveOrder, cancelOrder, closeOrder, getOrder, type Order, openOrderPdf, receiveItems, sendBackOrder, type SendMethod, sendOrder, withdrawOrder } from '../../data/purchasing';
import { paths } from '../../paths';
import { money, when } from '../../shared/format';
import { whatsappLink } from '../../shared/PhoneLink';
import { ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { fi } from '../../strings/finance';
import { pu } from '../../strings/purchasing';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';
import { BillPayments } from '../finance/payments';
import { BillDialog, BillTable } from './bills';
import { OrderDialog } from './OrderDialog';
import { OrderBadge } from './PurchaseOrdersPage';

function ApproveDialog({ orgId, order, onClose, onDone }: { orgId: string; order: Order; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, issues, submit } = useSubmit(async () => {
    await approveOrder(orgId, order.orderId, note.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={`${pu.approve}: ${order.number}`} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">
          {order.vendor.name} · {money(order.totals.totalMinor)}
        </p>
        <TextField name="note" label={pu.approveNote} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={pu.approve} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/**
 * By email with the PDF (where email is on), on WhatsApp (a chat opens on the person's own phone or computer with the
 * message written in; they attach the PDF and send it there, D112), or marked as sent by hand after downloading it.
 */
function SendDialog({ orgId, order, sendTo, sendPhone, onClose, onDone }: { orgId: string; order: Order; sendTo: string; sendPhone: string; onClose: () => void; onDone: (note: string) => void }) {
  const [how, setHow] = useState<SendMethod>(sendTo ? 'EMAIL' : sendPhone ? 'WHATSAPP' : 'MANUAL');
  const [email, setEmail] = useState(sendTo);
  const [phone, setPhone] = useState(sendPhone);
  const [chat, setChat] = useState<string | null>(null);
  const download = useAction();
  const { busy, error, issues, submit } = useSubmit(async () => {
    const r = await sendOrder(orgId, order.orderId, how, how === 'EMAIL' ? { email: email.trim() } : how === 'WHATSAPP' ? { phone: phone.trim() } : {});
    if (r.whatsapp) {
      const link = whatsappLink(`+${r.whatsapp.phone}`, r.whatsapp.text);
      setChat(link);
      window.open(link, '_blank', 'noopener');
      return;
    }
    onDone(r.emailed ? pu.sentByEmail(r.to ?? email) : pu.markedSent);
    onClose();
  });
  if (chat)
    return (
      <Dialog
        title={pu.sendTitle(order.number)}
        onClose={() => {
          onDone(fi.whatsAppOpened);
          onClose();
        }}
        narrow
      >
        <p>{fi.whatsAppOpened}</p>
        <p>
          <a href={chat} target="_blank" rel="noopener noreferrer">
            {fi.whatsAppLink}
          </a>
        </p>
        <div className="dialog-actions">
          <button
            type="button"
            className="btn btn-filled"
            onClick={() => {
              onDone(fi.whatsAppOpened);
              onClose();
            }}
          >
            {fi.close}
          </button>
        </div>
      </Dialog>
    );
  return (
    <Dialog title={pu.sendTitle(order.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <fieldset className="choices">
          <legend className="sr-only">{pu.sendToVendor}</legend>
          <label className="check">
            <input type="radio" name="how" checked={how === 'EMAIL'} onChange={() => setHow('EMAIL')} /> {pu.sendByEmail}
          </label>
          {how === 'EMAIL' && <TextField name="email" label={pu.sendEmailTo} hint={pu.sendEmailHint} type="email" value={email} onChange={setEmail} />}
          <label className="check">
            <input type="radio" name="how" checked={how === 'WHATSAPP'} onChange={() => setHow('WHATSAPP')} /> {fi.sendByWhatsApp}
          </label>
          {how === 'WHATSAPP' && (
            <>
              <TextField name="phone" label={fi.sendWhatsAppTo} hint={fi.sendWhatsAppHint} type="tel" value={phone} onChange={setPhone} />
              <p className="muted small">
                <button type="button" className="btn btn-text" disabled={download.busy} onClick={() => void download.run(() => openOrderPdf(orgId, order.orderId))}>
                  {pu.download}
                </button>
              </p>
            </>
          )}
          <label className="check">
            <input type="radio" name="how" checked={how === 'MANUAL'} onChange={() => setHow('MANUAL')} /> {pu.sendByHand}
          </label>
          {how === 'MANUAL' && (
            <p className="muted small">
              {pu.sendHandHint}{' '}
              <button type="button" className="btn btn-text" disabled={download.busy} onClick={() => void download.run(() => openOrderPdf(orgId, order.orderId))}>
                {pu.download}
              </button>
            </p>
          )}
        </fieldset>
        <FormError error={error ?? download.error} />
        <DialogActions busy={busy} submitLabel={pu.sendButton} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Other items (not books) that came, line by line; more than is still to come needs a reason. */
function ReceiveItemsDialog({ orgId, order, onClose, onDone }: { orgId: string; order: Order; onClose: () => void; onDone: () => void }) {
  const others = order.lines.filter((l) => l.kind === 'OTHER');
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(others.map((l) => [l.lineId, String(l.short)])));
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, issues, submit } = useSubmit(async () => {
    const lines = others.flatMap((l) => {
      const q = Number(qty[l.lineId] ?? 0);
      return Number.isInteger(q) && q > 0 ? [{ lineId: l.lineId, quantity: q }] : [];
    });
    await receiveItems(orgId, order.orderId, lines, reason.trim(), note.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={pu.receiveItemsTitle} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        {others.map((l, i) => (
          <TextField
            key={l.lineId}
            name={`lines.${i}.quantity`}
            label={`${l.title} (${pu.colShort.toLowerCase()}: ${l.short})`}
            value={qty[l.lineId] ?? ''}
            onChange={(v) => setQty((q) => ({ ...q, [l.lineId]: v }))}
          />
        ))}
        <TextField name="excessReason" label={pu.excessReason} hint={pu.excessReasonHint} value={reason} onChange={setReason} />
        <TextField name="note" label={pu.receiveNote} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={pu.receiveItems} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function CloseDialog({ orgId, order, onClose, onDone }: { orgId: string; order: Order; onClose: () => void; onDone: () => void }) {
  const short = order.lines.some((l) => l.short > 0);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (short && reason.trim().length < 3) return;
    await closeOrder(orgId, order.orderId, reason.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={pu.closeTitle} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{pu.closeHint}</p>
        {short && <TextField name="reason" label={pu.closeReason} value={reason} onChange={setReason} error={touched && reason.trim().length < 3 ? t.required : undefined} />}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={pu.close} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

type Open = 'edit' | 'approve' | 'sendBack' | 'send' | 'items' | 'bill' | 'close' | 'cancel' | null;

export function PurchaseOrderPage() {
  const { orderId = '' } = useParams();
  const { org, branchName } = useWorkspace();
  const one = useAsync(() => (org ? getOrder(org.id, orderId) : Promise.resolve(null)), [org?.id, orderId]);
  const [open, setOpen] = useState<Open>(null);
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  if (!org) return <NoOrgState />;
  if (one.loading && !one.data) return <SkeletonRows />;
  const data = one.data;
  if (!data) return <ErrorState message={one.error ?? pu.noOrders} onRetry={one.reload} />;
  const o = data.order;
  const { can } = data;
  const after = (note: string) => {
    setDone(note);
    one.reload();
  };
  const short = o.lines.filter((l) => l.short > 0 && ['PARTLY_RECEIVED', 'CLOSED'].includes(o.status));
  const excess = o.lines.filter((l) => l.excess > 0);
  const hasBooks = o.lines.some((l) => l.kind === 'BOOK');
  const fields: [string, ReactNode][] = [
    [pu.colBranch, branchName(o.branchId)],
    [pu.vendor, `${o.vendor.name}${o.vendor.gstin ? ` · ${pu.gstinOf(o.vendor.gstin)}` : ''}`],
    [pu.orderDate, dayWords(o.orderDate)],
    [pu.expectedOn, o.expectedOn ? dayWords(o.expectedOn) : null],
    [pu.raisedBy, o.createdBy.name],
    [pu.approvalLevel, o.approval ? pu.level[o.approval.level] : null],
    [pu.decidedBy, o.decidedBy ? `${o.decidedBy.name}, ${when(o.decidedAt)}` : null],
    [pu.sentTo, o.sent ? pu.sentHow(o.sent.method, o.sent.to, dayWords(o.sent.on)) : ['APPROVED'].includes(o.status) ? pu.notSent : null],
    [pu.orderNotes, o.notes || null],
    [pu.closeReason, o.closeReason || null],
    [pu.cancelReason, o.cancelReason || null],
  ];
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <p className="muted small">
            <Link to={`${paths.adminFinance}?tab=orders`}>{pu.backToOrders}</Link>
          </p>
          <h1>
            {o.number} <OrderBadge status={o.status} />
          </h1>
          <p className="muted">
            {o.vendor.name} · {money(o.totals.totalMinor)}
          </p>
        </div>
        <div className="toolbar">
          {can.edit && (
            <button type="button" className="btn btn-filled" onClick={() => setOpen('edit')}>
              {pu.edit}
            </button>
          )}
          {can.withdraw && (
            <button
              type="button"
              className="btn btn-outlined"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await withdrawOrder(org.id, o.orderId);
                  after(pu.withdrawn);
                })
              }
            >
              {pu.withdraw}
            </button>
          )}
          {can.decide && (
            <>
              <button type="button" className="btn btn-filled" onClick={() => setOpen('approve')}>
                {pu.approve}
              </button>
              <button type="button" className="btn btn-outlined" onClick={() => setOpen('sendBack')}>
                {pu.sendBack}
              </button>
            </>
          )}
          {can.send && (
            <button type="button" className="btn btn-filled" onClick={() => setOpen('send')}>
              {pu.sendToVendor}
            </button>
          )}
          <button type="button" className="btn btn-outlined" disabled={action.busy} onClick={() => void action.run(() => openOrderPdf(org.id, o.orderId))}>
            {pu.download}
          </button>
          {can.receiveItems && (
            <button type="button" className="btn btn-outlined" onClick={() => setOpen('items')}>
              {pu.receiveItems}
            </button>
          )}
          {can.bill && (
            <button type="button" className="btn btn-outlined" onClick={() => setOpen('bill')}>
              {pu.recordBill}
            </button>
          )}
          {can.close && (
            <button type="button" className="btn btn-text" onClick={() => setOpen('close')}>
              {pu.close}
            </button>
          )}
          {can.cancel && (
            <button type="button" className="btn btn-text" onClick={() => setOpen('cancel')}>
              {pu.cancel}
            </button>
          )}
        </div>
      </header>
      {done && <Notice tone="ok">{done}</Notice>}
      {action.error && <Notice tone="error">{action.error}</Notice>}
      {o.status === 'DRAFT' && o.decisionNote && <Notice tone="warn">{o.decisionNote}</Notice>}
      {hasBooks && ['APPROVED', 'SENT', 'PARTLY_RECEIVED'].includes(o.status) && (
        <p className="muted">
          {pu.receiveBooksHint} <Link to={`${paths.adminBooksBulk}?order=${o.orderId}`}>{pu.receiveBooks}</Link>
        </p>
      )}

      <section className="card" aria-labelledby="order-details">
        <h2 id="order-details" className="h3">
          {pu.facts}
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

      <section className="section" aria-labelledby="order-lines">
        <h2 id="order-lines">{pu.linesLegend}</h2>
        <TableWrap label={pu.linesLegend}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">{pu.colItem}</th>
                <th scope="col" className="num">
                  {pu.colOrdered}
                </th>
                <th scope="col" className="num">
                  {pu.colPrice}
                </th>
                <th scope="col" className="num">
                  {pu.colDiscount}
                </th>
                <th scope="col" className="num">
                  {pu.colGst}
                </th>
                <th scope="col" className="num">
                  {pu.colAmount}
                </th>
                <th scope="col" className="num">
                  {pu.colReceived}
                </th>
                <th scope="col" className="num">
                  {pu.colBilled}
                </th>
              </tr>
            </thead>
            <tbody>
              {o.lines.map((l, i) => (
                <tr key={l.lineId}>
                  <td>{i + 1}</td>
                  <td>
                    {l.title}
                    <div className="small muted">{[pu.kind[l.kind], l.isbn ? pu.isbnOf(l.isbn) : '', l.author].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td className="num">{l.quantity}</td>
                  <td className="num">{l.unitPriceMinor ? money(l.unitPriceMinor) : fi.noPrice}</td>
                  <td className="num">{l.discountBp ? `${l.discountBp / 100}%` : '—'}</td>
                  <td className="num">{pu.gstLabel(l.gstBp)}</td>
                  <td className="num">{money(l.totalMinor)}</td>
                  <td className="num">{l.receivedQty}</td>
                  <td className="num">{l.billedQty}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
        <dl className="facts" aria-label={pu.totalsLegend}>
          <dt>{pu.beforeDiscount}</dt>
          <dd>{money(o.totals.grossMinor)}</dd>
          {o.totals.discountMinor > 0 && (
            <>
              <dt>{pu.discountTotal}</dt>
              <dd>− {money(o.totals.discountMinor)}</dd>
            </>
          )}
          <dt>{pu.gstTotal}</dt>
          <dd>{money(o.totals.gstMinor)}</dd>
          <dt>{pu.grandTotal}</dt>
          <dd>
            <strong>{money(o.totals.totalMinor)}</strong>
          </dd>
        </dl>
        {(short.length > 0 || excess.length > 0 || o.status === 'RECEIVED' || o.status === 'CLOSED') && (
          <>
            <h3>{pu.shortList}</h3>
            {short.length || excess.length ? (
              <ul>
                {short.map((l) => (
                  <li key={`s${l.lineId}`}>{pu.shortLine(l.title, l.short)}</li>
                ))}
                {excess.map((l) => (
                  <li key={`e${l.lineId}`}>{pu.excessLine(l.title, l.excess)}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">{pu.noShort}</p>
            )}
          </>
        )}
      </section>

      <section className="section" aria-labelledby="order-deliveries">
        <h2 id="order-deliveries">{pu.deliveries}</h2>
        {!data.receipts.length ? (
          <p className="muted">{pu.noDeliveries}</p>
        ) : (
          <ul className="list">
            {data.receipts.map((r) => (
              <li key={r.receiptId}>
                <strong>{pu.deliverySource[r.source]}</strong>: {r.lines.map((l) => pu.deliveryLine(l.title, l.quantity, l.excess)).join('; ')}
                <div className="small muted">
                  {pu.deliveryBy(r.by, when(r.at))}
                  {r.excessReason && ` · ${r.excessReason}`}
                  {r.note && ` · ${r.note}`}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="section" aria-labelledby="order-bills">
        <h2 id="order-bills">{pu.bills}</h2>
        {!data.bills.length ? <p className="muted">{pu.noBills}</p> : <BillTable orgId={org.id} bills={data.bills} label={pu.bills} canManage={can.bill} onChanged={after} />}
      </section>
      <BillPayments
        orgId={org.id}
        branchId={o.branchId}
        bills={data.bills.filter((b) => b.settledMinor > 0 || b.status === 'PART_PAID').map((b) => ({ kind: 'VENDOR_BILL' as const, id: b.billId }))}
        onChanged={after}
      />

      {open === 'edit' && (
        <OrderDialog
          orgId={org.id}
          branchId={o.branchId}
          existing={o}
          onClose={() => setOpen(null)}
          onSaved={(r) => after(r.status === 'DRAFT' ? pu.saved(r.number) : pu.submitted(r.number, r.status === 'APPROVED'))}
        />
      )}
      {open === 'approve' && <ApproveDialog orgId={org.id} order={o} onClose={() => setOpen(null)} onDone={() => after(pu.approved)} />}
      {open === 'sendBack' && (
        <ConfirmWithReason
          title={pu.sendBackTitle}
          body={pu.sendBackReason}
          confirmLabel={pu.sendBack}
          onClose={() => setOpen(null)}
          onConfirm={async (reason) => {
            await sendBackOrder(org.id, o.orderId, reason);
            setOpen(null);
            after(pu.sentBack);
          }}
        />
      )}
      {open === 'send' && <SendDialog orgId={org.id} order={o} sendTo={data.sendTo ?? ''} sendPhone={data.sendPhone ?? ''} onClose={() => setOpen(null)} onDone={after} />}
      {open === 'items' && <ReceiveItemsDialog orgId={org.id} order={o} onClose={() => setOpen(null)} onDone={() => after(pu.itemsRecorded)} />}
      {open === 'bill' && <BillDialog orgId={org.id} order={o} onClose={() => setOpen(null)} onDone={(dueOn) => after(pu.billSaved(dayWords(dueOn)))} />}
      {open === 'close' && <CloseDialog orgId={org.id} order={o} onClose={() => setOpen(null)} onDone={() => after(pu.closed)} />}
      {open === 'cancel' && (
        <ConfirmWithReason
          title={pu.cancelTitle}
          body={pu.cancelReason}
          confirmLabel={pu.cancel}
          onClose={() => setOpen(null)}
          onConfirm={async (reason) => {
            await cancelOrder(org.id, o.orderId, reason);
            setOpen(null);
            after(pu.cancelled);
          }}
        />
      )}
    </>
  );
}
