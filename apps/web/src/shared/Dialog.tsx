import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';

import { ApiError, errorText, type FieldIssue } from '../data/api';
import { t } from '../strings';
import { issuesOf, useFormMessage } from './formIssues';
import { reportError } from './reportError';
import { Icon } from './ui';

// Dialogs and the hooks behind their buttons, shared by the staff console and the member app.

/**
 * The dialogs open now, the newest last. Only the newest one answers Escape and keeps Tab inside it: a question
 * asked over a dialog (shared/Ask.tsx) must not also close, or ask again from, the dialog underneath.
 */
const openDialogs: object[] = [];
const isNewest = (dialog: object) => openDialogs[openDialogs.length - 1] === dialog;

/**
 * Accessible modal (laid out as LITMUS's): a header with the title (and an optional `subtitle`) and a round close
 * button, a body that scrolls, and the form's DialogActions held at the foot. Labelled, Escape closes, focus moves
 * in, stays in (Tab wraps) and returns on close.
 * Focus starts on the first control of the body, or on the one marked `data-autofocus` (a scan field, say).
 * With dialogs on top of one another, Escape and Tab belong to the newest.
 * Forms get room for two columns; `narrow` suits a short confirmation or a single field, `wide` a file or a picture.
 * While `busy` (a save under way) neither Escape, the close button nor a click outside closes it: what was sent
 * would carry on with nobody to see how it ended. Its own buttons are the caller's to hold back (DialogActions does).
 */
export function Dialog({
  title,
  subtitle,
  onClose,
  children,
  narrow,
  wide,
  busy,
}: {
  title: string;
  /** A line under the title. */
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  narrow?: boolean;
  wide?: boolean;
  busy?: boolean;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  // The latest onClose, so the effect below runs once: callers pass a new function on every render, and
  // re-running it would send focus back to the first control while someone is typing or scanning.
  const close = useRef(onClose);
  close.current = onClose;
  const saving = useRef(busy);
  saving.current = busy;
  // Read while rendering, before a field inside can focus itself: this is where focus returns on close.
  const [previous] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const box = ref.current;
    // One dialog taking over from another read a button of the first one above, and that button is gone. The
    // first dialog has just put focus back on what opened it (cleanups run before this): return there instead.
    const active = document.activeElement as HTMLElement | null;
    const usable = (el: HTMLElement | null) => !!el && el !== document.body && el.isConnected;
    const back = usable(previous) ? previous : usable(active) && !box?.contains(active) ? active : null;
    // The body's own controls first: the close button in the header is only where focus starts when there is nothing else.
    const body = box?.querySelector<HTMLElement>('.dialog-body');
    const first = (el: HTMLElement | null | undefined) =>
      el?.querySelector<HTMLElement>('[data-autofocus]:not(:disabled)') ?? el?.querySelector<HTMLElement>('input, select, textarea, button');
    (first(body) ?? first(box))?.focus();
    const self = {};
    openDialogs.push(self);
    const onKey = (e: KeyboardEvent) => {
      if (!isNewest(self)) return;
      if (e.key === 'Escape' && !saving.current) close.current();
      // Keep Tab inside the dialog while it is open.
      if (e.key !== 'Tab' || !ref.current) return;
      const items = [...ref.current.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(
        (el) =>
          !el.hasAttribute('disabled') && !el.closest('[hidden]') && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden',
      );
      if (!items.length) return;
      const [first, last] = [items[0], items[items.length - 1]];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      openDialogs.splice(openDialogs.indexOf(self), 1);
      back?.focus();
    };
  }, [previous]);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className={narrow ? 'dialog dialog-narrow' : wide ? 'dialog dialog-wide' : 'dialog'} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy || undefined} ref={ref}>
        <div className="dialog-head">
          <div className="dialog-titles">
            <h2 id={titleId}>{title}</h2>
            {subtitle && <p className="dialog-subtitle">{subtitle}</p>}
          </div>
          <button type="button" className="dialog-close" aria-label={t.closeDialog} title={t.closeDialog} onClick={onClose} disabled={busy}>
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
      </div>
    </div>
  );
}

/**
 * For a form that is a component of its own inside a Dialog: tells the dialog (`onBusyChange`) while the form is
 * saving, so that the dialog can hold Escape and a click outside (its `busy`).
 */
export function useBusyReport(busy: boolean, onBusyChange?: (busy: boolean) => void) {
  const report = useRef(onBusyChange);
  report.current = onBusyChange;
  useEffect(() => {
    report.current?.(busy);
  }, [busy]);
  useEffect(() => () => report.current?.(false), []);
}

/** A failure the user should see; anything that isn't the server's answer is also reported. */
function failureText(err: unknown): string {
  if (!(err instanceof ApiError)) reportError(err, 'action');
  return errorText(err);
}

const NO_ISSUES: readonly FieldIssue[] = [];

/**
 * Form wrapper for a server command: disables double submits, keeps input on
 * failure and shows the server's user-facing message. `issues` are the server's
 * problems with each field when it refused the input: give them to the <Form>
 * (shared/formIssues.tsx) so each shows at its field.
 */
export function useSubmit(action: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState(NO_ISSUES);
  // A ref, not state: two clicks in the same frame both see busy === false.
  const running = useRef(false);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    setIssues(NO_ISSUES);
    try {
      await action();
    } catch (err) {
      setError(failureText(err));
      setIssues(issuesOf(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, issues, submit };
}

/**
 * A button's server action (not a form): one at a time, so a double click
 * can't run it twice. `pending` is the key of the running action, for screens
 * with several buttons. `run` resolves to true when the action succeeded.
 */
export function useAction() {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const run = useCallback(async (fn: () => Promise<unknown>, key = 'run'): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setPending(key);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError(failureText(err));
      return false;
    } finally {
      running.current = false;
      setPending(null);
    }
  }, []);
  return { busy: pending !== null, pending, error, setError, run };
}

/**
 * The form's message. Inside a <Form> whose fields show the server's problems, it says so, and lists only the
 * problems no field on the screen shows (shared/formIssues.tsx).
 */
export function FormError({ error }: { error: string | null }) {
  const message = useFormMessage(error);
  return (
    <p className="form-error" role="alert">
      {message}
    </p>
  );
}

/** `disabled` holds back the submit button only (nothing to send yet); `busy` is for a save in progress. */
export function DialogActions({
  busy,
  submitLabel,
  onCancel,
  danger,
  disabled,
}: {
  busy: boolean;
  submitLabel: string;
  onCancel: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <div className="dialog-actions">
      <button type="button" className="btn btn-outlined btn-secondary" onClick={onCancel} disabled={busy}>
        {t.cancel}
      </button>
      <button type="submit" className={`btn ${danger ? 'btn-danger' : 'btn-filled'}`} disabled={busy || disabled}>
        {busy ? t.saving : submitLabel}
      </button>
    </div>
  );
}
