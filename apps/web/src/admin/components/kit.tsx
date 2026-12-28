import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';

import { ApiError, errorText } from '../../data/api';
import { reportError } from '../../shared/reportError';
import { t } from '../../strings';
import { EmptyState, Icon } from '../../shared/ui';
import { CameraScanner } from './CameraScanner';
import { lt } from '../../strings/library';
import { useWorkspace } from '../Workspace';

/** Placeholder cover generated from the title (no copyrighted artwork). */
export { BookCover } from '../../shared/BookCover';

/** How long the field must have been sitting ready before an empty Enter counts as a person's. */
const ENTER_GAP_MS = 300;

/**
 * Input for barcode scanners (they type the code and press Enter), manual
 * entry, or the device camera (laptop webcam / phone). Keeps focus after each
 * scan so staff can scan continuously.
 *
 * Not a <form>: it sits inside dialog forms, and a scanner's Enter must never
 * submit them. While a scan is looked up the field is read-only; a failed
 * lookup puts the code back and says what went wrong.
 *
 * Opt-in, all off by default:
 * - `autoFocus`: the field takes focus when it appears, and is the first focus of its page (useRouteFocus) or
 *   dialog (Dialog) through `data-autofocus`.
 * - `focusSignal`: change the number to send focus back to the field (after a save, say). Asked while `busy`,
 *   it happens when `busy` ends, unless the person has moved to another control meanwhile.
 * - `queue`: for scanning a stack. The field stays open during a lookup; codes entered meanwhile wait their turn
 *   and are handed to the latest `onScan`, one at a time, in order, with a "Looking up N" line while they do. A
 *   failed code is listed as "CODE: message" and never put back, so the next scan can't run into it.
 * - `onPendingChange`: told how many scans are not settled yet (looked up or waiting), 0 when all are. A page
 *   must hold its confirm button, and keep the field on screen, while that is above 0: codes still waiting when
 *   the field goes away are dropped.
 * - `onEmptyEnter`: Enter in the empty, idle field (to confirm what was scanned). A scanner can't trigger it:
 *   not while a scan is looked up or waiting, not on a held key, not right after a scan or after focus arrives.
 *   Keys lost to the read-only field are reported as soon as that lookup ends ("scan it again"); while the
 *   message shows, the first Enter only takes note of it and the next one confirms.
 *
 * The field never takes focus from a dialog that has opened over it.
 */
