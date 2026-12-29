// "Add from an invoice or Excel" on Receive books: the button, the files being read (with a way to stop), and the list to
// check. The files never leave the device (readFiles.ts); nothing is on the page's list until the person adds it.
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react';

import { reportError } from '../../../shared/reportError';
import { loadOptional } from '../../../shared/staleChunks';
import { Icon } from '../../../shared/ui';
import { iv } from '../../../strings/invoice';
import { FormError } from '../../components/Dialog';
import type { ListItem } from '../bulkRows';
import { InvoiceReview } from './InvoiceReview';
import type { KnownFiles } from './knownFiles';
import { FileProblem, LIMITS } from './problems';
import type { FileReading, Progress } from './readFiles';
import { linesOf, type OnPage, type ReviewLine } from './review';

const ACCEPT = '.xlsx,.csv,.txt,.pdf,.jpg,.jpeg,.png,.webp,application/pdf,text/csv,image/jpeg,image/png,image/webp,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const progressText = (p: Progress) =>
  p.stage === 'starting' ? iv.starting : p.stage === 'picture' ? iv.picture(p.name, p.page, p.pages) : p.pages > 1 ? iv.openingPage(p.name, p.page, p.pages) : iv.opening(p.name);

export function InvoiceImport({
  disabled,
  receiving,
  onPage,
  known,
  onAdd,
  focus = false,
  buttonRef,
}: {
  disabled: boolean;
  receiving: boolean;
  /** What is on the page's list already, by ISBN. */
  onPage: () => Map<string, OnPage>;
  known: KnownFiles;
  onAdd: (items: ListItem[], leftOut: number) => void;
  /** The page was opened for this: focus starts on the button. */
  focus?: boolean;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const ownButton = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? ownButton;
  const hint = useId();
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [read, setRead] = useState<{ files: FileReading[]; lines: ReviewLine[] } | null>(null);
  const [checking, setChecking] = useState(false);
  const running = useRef<AbortController | null>(null);
  // Leaving the page stops the reading.
  useEffect(() => () => running.current?.abort(), []);
  // What the page is doing when a reading ends, not when it began.
  const held = useRef(disabled);
  useEffect(() => {
    held.current = disabled;
  }, [disabled]);
  // "Stop reading" and "Forget them" go away when pressed: the keyboard's place is the button they lead back to, once it
  // can be pressed again and if nothing else has been chosen meanwhile.
  const back = useRef(false);
  useEffect(() => {
    if (!back.current || !button.current || button.current.disabled) return;
    back.current = false;
    if (document.activeElement === document.body) button.current.focus();
  });

  const start = async (files: File[]) => {
    setError(null);
    setStopped(false);
    if (files.length > LIMITS.files) return setError(iv.tooManyFiles(files.length));
    const run = new AbortController();
    running.current = run;
    setProgress({ name: files[0].name, file: 1, files: files.length, stage: 'opening', page: 1, pages: 1, done: 0 });
    try {
      const { readFiles } = await loadOptional(() => import('./readFiles')).catch(() => {
        throw new FileProblem('readerMissing');
      });
      const result = await readFiles(files, { signal: run.signal, onProgress: setProgress });
      if (run.signal.aborted) return;
      setRead({ files: result, lines: linesOf(result) });
      // The page stays usable meanwhile: a window doesn't open over someone typing or scanning, nor while a delivery is
      // being saved.
      const at = document.activeElement;
      setChecking(!held.current && (!(at instanceof HTMLInputElement || at instanceof HTMLSelectElement || at instanceof HTMLTextAreaElement) || at === input.current));
    } catch (e) {
      if (run.signal.aborted) return;
      if (e instanceof FileProblem) return setError(iv.problem[e.kind]);
      reportError(e, 'action');
      setError(iv.failed);
    } finally {
      if (running.current === run) {
        running.current = null;
        setProgress(null);
      }
    }
  };
  const stop = () => {
    running.current?.abort();
    running.current = null;
    setProgress(null);
    setStopped(true);
    back.current = true;
  };
  const setLines = useCallback((next: (lines: ReviewLine[]) => ReviewLine[]) => setRead((r) => r && { ...r, lines: next(r.lines) }), []);
  const forget = () => {
    setChecking(false);
    setRead(null);
  };

  return (
    <div className="invoice-import">
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={ACCEPT}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) void start(files);
        }}
      />
      <button
        ref={button}
        type="button"
        className="btn btn-outlined"
        disabled={disabled || !!progress || !!read}
        aria-describedby={hint}
        data-autofocus={focus || undefined}
        onClick={() => input.current?.click()}
      >
        <Icon name="upload" /> {iv.add}
      </button>
      <p id={hint} className="muted small">
        {iv.addHint}
      </p>
      {progress && (
        <div className="invoice-progress">
          <progress max={100} value={Math.round(progress.done * 100)} aria-label={iv.progress} />
          <span className="small" role="status">
            {progressText(progress)}
          </span>
          <button type="button" className="btn btn-text" onClick={stop}>
            {iv.stop}
          </button>
        </div>
      )}
      {stopped && (
        <p className="muted small" role="status">
          {iv.stopped}
        </p>
      )}
      {error && <FormError error={error} />}
      {read && !checking && (
        <div className="row">
          <span className="small" role="status">
            {iv.waiting(read.lines.length)}
          </span>
          <button type="button" className="btn btn-filled" disabled={disabled} onClick={() => setChecking(true)}>
            {iv.review}
          </button>
          <button
            type="button"
            className="btn btn-text"
            onClick={() => {
              forget();
              back.current = true;
            }}
          >
            {iv.forget}
          </button>
        </div>
      )}
      {read && checking && (
        <InvoiceReview
          files={read.files}
          lines={read.lines}
          setLines={setLines}
          receiving={receiving}
          onPage={onPage()}
          known={known}
          held={disabled}
          // Nothing to add: closing forgets it. Otherwise what was read, and corrected, waits on the page.
          onClose={() => (read.lines.length ? setChecking(false) : forget())}
          onAdd={(items, leftOut) => {
            if (disabled) return;
            known.added(read.files.flatMap((f) => (f.reading?.books.length ? f.prints : [])));
            forget();
            onAdd(items, leftOut);
          }}
        />
      )}
    </div>
  );
}
