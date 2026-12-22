// A purchase order being written (docs/PURCHASING.md §3): the vendor, its dates and notes, and its lines: books (a
// title found in the catalogue, or an ISBN looked up; a new one is added to the catalogue when it comes) and other
// items, each with its quantity, price, discount and GST. The figures are worked out as the server works them out;
// the server's are what is kept. Kept as a draft, or sent for approval (approved at once up to the amount approved as
// it is sent).
import { useEffect, useRef, useState } from 'react';

import { lookupIsbn } from '../../data/bulkBooks';
import { ratesToOffer, startRate } from '../../data/control';
import { levelFor, type LineInput, lineFigures, listVendors, type Order, type OrderStatus, purchasingSettings, saveOrder, totalsOf } from '../../data/purchasing';
import { todayIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { normalizeIsbn } from '../../shared/isbn';
import { ErrorState, Icon, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { fi } from '../../strings/finance';
import { pu } from '../../strings/purchasing';
import { BookPicker } from '../catalogue/BookPicker';
import { Dialog, Form, FormError, IssueAt, SelectField, TextArea, TextField, useSubmit } from '../components/Dialog';
import { paiseOrZero, rupeeText } from '../cash/parts';
import { useControl } from '../useControl';

/** A line as typed: numbers as text until they are sent. */
interface Draft {
  key: number;
  kind: LineInput['kind'];
  bookId: string | null;
  isbn: string;
  title: string;
  author: string;
  quantity: string;
  price: string;
  discount: string;
  gstBp: number;
  /** The rate the line had when the order was opened: kept on it if taken off the list since (D95); null for a new line. */
  storedGstBp: number | null;
  /** What the ISBN turned out to be: in the catalogue, a new title, or not found. */
  looked: 'catalogue' | 'new' | 'notFound' | null;
}

let nextKey = 1;
/** A new line, at the usual rate for its kind while that is on the organisation's list (else the list's first). */
const blank = (kind: LineInput['kind'], rates: number[]): Draft => ({
  key: nextKey++,
  kind,
  bookId: null,
  isbn: '',
  title: '',
  author: '',
  quantity: '1',
  price: '',
  discount: '',
  gstBp: startRate(rates, kind === 'BOOK' ? 0 : 1800),
  storedGstBp: null,
  looked: null,
});
const fromLine = (l: Order['lines'][number]): Draft => ({
  key: nextKey++,
  kind: l.kind,
  bookId: l.bookId,
  isbn: l.isbn ?? '',
  title: l.title,
  author: l.author,
  quantity: String(l.quantity),
  price: rupeeText(l.unitPriceMinor),
  discount: l.discountBp ? String(l.discountBp / 100) : '',
  gstBp: l.gstBp,
  storedGstBp: l.gstBp,
  looked: l.bookId ? 'catalogue' : l.isbn ? 'new' : null,
});

const discountBp = (text: string) => {
  if (!text.trim()) return 0;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 100) : null;
};
const wholeQty = (text: string) => (/^\d+$/.test(text.trim()) && Number(text) >= 1 && Number(text) <= 10_000 ? Number(text) : null);

export function OrderDialog({
  orgId,
  branchId,
  existing,
  onClose,
  onSaved,
}: {
  orgId: string;
  branchId: string;
  existing?: Order;
  onClose: () => void;
  onSaved: (r: { orderId: string; number: string; status: OrderStatus }) => void;
}) {
  // The rates Master Control offers, and the one a line of this order already had (D95).
  const { gstRates } = useControl();
  const form = useAsync(async () => {
    const [vendors, settings] = await Promise.all([listVendors(orgId), purchasingSettings(orgId)]);
    return { vendors: vendors.vendors, settings: settings.settings };
  }, [orgId]);
  const [vendorId, setVendorId] = useState(existing?.vendor.id ?? '');
  const [orderDate, setOrderDate] = useState(existing?.orderDate ?? todayIST());
  const [expectedOn, setExpectedOn] = useState(existing?.expectedOn ?? '');
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [lines, setLines] = useState<Draft[]>(() => existing?.lines.map(fromLine) ?? []);
  // The organisation's rates arrive after the form opened: a new line never keeps a rate no longer offered.
  useEffect(() => {
    setLines((ls) =>
      ls.some((l) => l.storedGstBp === null && !gstRates.includes(l.gstBp))
        ? ls.map((l) => (l.storedGstBp === null && !gstRates.includes(l.gstBp) ? { ...l, gstBp: startRate(gstRates, l.kind === 'BOOK' ? 0 : 1800) } : l))
        : ls,
    );
  }, [gstRates]);
  const [looking, setLooking] = useState<number | null>(null);
  const [touched, setTouched] = useState(false);
  // Which button sent the form: a ref, read when the form is sent (state set in the same click isn't there yet).
  const sendRef = useRef(true);

  const patch = (key: number, change: Partial<Draft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...change } : l)));
  const lookUp = async (d: Draft) => {
    const isbn = normalizeIsbn(d.isbn);
    if (!isbn) return patch(d.key, { looked: 'notFound' });
    setLooking(d.key);
    try {
      const c = await lookupIsbn(isbn);
      if (!c) patch(d.key, { isbn, looked: 'notFound', bookId: null });
      else patch(d.key, { isbn, bookId: c.existingBookId ?? null, title: c.title, author: c.authors.join(', '), looked: c.existingBookId ? 'catalogue' : 'new' });
    } catch {
      patch(d.key, { isbn, looked: 'notFound', bookId: null });
    } finally {
      setLooking(null);
    }
  };

  const parsed = lines.map((d) => {
    const quantity = wholeQty(d.quantity);
    // Optional (D110): left empty, the price comes on the vendor's bill and the line counts nothing until then.
    const price = d.price.trim() ? paiseOrZero(d.price) : 0;
    const disc = discountBp(d.discount);
    const isbn = d.kind === 'BOOK' ? normalizeIsbn(d.isbn) : null;
    const problems = {
      quantity: quantity === null ? pu.quantityError : undefined,
      price: price === null ? pu.priceError : undefined,
      discount: disc === null ? pu.discountError : undefined,
      title: d.title.trim() ? undefined : pu.titleError,
      isbn: d.kind === 'BOOK' && !d.bookId && !isbn ? pu.isbnError : undefined,
      // Receive books finds what came by its ISBN: a catalogue title without one could never be received on the order.
      bookId: d.kind === 'BOOK' && d.bookId && !d.isbn ? pu.noIsbnInCatalogue : undefined,
    };
    const figures = quantity !== null && price !== null && disc !== null ? lineFigures({ unitPriceMinor: price, discountBp: disc, gstBp: d.gstBp }, quantity) : null;
    return { d, quantity, price, disc, isbn, problems, figures };
  });
  const totals = totalsOf(parsed.flatMap((p) => (p.figures ? [p.figures] : [])));
  const vendors = form.data?.vendors ?? [];
  const chosen = vendorId || '';
  const formProblems = { vendor: chosen ? undefined : pu.needVendor, lines: lines.length ? undefined : pu.needLine };
  const anyProblem = !!formProblems.vendor || !!formProblems.lines || parsed.some((p) => Object.values(p.problems).some(Boolean));
  const level = form.data
    ? levelFor(
        totals.totalMinor,
        form.data.settings,
        parsed.some((p) => p.price === 0),
      )
    : null;

  const { busy, error, issues, submit } = useSubmit(async () => {
    const submitNow = sendRef.current;
    setTouched(true);
    if (anyProblem) return;
    const r = await saveOrder(
      orgId,
      branchId,
      existing?.orderId ?? null,
      {
        vendorId: chosen,
        orderDate,
        expectedOn: expectedOn || null,
        notes: notes.trim(),
        lines: parsed.map((p) => ({
          kind: p.d.kind,
          bookId: p.d.kind === 'BOOK' ? p.d.bookId : null,
          isbn: p.d.kind === 'BOOK' && !p.d.bookId ? p.isbn : null,
          title: p.d.title.trim(),
          author: p.d.author.trim(),
          quantity: p.quantity!,
          unitPriceMinor: p.price!,
          discountBp: p.disc!,
          gstBp: p.d.gstBp,
        })),
      },
      submitNow,
    );
    onSaved(r);
    onClose();
  });
  const show = (msg: string | undefined) => (touched ? msg : undefined);

  return (
    <Dialog title={existing ? pu.editTitle(existing.number) : pu.newTitle} onClose={onClose} busy={busy} wide>
      {form.loading && !form.data ? (
        <SkeletonRows rows={3} />
      ) : form.error && !form.data ? (
        <ErrorState message={form.error} onRetry={form.reload} />
      ) : !vendors.length ? (
        <p className="muted">{pu.noActiveVendors}</p>
      ) : (
        <Form onSubmit={submit} issues={issues} className="form-grid">
          <SelectField
            name="vendorId"
            label={pu.vendor}
            value={chosen}
            onChange={setVendorId}
            error={show(formProblems.vendor)}
            options={[{ value: '', label: pu.chooseVendor }, ...vendors.map((v) => ({ value: v.vendorId, label: v.name }))]}
          />
          <TextField name="orderDate" label={pu.orderDate} type="date" value={orderDate} onChange={setOrderDate} />
          <TextField name="expectedOn" label={pu.expectedOn} type="date" value={expectedOn} onChange={setExpectedOn} />
          <div className="span-2">
            <TextArea name="notes" label={pu.orderNotes} value={notes} onChange={setNotes} rows={2} />
          </div>

          <fieldset className="span-2 choices">
            <legend>{pu.linesLegend}</legend>
            <BookPicker
              label={pu.findTitle}
              onPick={(b) => setLines((ls) => [...ls, { ...blank('BOOK', gstRates), bookId: b.id, isbn: b.isbn ?? '', title: b.title, author: b.authorNames.join(', '), looked: 'catalogue' }])}
            />
            {parsed.map((p, i) => (
              <div key={p.d.key} className="order-line" role="group" aria-label={pu.lineLabel(i + 1)}>
                <div className="form-grid">
                  {p.d.kind === 'BOOK' && !p.d.bookId && (
                    <div className="row">
                      <TextField
                        name={`lines.${i}.isbn`}
                        label={pu.isbnLabel}
                        hint={pu.isbnHint}
                        value={p.d.isbn}
                        onChange={(v) => patch(p.d.key, { isbn: v, looked: null })}
                        error={show(p.problems.isbn)}
                      />
                      <button type="button" className="btn btn-outlined" disabled={looking === p.d.key} onClick={() => void lookUp(p.d)}>
                        {looking === p.d.key ? pu.lookingUp : pu.lookUp}
                      </button>
                    </div>
                  )}
                  {p.d.looked && <p className="small muted">{p.d.looked === 'catalogue' ? pu.inCatalogue : p.d.looked === 'new' ? pu.newTitle_ : pu.notFoundIsbn}</p>}
                  {p.d.kind === 'BOOK' && p.d.bookId ? (
                    <div className="span-2">
                      <p>
                        <strong>{p.d.title}</strong>
                        {p.d.author && <span className="muted"> · {p.d.author}</span>}
                      </p>
                      <IssueAt name={`lines.${i}.bookId`} value={p.d.bookId} error={show(p.problems.bookId)} />
                    </div>
                  ) : (
                    <>
                      <TextField
                        name={`lines.${i}.title`}
                        label={p.d.kind === 'BOOK' ? pu.titleLabel : pu.itemLabel}
                        value={p.d.title}
                        onChange={(v) => patch(p.d.key, { title: v })}
                        error={show(p.problems.title)}
                      />
                      {p.d.kind === 'BOOK' && <TextField name={`lines.${i}.author`} label={pu.authorLabel} value={p.d.author} onChange={(v) => patch(p.d.key, { author: v })} />}
                    </>
                  )}
                  <TextField name={`lines.${i}.quantity`} label={pu.quantity} value={p.d.quantity} onChange={(v) => patch(p.d.key, { quantity: v })} error={show(p.problems.quantity)} />
                  <TextField
                    name={`lines.${i}.unitPriceMinor`}
                    label={fi.priceOptional}
                    hint={i === 0 ? fi.priceOptionalHint : undefined}
                    value={p.d.price}
                    onChange={(v) => patch(p.d.key, { price: v })}
                    error={show(p.problems.price)}
                  />
                  <TextField name={`lines.${i}.discountBp`} label={pu.discount} value={p.d.discount} onChange={(v) => patch(p.d.key, { discount: v })} error={show(p.problems.discount)} />
                  <SelectField
                    name={`lines.${i}.gstBp`}
                    label={pu.gstRate}
                    value={String(p.d.gstBp)}
                    onChange={(v) => patch(p.d.key, { gstBp: Number(v) })}
                    options={ratesToOffer(gstRates, p.d.storedGstBp).map((r) => ({ value: String(r), label: pu.gstLabel(r) }))}
                  />
                  <p className="small">
                    {pu.lineTotal}: <strong>{p.figures ? money(p.figures.totalMinor) : '—'}</strong>
                  </p>
                  <button type="button" className="btn btn-text" onClick={() => setLines((ls) => ls.filter((l) => l.key !== p.d.key))}>
                    <Icon name="close" /> {pu.removeLine(i + 1)}
                  </button>
                </div>
              </div>
            ))}
            {show(formProblems.lines) && <p className="field-error">{formProblems.lines}</p>}
            <div className="row">
              <button type="button" className="btn btn-outlined" onClick={() => setLines((ls) => [...ls, blank('BOOK', gstRates)])}>
                <Icon name="plus" /> {pu.addBook}
              </button>
              <button type="button" className="btn btn-outlined" onClick={() => setLines((ls) => [...ls, blank('OTHER', gstRates)])}>
                <Icon name="plus" /> {pu.addOther}
              </button>
            </div>
          </fieldset>

          <dl className="span-2 facts" aria-label={pu.totalsLegend}>
            <dt>{pu.beforeDiscount}</dt>
            <dd>{money(totals.grossMinor)}</dd>
            {totals.discountMinor > 0 && (
              <>
                <dt>{pu.discountTotal}</dt>
                <dd>− {money(totals.discountMinor)}</dd>
              </>
            )}
            <dt>{pu.gstTotal}</dt>
            <dd>{money(totals.gstMinor)}</dd>
            <dt>{pu.grandTotal}</dt>
            <dd>
              <strong>{money(totals.totalMinor)}</strong>
            </dd>
          </dl>
          {level && (
            <p className="span-2 muted small" role="note">
              {pu.approvalNote(pu.level[level])}
              {parsed.some((p) => p.price === 0) && ` ${pu.unpricedNote}`}
            </p>
          )}
          <div className="span-2">
            <FormError error={error} />
            <div className="dialog-actions">
              <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
                {t.cancel}
              </button>
              <button type="submit" className="btn btn-outlined" disabled={busy} onClick={() => (sendRef.current = false)}>
                {pu.saveDraft}
              </button>
              <button type="submit" className="btn btn-filled" disabled={busy} onClick={() => (sendRef.current = true)}>
                {pu.saveSubmit}
              </button>
            </div>
          </div>
        </Form>
      )}
    </Dialog>
  );
}
