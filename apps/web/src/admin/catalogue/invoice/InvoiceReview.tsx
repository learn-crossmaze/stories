// What was read from an invoice or a sheet, to compare with the paper before it goes on the Receive books list.
import { type FormEvent, type KeyboardEvent, memo, useCallback, useState } from 'react';

import { day } from '../../../shared/format';
import { TableWrap } from '../../../shared/ui';
import { iv } from '../../../strings/invoice';
import { Dialog, DialogActions } from '../../components/Dialog';
import { Notice } from '../../components/kit';
import { type ListItem, ROW_COPIES } from '../bulkRows';
import type { KnownFiles } from './knownFiles';
import type { FileReading } from './readFiles';
import { besidesOf, type JudgedLine, judge, leftOutOf, type OnPage, type ReviewLine, toAdd, totalOf } from './review';

export function InvoiceReview({
  files,
  lines,
  setLines,
  receiving,
  onPage,
  known,
  held,
  onClose,
  onAdd,
}: {
  files: FileReading[];
  lines: ReviewLine[];
  setLines: (next: (lines: ReviewLine[]) => ReviewLine[]) => void;
  receiving: boolean;
  onPage: Map<string, OnPage>;
  known: KnownFiles;
  /** A delivery is being saved: its rows are held, so nothing is added to them. */
  held: boolean;
  onClose: () => void;
  onAdd: (items: ListItem[], leftOut: number) => void;
}) {
  const [onlyMarked, setOnlyMarked] = useState(false);
  const [again, setAgain] = useState<'count' | 'skip' | null>(null);
  const [sameFile, setSameFile] = useState(false);

  const judged = judge(lines, { receiving, most: ROW_COPIES, onPage });
  const ticked = judged.filter((j) => j.line.take);
  const repeats = ticked.filter((j) => j.onPage);
  // Titles alone are never added twice; copies are, when the person says so.
  const skip = !receiving || again === 'skip';
  const wrong = ticked.filter((j) => !j.ok && !(skip && j.onPage));
  const items = toAdd(judged, skip);
  const copies = items.reduce((n, i) => n + i.quantity, 0);
  const marked = judged.filter((j) => j.checks.length || !j.ok);
  const blanks = receiving ? ticked.filter((j) => !j.line.quantity.trim()) : [];
  const leftOut = leftOutOf(files);
  const total = totalOf(files);
  const besides = besidesOf(files);
  const read = files.filter((f) => f.reading?.books.length);
  const fromPicture = read.some((f) => f.fromPicture);

  // The same file once more: every copy would be counted twice.
  const before = receiving ? read.map((f) => ({ names: f.names, ...known.of(f.prints) })) : [];
  const onList = before.filter((f) => f.onList);
  const received = before.filter((f) => !f.onList && f.received);
  const asksFile = onList.length + received.length > 0;
  const asksTitles = receiving && repeats.length > 0;
  const undecided = (asksFile && !sameFile && again !== 'skip') || (asksTitles && !again);

  const change = useCallback((id: number, part: Partial<ReviewLine>) => setLines((all) => all.map((l) => (l.id === id ? { ...l, ...part } : l))), [setLines]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (held || !items.length || wrong.length || undecided) return;
    onAdd(items, leftOut.length + judged.length - items.length);
  };

  // A scanner ends each code with Enter, and scanning the book is how an ISBN is put right: only the button adds the list.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
  };

  return (
    <Dialog wide title={iv.checkTitle} subtitle={receiving ? iv.checkIntro : iv.checkIntroTitles} onClose={onClose}>
      <form onSubmit={submit} onKeyDown={onKeyDown}>
        {files.map((f) =>
          f.problem ? (
            <Notice key={f.names.join('/')} tone="error">
              {iv.problemWith(f.names, f.problem)}
            </Notice>
          ) : !f.reading!.books.length ? (
            <Notice key={f.names.join('/')} tone="warn">
              {iv.nothingIn(f.names)}
            </Notice>
          ) : (
            <p key={f.names.join('/')} className="invoice-file">
              {iv.fileRead(f.names, f.reading!.books.length, receiving ? f.reading!.books.reduce((n, b) => n + (b.quantity ?? 0), 0) : null)}
            </p>
          ),
        )}
        {files
          .flatMap((f) => (f.reading?.notes ?? []).filter((n) => receiving || n.kind === 'fromSheet' || n.kind === 'otherSheets').map((n) => ({ key: `${f.names[0]} ${n.kind}`, text: iv.note(n) })))
          .map((n) => (
            <Notice key={n.key} tone="warn">
              {n.text}
            </Notice>
          ))}
        {fromPicture && <Notice tone="warn">{iv.byPhoto}</Notice>}

        {judged.length > 0 && (
          <>
            <div className="row invoice-bar">
              <strong>{iv.toCheck(marked.length, fromPicture)}</strong>
              {marked.length > 0 && marked.length < judged.length && (
                <label className="check">
                  <input type="checkbox" checked={onlyMarked} onChange={(e) => setOnlyMarked(e.target.checked)} />
                  {iv.onlyToCheck}
                </label>
              )}
              {blanks.length > 0 && (
                <button type="button" className="btn btn-text" onClick={() => setLines((all) => all.map((l) => (l.take && !l.quantity.trim() ? { ...l, quantity: '1' } : l)))}>
                  {iv.setOnes(blanks.length)}
                </button>
              )}
            </div>
            <TableWrap label={iv.checkTitle}>
              <table className="table invoice-table">
                <thead>
                  <tr>
                    <th scope="col" className="num">
                      {iv.line}
                    </th>
                    <th scope="col">{iv.take}</th>
                    <th scope="col">ISBN</th>
                    <th scope="col">{iv.title}</th>
                    {receiving && <th scope="col">{iv.copies}</th>}
                    {receiving && <th scope="col">{iv.price}</th>}
                    <th scope="col">{iv.toLookAt}</th>
                  </tr>
                </thead>
                <tbody>
                  {(onlyMarked ? marked : judged).map((j) => (
                    <Line key={j.line.id} j={j} receiving={receiving} change={change} />
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </>
        )}

        {receiving && judged.length > 0 && (
          <p className={total !== null && total + besides !== copies ? 'warn-text' : undefined} role="status">
            {total === null ? iv.sum(copies) : total + besides === copies ? iv.sumMatches(copies, besides) : iv.sumDiffers(copies, total, besides)}
          </p>
        )}

        {leftOut.length > 0 && (
          <details className="numbering-help">
            <summary>{iv.leftOutTitle(leftOut.length)}</summary>
            <TableWrap label={iv.leftOutTitle(leftOut.length)}>
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{iv.printedAs}</th>
                    <th scope="col">{iv.why}</th>
                  </tr>
                </thead>
                <tbody>
                  {leftOut.map((l, i) => (
                    <tr key={i}>
                      <td>{l.text}</td>
                      <td>{iv.leftOut[l.reason]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </details>
        )}

        {(asksFile || asksTitles) && (
          <fieldset className="choices invoice-again">
            <legend>{iv.againTitle}</legend>
            {asksTitles && (
              <>
                <p>{iv.againOnList(repeats.length)}</p>
                <label className="check">
                  <input type="radio" name="again" checked={again === 'count'} onChange={() => setAgain('count')} />
                  {iv.againCount}
                </label>
                <label className="check">
                  <input type="radio" name="again" checked={again === 'skip'} onChange={() => setAgain('skip')} />
                  {iv.againSkip}
                </label>
              </>
            )}
            {onList.length > 0 && <p>{iv.sameFileOnList(onList.flatMap((f) => f.names))}</p>}
            {received.map((f) => (
              <p key={f.names[0]}>{iv.sameFileReceived(f.names, day(f.received))}</p>
            ))}
            {asksFile && again !== 'skip' && (
              <label className="check">
                <input type="checkbox" checked={sameFile} onChange={(e) => setSameFile(e.target.checked)} />
                {iv.sameFileYes}
              </label>
            )}
          </fieldset>
        )}

        {(wrong.length > 0 || undecided) && (
          <p className="warn-text" role="status">
            {wrong.length > 0 ? iv.fix(wrong.length) : iv.choose}
          </p>
        )}
        <DialogActions
          busy={false}
          disabled={held || !items.length || wrong.length > 0 || undecided}
          submitLabel={receiving ? iv.submit(items.length, copies) : iv.submitTitles(items.length)}
          onCancel={onClose}
        />
      </form>
    </Dialog>
  );
}

/** Drawn again only when something about the line changed: an invoice can have hundreds, and each letter typed draws the list. */
const Line = memo(
  function Line({ j, receiving, change }: { j: JudgedLine; receiving: boolean; change: (id: number, part: Partial<ReviewLine>) => void }) {
    const { line, n } = j;
    const notes = [
      ...j.checks.map((c) => (c === 'otherIsbn' && line.other ? iv.twoIsbns(line.other) : iv.check[c])),
      ...(!j.isbnOk && !j.checks.some((c) => c === 'isbnUnread' || c === 'isbnShortened') ? [iv.isbnWrong] : []),
      ...(!j.copiesOk && !j.checks.includes('qtyMissing') ? [iv.copiesWrong(ROW_COPIES)] : []),
      ...(j.priceOk ? [] : [iv.priceWrong]),
      ...(j.sameAs ? [iv.sameLine(j.sameAs)] : []),
      ...(j.onPage ? [!receiving ? iv.onListTitle : j.onPage.open ? iv.onList(j.onPage.open) : iv.received(j.onPage.received)] : []),
    ];
    const about = `invoice-line-${line.id}`;
    return (
      <tr className={line.take ? undefined : 'invoice-off'}>
        <td className="num muted">{n}</td>
        <td>
          <input type="checkbox" checked={line.take} aria-label={iv.takeLine(n)} onChange={(e) => change(line.id, { take: e.target.checked })} />
        </td>
        <td>
          <input
            className="bulk-isbn"
            inputMode="numeric"
            autoComplete="off"
            value={line.isbn}
            disabled={!line.take}
            aria-label={iv.isbnOf(n)}
            aria-invalid={line.take && !j.isbnOk}
            aria-describedby={about}
            onChange={(e) => change(line.id, { isbn: e.target.value })}
          />
        </td>
        <td>{line.title || <span className="muted">{iv.noTitle}</span>}</td>
        {receiving && (
          <td>
            <input
              className="receive-num"
              inputMode="numeric"
              value={line.quantity}
              disabled={!line.take}
              aria-label={iv.copiesOf(n)}
              aria-invalid={line.take && !j.copiesOk}
              aria-describedby={about}
              onChange={(e) => change(line.id, { quantity: e.target.value })}
            />
          </td>
        )}
        {receiving && (
          <td>
            <input
              className="receive-num"
              inputMode="decimal"
              value={line.price}
              disabled={!line.take}
              aria-label={iv.priceOf(n)}
              aria-invalid={line.take && !j.priceOk}
              aria-describedby={about}
              onChange={(e) => change(line.id, { price: e.target.value })}
            />
          </td>
        )}
        <td id={about} className="small">
          {line.take && notes.map((text) => <div key={text}>{text}</div>)}
        </td>
      </tr>
    );
  },
  (a, b) =>
    a.receiving === b.receiving &&
    a.change === b.change &&
    a.j.line === b.j.line &&
    a.j.sameAs === b.j.sameAs &&
    a.j.onPage?.open === b.j.onPage?.open &&
    a.j.onPage?.received === b.j.onPage?.received,
);
