import { createContext, type FormEvent, type ReactNode, type Ref, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { ApiError, type FieldIssue } from '../data/api';
import { t } from '../strings';

// Shows what the server said is wrong with a form, each problem next to its field (INVALID_INPUT `issues`, one per
// field, from functions/src/core/issues.ts). A form opts in with <Form issues={…}> (useSubmit gives the issues) and a
// `name` on each field: the input path the server reports, e.g. "fullName" or "address.postalCode". Then:
// - the shared fields (shared/fields.tsx) show the problem at their path under them, marked invalid, and the first one
//   gets the focus;
// - FormError says "Please correct the fields marked below." when every problem is at a field, and lists the ones
//   no field on the screen shows (with the server's name for them);
// - a problem goes away as soon as its field is changed, and so do the problems with the group the field is in
//   ("pt.slabs" when "pt.slabs.0.from" changes) and with its parts ("options.1.priceMinor" when "options" changes:
//   list positions may have moved).
// A custom field uses `useFieldIssue(name)` for the same. A control that is not a field (a list of choices, a picker,
// rows of inputs) shows its problem with <IssueAt name value>: the problem goes when `value` changes.

const NONE: readonly FieldIssue[] = [];

/** The field problems of a failure: what INVALID_INPUT carries, none for anything else. */
export const issuesOf = (e: unknown): readonly FieldIssue[] => (e instanceof ApiError && e.issues.length ? e.issues : NONE);

/** One form's fields on the screen (by path) and the problems the person has changed since; changes are announced to FormError. */
export class FormFields {
  private readonly names = new Map<string, number>();
  private readonly edited = new WeakSet<FieldIssue>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private edits = 0;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  /** Changes on any change (for FormError); `editsSnapshot` only when a problem was edited away (all a field shows). */
  readonly snapshot = () => this.version;
  readonly editsSnapshot = () => this.edits;

  private changed() {
    this.version++;
    this.listeners.forEach((l) => l());
  }

  /** A field with this path is on the screen until the returned function is called. */
  register(name: string): () => void {
    this.names.set(name, (this.names.get(name) ?? 0) + 1);
    this.changed();
    return () => {
      const n = (this.names.get(name) ?? 1) - 1;
      if (n) this.names.set(name, n);
      else this.names.delete(name);
      this.changed();
    };
  }

  /**
   * The field at this path was changed: its problem is no longer shown, nor those of the groups it is part of (a rule
   * about the whole list may hold now) or of its own parts (a list's items may have moved). A problem with the input
   * as a whole (path "") stays until the next try.
   */
  edit(issues: readonly FieldIssue[], name: string) {
    const related = (path: string) => path === name || (path !== '' && name.startsWith(`${path}.`)) || path.startsWith(`${name}.`);
    const gone = issues.filter((i) => !this.edited.has(i) && related(i.path));
    if (!gone.length) return;
    gone.forEach((i) => this.edited.add(i));
    this.edits++;
    this.changed();
  }

  /** The problem to show at the field with this path, if it has one the person has not changed since. */
  at(issues: readonly FieldIssue[], name: string): FieldIssue | undefined {
    const issue = issues.find((i) => i.path === name);
    return issue && !this.edited.has(issue) ? issue : undefined;
  }

  /** Problems still open: those at a field on the screen, and those no field shows. */
  open(issues: readonly FieldIssue[]) {
    const left = issues.filter((i) => !this.edited.has(i));
    return { atFields: left.filter((i) => this.names.has(i.path)), elsewhere: left.filter((i) => !this.names.has(i.path)) };
  }
}

const FormIssuesContext = createContext<{ fields: FormFields; issues: readonly FieldIssue[] } | null>(null);
const noSubscription = () => () => undefined;
const noVersion = () => 0;

/**
 * The problem the server found with the field at `name` (and `edit`, to call when it changes), inside a <Form>. A
 * field without a name, or outside a Form, has none. Shared fields use it; a custom field can too.
 */
export function useFieldIssue(name: string | undefined): { message: string | undefined; edit: () => void } {
  const form = useContext(FormIssuesContext);
  useSyncExternalStore(form && name ? form.fields.subscribe : noSubscription, form && name ? form.fields.editsSnapshot : noVersion);
  // A layout effect, so FormError knows which problems are at a field before the screen shows it.
  useLayoutEffect(() => (form && name ? form.fields.register(name) : undefined), [form, name]);
  const message = form && name ? form.fields.at(form.issues, name)?.message : undefined;
  const edit = useCallback(() => {
    if (form && name) form.fields.edit(form.issues, name);
  }, [form, name]);
  return { message, edit };
}

/** What the form's message should say: `error`, or with field problems, the ones no field shows. */
export function useFormMessage(error: string | null): string | null {
  const form = useContext(FormIssuesContext);
  useSyncExternalStore(form ? form.fields.subscribe : noSubscription, form ? form.fields.snapshot : noVersion);
  if (!error || !form?.issues.length) return error;
  const { atFields, elsewhere } = form.fields.open(form.issues);
  const say = (i: FieldIssue) => (i.label ? `${i.label}: ${i.message}` : i.message);
  if (elsewhere.length) return [atFields.length ? t.fixFieldsAndThese : '', ...elsewhere.map(say)].filter(Boolean).join(' ');
  // Every problem shown is at its field; once each was changed, nothing is left to say until the next try.
  return atFields.length ? t.fixMarkedFields : null;
}

/** The context for a form's fields, and the first field with a problem focused when problems arrive. */
function useIssueScope(issues: readonly FieldIssue[]) {
  const [fields] = useState(() => new FormFields());
  const value = useMemo(() => ({ fields, issues }), [fields, issues]);
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    // The first field with a problem, so the person lands where the fixing starts (and hears what is wrong with it).
    if (issues.length) ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [issues]);
  return { value, ref };
}

