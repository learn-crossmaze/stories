// A payment's papers (docs/INVOICES.md): its receipt (every member payment has one), its tax invoice where the branch
// issued one, and a refund's credit note. Each opens in the console's file viewer; the server checks the right again.
import { type Payment, hasReceipt } from '../../data/billing';
import { openInvoice, openReceipt } from '../../data/invoices';
import { iv } from '../../strings/invoices';
import { useAction } from '../components/Dialog';

export function PaymentPapers({ orgId, payment }: { orgId: string; payment: Payment }) {
  const action = useAction();
  const receipt = hasReceipt(payment);
  const invoice = payment.direction === 'IN' ? payment.invoice : null;
  const credit = payment.direction === 'OUT' ? payment.creditNote : null;
  if (!receipt && !invoice && !credit) return null;
  return (
    <span className="paper-links">
      {receipt && (
        <button
          type="button"
          className="btn btn-text"
          disabled={action.busy}
          aria-label={payment.receipt ? iv.receiptOf(payment.receipt.number) : undefined}
          onClick={() => void action.run(() => openReceipt(orgId, payment.id), 'receipt')}
        >
          {action.pending === 'receipt' ? '…' : iv.receipt}
        </button>
      )}
      {invoice && (
        <button
          type="button"
          className="btn btn-text"
          disabled={action.busy}
          aria-label={iv.invoiceOf(invoice.number)}
          onClick={() => void action.run(() => openInvoice(orgId, invoice.invoiceId), 'invoice')}
        >
          {action.pending === 'invoice' ? '…' : iv.invoice}
        </button>
      )}
      {credit && (
        <button
          type="button"
          className="btn btn-text"
          disabled={action.busy}
          aria-label={iv.creditNoteOf(credit.number)}
          onClick={() => void action.run(() => openInvoice(orgId, credit.invoiceId), 'credit')}
        >
          {action.pending === 'credit' ? '…' : iv.creditNote}
        </button>
      )}
      {action.error && (
        <span className="field-error" role="alert">
          {action.error}
        </span>
      )}
    </span>
  );
}