export function ScanInput({
  label,
  onScan,
  busy,
  placeholder,
  autoFocus,
  focusSignal,
  queue,
  onPendingChange,
  onEmptyEnter,
}: {
  label: string;
  onScan: (value: string) => void | Promise<void>;
  busy?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  focusSignal?: number;
  queue?: boolean;
  onPendingChange?: (count: number) => void;
  onEmptyEnter?: () => void;
}) {
  const [value, setValue] = useState('');
  const [camera, setCamera] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ code: string; text: string }[]>([]);
  const [pending, setPending] = useState(0);
  // Keys were lost to the read-only field: 'new' until an Enter has taken note of the message, then 'seen'.
  const [lost, setLost] = useState<false | 'new' | 'seen'>(false);
  const ref = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const waiting = useRef<string[]>([]);
  // The queue outlives the render that started it: always call the handler of the latest render.
  const latest = useRef(onScan);
  latest.current = onScan;
  const pendingChanged = useRef(onPendingChange);
  pendingChanged.current = onPendingChange;
  const mounted = useRef(true);
  const missed = useRef(false);
  const quietUntil = useRef(0);
  const id = useId();
  const errorId = `${id}-error`;
  const lostId = `${id}-lost`;

  const report = (count: number) => {
    setPending(count);
    pendingChanged.current?.(count);
  };

  // Focus taken from an open dialog would leave the keyboard on the page behind it.
  // Nor to a field in a part of the page that is hidden now (a desk tab not showing, its scans kept).
  const focusField = () => {
    const field = ref.current;
    const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
    if (field && !field.closest('[hidden]') && (!dialogs.length || dialogs[dialogs.length - 1].contains(field))) field.focus();
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A disabled field loses focus. Give it back when `busy` ends if it was here (or nowhere) when `busy` began,
  // or if `focusSignal` asked meanwhile. `from` is where focus was when it was asked: anywhere else by the time
  // `busy` ends means the person has moved on, and focus stays with them.
  const refocus = useRef<{ from: Element | null } | null>(null);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (busy && !wasBusy.current) {
      const active = document.activeElement;
      if (!active || active === document.body || active === ref.current) refocus.current = { from: null };
    }
    wasBusy.current = !!busy;
    if (!busy && refocus.current) {
      const { from } = refocus.current;
      refocus.current = null;
      const active = document.activeElement;
      if (!active || active === document.body || active === ref.current || active === from) focusField();
    }
  }, [busy]);

  const signal = useRef(focusSignal);
  useEffect(() => {
    if (signal.current === focusSignal) return;
    signal.current = focusSignal;
    if (busy) refocus.current = { from: document.activeElement };
    else focusField();
  }, [focusSignal, busy]);

  const scan = async (raw: string, fromCamera = false) => {
    const v = raw.trim();
    if (!v || busy) return;
    if (inFlight.current) {
      // The camera keeps re-reading the code in view, so it never queues.
      if (!queue || fromCamera) return;
      waiting.current.push(v);
      report(1 + waiting.current.length);
      setValue('');
      quietUntil.current = Date.now() + ENTER_GAP_MS;
      focusField();
      return;
    }
    inFlight.current = true;
    setRunning(true);
    report(1);
    setError(null);
    setLost(false);
    setValue('');
    quietUntil.current = Date.now() + ENTER_GAP_MS;
    if (queue) focusField();
    let next: string | undefined = v;
    while (next !== undefined && mounted.current) {
      const code = next;
      try {
        await latest.current(code);
        if (queue) setFailed((list) => (list.some((f) => f.code === code) ? list.filter((f) => f.code !== code) : list));
      } catch (e) {
        if (!(e instanceof ApiError)) reportError(e, 'scan');
        const text = errorText(e, t.errorLoad);
        if (queue) setFailed((list) => [...list.filter((f) => f.code !== code), { code, text }]);
        else {
          setError(text);
          setValue(code);
        }
      }
      next = waiting.current.shift();
      if (next !== undefined && mounted.current) report(1 + waiting.current.length);
    }
    waiting.current = [];
    inFlight.current = false;
    setRunning(false);
    report(0);
    if (missed.current) {
      // Said now, while it is plain which book it was, and not at the next Enter, when it may be long rescanned.
      missed.current = false;
      setLost('new');
      // The lost scan's own Enter may still be on its way.
      quietUntil.current = Date.now() + ENTER_GAP_MS;
    }
    if (!queue) focusField();
  };
  const locked = running && !queue;
  return (
    <div className="scan" aria-busy={running || undefined}>
      <label htmlFor={id}>{label}</label>
      <div className="scan-row">
        <Icon name="scan" />
        <input
          id={id}
          ref={ref}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onFocus={() => (quietUntil.current = Date.now() + ENTER_GAP_MS)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') {
              // Typed while the field is held for a lookup: that scan is lost. Only pages that confirm with Enter
              // are told, as only there can the loss go unseen into a confirmed list.
              if (inFlight.current && !queue && onEmptyEnter && e.key.length === 1) missed.current = true;
              return;
            }
            // Stops the browser submitting a surrounding form ("implicit submission").
            e.preventDefault();
            e.stopPropagation();
            if (value.trim()) return void scan(value);
            if (!onEmptyEnter || e.repeat || busy || inFlight.current || Date.now() < quietUntil.current) return;
            // "Scan it again" is showing: this Enter only takes note of it.
            if (lost === 'new') return setLost('seen');
            setLost(false);
            onEmptyEnter();
          }}
          placeholder={placeholder ?? t.scanPlaceholder}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          readOnly={locked}
          autoFocus={autoFocus}
          data-autofocus={autoFocus || undefined}
          aria-invalid={!!error || !!lost}
          aria-describedby={[error && errorId, lost && lostId].filter(Boolean).join(' ') || undefined}
        />
        <button type="button" className="btn btn-outlined" disabled={busy || locked || !value.trim()} onClick={() => void scan(value)}>
          {locked ? t.loading : t.scanAdd}
        </button>
        <button
          type="button"
          className={`btn ${camera ? 'btn-filled' : 'btn-outlined'} btn-icon`}
          onClick={() => setCamera((c) => !c)}
          aria-pressed={camera}
          aria-label={camera ? lt.camStop : lt.camUse}
          title={camera ? lt.camStop : lt.camUse}
        >
          <Icon name="camera" />
        </button>
      </div>
      {error && (
        <p id={errorId} className="field-error" role="alert">
          {error}
        </p>
      )}
      {lost && (
        <p id={lostId} className="field-error" role="alert">
          {t.scanMissed}
        </p>
      )}
      {queue && pending > 0 && (
        <span className="field-hint" role="status">
          {t.scanLookingUp(pending)}
        </span>
      )}
      {failed.length > 0 && (
        <div>
          {failed.map((f) => (
            <p key={f.code} className="field-error" role="alert">
              {f.code}: {f.text}
            </p>
          ))}
          <button
            type="button"
            className="btn btn-text"
            onClick={() => {
              setFailed([]);
              focusField();
            }}
          >
            {t.scanClearFailed}
          </button>
        </div>
      )}
      {camera && <CameraScanner onDetect={(text) => void scan(text, true)} onClose={() => setCamera(false)} />}
    </div>
  );
}

