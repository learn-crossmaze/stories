import { useId, useState } from 'react';

import { Dialog, DialogActions, FormError, useAction, useSubmit } from '../../shared/Dialog';
import { TextField } from '../../shared/fields';
import { useFieldIssue } from '../../shared/formIssues';
import { t } from '../../strings';

// The dialog and form pieces live in src/shared (the member app uses them too); re-exported for the console.
export { Dialog, DialogActions, FormError, useAction, useBusyReport, useSubmit } from '../../shared/Dialog';
export { SelectField, TextArea, TextField } from '../../shared/fields';
export { Form, IssueAt, IssuesScope, useFieldIssue } from '../../shared/formIssues';

/** Confirmation for destructive actions; the reason goes into the audit log. */
export function ConfirmWithReason({
  title,
  body,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: (reason: string) => Promise<void>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const invalid = reason.trim().length < 3;
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (invalid) return;
    await onConfirm(reason.trim());
  });
  return (
    <Dialog title={title} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <p className="muted">{body}</p>
        <TextField label={t.reasonLabel} hint={t.reasonHint} value={reason} onChange={setReason} error={touched && invalid ? t.required : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={confirmLabel} onCancel={onClose} danger />
      </form>
    </Dialog>
  );
}

/** The most choices MultiPick lists at once; the filter box narrows the rest. */
export const PICK_SHOWN = 60;

/** Checkbox list with a filter box, for picking several items from a long list (the first PICK_SHOWN that match, and says so). */
export function MultiPick({
  legend,
  options,
  value,
  onChange,
  max,
  error: ownError,
  name,
  onAdd,
}: {
  legend: string;
  options: { value: string; label: string }[];
  value: string[];
  onChange: (v: string[]) => void;
  max?: number;
  error?: string;
  /** The input path, to show the server's problem with the choice here (in a Form; see shared/formIssues.tsx). */
  name?: string;
  onAdd?: (name: string) => Promise<void>;
}) {
  const issue = useFieldIssue(name);
  const error = ownError ?? issue.message;
  const [filter, setFilter] = useState('');
  const add = useAction();
  const matching = options.filter((o) => value.includes(o.value) || o.label.toLowerCase().includes(filter.toLowerCase()));
  const shown = matching.slice(0, PICK_SHOWN);
  const hintId = useId();
  const toggle = (v: string) => {
    issue.edit();
    onChange(value.includes(v) ? value.filter((x) => x !== v) : max && value.length >= max ? value : [...value, v]);
  };
  return (
    <fieldset className="choices">
      <legend>{legend}</legend>
      <div className="pick-filter">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t.filterPlaceholder}
          aria-label={`${legend}: ${t.filterPlaceholder}`}
          aria-describedby={matching.length > shown.length ? hintId : undefined}
        />
        {onAdd && filter.trim().length >= 2 && !options.some((o) => o.label.toLowerCase() === filter.trim().toLowerCase()) && (
          <button
            type="button"
            className="btn btn-text"
            disabled={add.busy}
            onClick={() =>
              void add.run(async () => {
                await onAdd(filter.trim());
                setFilter('');
              })
            }
          >
            + {filter.trim()}
          </button>
        )}
      </div>
      <div className="pick-list">
        {shown.map((o) => (
          <label key={o.value} className="check">
            <input type="checkbox" checked={value.includes(o.value)} onChange={() => toggle(o.value)} />
            {o.label}
          </label>
        ))}
      </div>
      {matching.length > shown.length && (
        <span id={hintId} className="field-hint" role="status">
          {t.pickShowing(shown.length, matching.length)}
        </span>
      )}
      {add.error && <span className="field-error">{add.error}</span>}
      {error && <span className="field-error">{error}</span>}
    </fieldset>
  );
}
