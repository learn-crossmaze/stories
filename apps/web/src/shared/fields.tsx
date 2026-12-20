import { useId } from 'react';

import { useFieldIssue } from './formIssues';

// Labelled form fields (hint and error tied to the control), shared by the staff console and the member app.
// `name` is the input path the server reports problems at ("fullName", "address.postalCode"): inside a <Form>
// (shared/formIssues.tsx) the server's problem with this field shows here, until the field is changed. The form's own
// `error` (checked before sending) comes first.

/** The ids that describe a control: its hint and its error, when it has them. */
const describedBy = (id: string, hint: unknown, error: unknown) => [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;

function HintAndError({ id, hint, error }: { id: string; hint?: string; error?: string }) {
  return (
    <>
      {hint && (
        <span id={`${id}-hint`} className="field-hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={`${id}-error`} className="field-error">
          {error}
        </span>
      )}
    </>
  );
}

export function TextField(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  name?: string;
  error?: string;
  hint?: string;
  type?: string;
  autoComplete?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const issue = useFieldIssue(props.name);
  const error = props.error ?? issue.message;
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <input
        id={id}
        name={props.name}
        type={props.type ?? 'text'}
        value={props.value}
        disabled={props.disabled}
        autoComplete={props.autoComplete}
        onChange={(e) => {
          issue.edit();
          props.onChange(e.target.value);
        }}
        aria-invalid={!!error}
        aria-describedby={describedBy(id, props.hint, error)}
      />
      <HintAndError id={id} hint={props.hint} error={error} />
    </div>
  );
}

export function SelectField<T extends string>(props: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  name?: string;
  disabled?: boolean;
  hint?: string;
  error?: string;
}) {
  const id = useId();
  const issue = useFieldIssue(props.name);
  const error = props.error ?? issue.message;
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <select
        id={id}
        name={props.name}
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => {
          issue.edit();
          props.onChange(e.target.value as T);
        }}
        aria-invalid={!!error}
        aria-describedby={describedBy(id, props.hint, error)}
      >
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <HintAndError id={id} hint={props.hint} error={error} />
    </div>
  );
}

export function TextArea(props: { label: string; value: string; onChange: (v: string) => void; name?: string; rows?: number; hint?: string; error?: string }) {
  const id = useId();
  const issue = useFieldIssue(props.name);
  const error = props.error ?? issue.message;
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <textarea
        id={id}
        name={props.name}
        rows={props.rows ?? 3}
        value={props.value}
        onChange={(e) => {
          issue.edit();
          props.onChange(e.target.value);
        }}
        aria-invalid={!!error}
        aria-describedby={describedBy(id, props.hint, error)}
      />
      <HintAndError id={id} hint={props.hint} error={error} />
    </div>
  );
}