/**
 * Tabs (the WAI-ARIA tabs pattern): the tab shown is the one tab stop; Left and Right (Home, End) move to another
 * tab and show it. `onChange` is told when that was by an arrow key: focus is then on the tabs and should stay
 * there, while a click (or Enter) may send it on into what the tab shows.
 *
 * Give `idBase` (a `useId()`) and wrap what the selected tab shows in `<TabPanel idBase={…} value={…}>`, so the
 * tab and its panel name each other.
 */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  idBase,
  label,
}: {
  tabs: { value: T; label: string; count?: number }[];
  value: T;
  onChange: (v: T, how: { byArrow: boolean }) => void;
  idBase?: string;
  /** What the tabs choose between, for screen readers (the heading above usually says it). */
  label?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const at = tabs.findIndex((tab) => tab.value === value);
    const last = tabs.length - 1;
    const next = e.key === 'ArrowRight' ? (at >= last ? 0 : at + 1) : e.key === 'ArrowLeft' ? (at <= 0 ? last : at - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1;
    if (next < 0 || !tabs[next]) return;
    e.preventDefault();
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
    if (next !== at) onChange(tabs[next].value, { byArrow: true });
  };
  return (
    <div className="tabs" role="tablist" aria-label={label} ref={list} onKeyDown={onKeyDown}>
      {tabs.map((tab) => {
        const selected = value === tab.value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            id={idBase ? tabId(idBase, tab.value) : undefined}
            aria-selected={selected}
            aria-controls={idBase && selected ? panelId(idBase, tab.value) : undefined}
            tabIndex={selected ? 0 : -1}
            className={`tab ${selected ? 'tab-active' : ''}`}
            onClick={() => onChange(tab.value, { byArrow: false })}
          >
            {tab.label}
            {tab.count !== undefined && <span className="tab-count">{tab.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

const tabId = (base: string, value: string) => `${base}-tab-${value}`;
const panelId = (base: string, value: string) => `${base}-panel-${value}`;

/** What the selected tab of `<Tabs idBase={…}>` shows. `hidden` keeps a panel that is not showing in the page (its state kept). */
export function TabPanel({ idBase, value, hidden, children }: { idBase: string; value: string; hidden?: boolean; children: ReactNode }) {
  return (
    <div role="tabpanel" id={panelId(idBase, value)} aria-labelledby={tabId(idBase, value)} hidden={hidden}>
      {children}
    </div>
  );
}

/**
 * QR code for the same value: laptop webcams and phones read it reliably even
 * when slightly out of focus or at an angle, unlike the thin bars of Code 128.
 */
export { QrCode, QrTag } from '../../shared/QrCode';

/**
 * Wraps branch-level pages: requires a branch the user works at. While "All branches" is picked in the top bar
 * (D181), asks which branch to work at rather than quietly using one.
 */
export function NeedBranch({ children }: { children: (branchId: string) => ReactNode }) {
  const { branch, branchesLoading, allBranches } = useWorkspace();
  if (branchesLoading) return null;
  if (allBranches) return <PickBranch />;
  if (!branch) return <EmptyState icon="store" title={t.noBranchTitle} message={t.noBranchMessage} />;
  return <>{children(branch.id)}</>;
}

/**
 * Wraps a list that can show every branch (D181): its branch, or null while "All branches" is picked in the top bar
 * (the list then shows each row's branch and reads only what the person's access covers).
 */
export function BranchOrAll({ children }: { children: (branchId: string | null) => ReactNode }) {
  const { branch, branchesLoading, allBranches } = useWorkspace();
  if (branchesLoading) return null;
  if (allBranches) return <>{children(null)}</>;
  if (!branch) return <EmptyState icon="store" title={t.noBranchTitle} message={t.noBranchMessage} />;
  return <>{children(branch.id)}</>;
}

/**
 * While "All branches" is picked (D181): an action done at one branch (record, add, issue), greyed out with the
 * plain hint read out with it. `className` is the button's look where it is live.
 */
export function OneBranchOnly({ children, className = 'btn btn-filled' }: { children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <>
      <span id={id} className="muted small">
        {t.oneBranchHint}
      </span>
      <button type="button" className={className} disabled aria-describedby={id}>
        {children}
      </button>
    </>
  );
}

/** While "All branches" is picked: in place of a part of a page that shows one branch's records. */
export function OneBranchPart({ what }: { what: string }) {
  return <p className="muted">{t.pickBranchFor(what)}</p>;
}

/** A page that works at one branch, opened while "All branches" is picked: choose the branch here or in the top bar. */
export function PickBranch() {
  const { myBranches, setBranchId } = useWorkspace();
  const [picked, setPicked] = useState(myBranches[0]?.id ?? '');
  const id = useId();
  return (
    <div className="empty-state pick-branch">
      <span className="empty-icon">
        <Icon name="store" />
      </span>
      <h2>{t.pickBranchTitle}</h2>
      <p>{t.pickBranchMessage}</p>
      <form
        className="pick-branch-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (picked) setBranchId(picked);
        }}
      >
        <label htmlFor={id}>{t.pickBranchLabel}</label>
        <select id={id} value={picked} onChange={(e) => setPicked(e.target.value)}>
          {myBranches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <button type="submit" className="btn btn-filled">
          {t.pickBranchGo}
        </button>
      </form>
    </div>
  );
}

/** A figure as LITMUS's tiles: what it counts on top, the number, and an optional note under it. */
export function Stat({ value, label, to, note, tone }: { value: number | string; label: string; to?: string; note?: ReactNode; tone?: 'good' | 'warn' | 'bad' | 'muted' }) {
  const body = (
    <>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {note && <span className={`stat-note${tone ? ` stat-note-${tone}` : ''}`}>{note}</span>}
    </>
  );
  return to ? (
    <Link className="stat stat-link" to={to}>
      {body}
    </Link>
  ) : (
    <div className="stat">{body}</div>
  );
}

/**
 * A titled part of a long form (as LITMUS's): a heading in the accent colour, an optional line under it, then the
 * fields. One per subject ("About", "Contact", "Plan") so a long dialog reads in steps (D94).
 */
export function FormSection({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="form-part" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {hint && <p className="form-part-hint">{hint}</p>}
      {children}
    </section>
  );
}

/**
 * The line under a list's filters that says what is shown ("Showing 24 members at Koramangala"), as LITMUS's: one
 * glance tells whether a filter or the branch is why something is missing (D94). A list read in pages says while
 * more are left to load (`more`: "Showing the first 50 members at Koramangala"), so the number is never taken for the
 * size of the whole list.
 */
export function ListScope({ count, what, where, more = false }: { count: number | null; what: (n: number) => string; where: string; more?: boolean }) {
  if (count === null) return null;
  return <p className="list-scope">{more ? t.showingFirstAt(count, what(count), where) : t.showingAt(count, what(count), where)}</p>;
}

export function Notice({ tone, children }: { tone: 'ok' | 'warn' | 'error'; children: ReactNode }) {
  return (
    <p className={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </p>
  );
}