/**
 * A form whose fields show the server's problems with them (see the top of this file). Validation is the app's own
 * (`noValidate`): the browser's bubbles would say something else, in another style.
 */
export function Form({
  onSubmit,
  issues = NONE,
  className,
  ref,
  children,
}: {
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  issues?: readonly FieldIssue[];
  className?: string;
  ref?: Ref<HTMLFormElement>;
  children: ReactNode;
}) {
  const scope = useIssueScope(issues);
  const attach = (el: HTMLFormElement | null) => {
    scope.ref.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) ref.current = el;
  };
  return (
    <form ref={attach} onSubmit={onSubmit} noValidate className={className}>
      <FormIssuesContext.Provider value={scope.value}>{children}</FormIssuesContext.Provider>
    </form>
  );
}

/**
 * The same for an editor that is not one <form> (the website's pages, saved from their publish bar): it takes no room
 * of its own on the page (`display: contents`).
 */
export function IssuesScope({ issues = NONE, children }: { issues?: readonly FieldIssue[]; children: ReactNode }) {
  const scope = useIssueScope(issues);
  return (
    <div className="issues-scope" ref={(el) => void (scope.ref.current = el)}>
      <FormIssuesContext.Provider value={scope.value}>{children}</FormIssuesContext.Provider>
    </div>
  );
}

/**
 * The server's problem with a control that is not one of the shared fields (a list of choices, a picker, rows of
 * inputs), under it. `value` is what the control holds: when it changes, the problem goes (with those of the
 * control's parts, see FormFields.edit). `error`, the form's own check, comes first, as on the shared fields.
 */
export function IssueAt({ name, id, value, error }: { name: string; id?: string; value?: unknown; error?: string }) {
  const issue = useFieldIssue(name);
  useEditWhenChanged(value, issue.edit);
  const message = error ?? issue.message;
  return message ? (
    <span id={id} className="field-error">
      {message}
    </span>
  ) : null;
}

/**
 * Calls `edit` once `value` differs from what it was. Compared as JSON: a list or an object is built anew on each
 * render, and only what it holds counts. A layout effect, so the old problem is gone before the screen shows the
 * change (a list's problems must not show, even for a frame, under the item that moved into their place).
 */
function useEditWhenChanged(value: unknown, edit: () => void) {
  const key = JSON.stringify(value ?? null);
  const last = useRef(key);
  useLayoutEffect(() => {
    if (last.current === key) return;
    last.current = key;
    edit();
  }, [key, edit]);
}
