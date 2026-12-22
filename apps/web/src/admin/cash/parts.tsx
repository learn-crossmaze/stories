// What the cash book's and the expenses' pages share: amounts typed in rupees, a photo or PDF to attach, and the day
// shown in words.
import { useId } from 'react';

import { DOCUMENT_ACCEPT } from '../../data/hrDocuments';
import { day as dayText } from '../../shared/format';
import { useFieldIssue } from '../components/Dialog';

const DIGITS = /^\d+$/;

/** "1250" or "1250.50" as paise, ₹0 included; null for anything else (nothing, a letter, three figures after the point). */
function parsePaise(text: string): number | null {
  const s = text.trim().replace(/[₹,\s]/g, '');
  const [whole, part, ...rest] = s.split('.');
  if (rest.length || !DIGITS.test(whole) || whole.length > 9) return null;
  if (part !== undefined && (!DIGITS.test(part) || part.length > 2)) return null;
  return Number(whole) * 100 + Number((part ?? '').padEnd(2, '0'));
}

/** "1250" or "1250.50" as paise; null for anything else (nothing, a letter, three figures after the point, nothing above ₹0). */
export function paiseOf(text: string): number | null {
  const paise = parsePaise(text);
  return paise !== null && paise > 0 ? paise : null;
}

/** The same, allowing ₹0 (a count of an empty drawer). */
export const paiseOrZero = (text: string): number | null => parsePaise(text);

/** Paise as the text a rupee field starts with ("1250.5" for ₹1,250.50; "" for nothing). */
export const rupeeText = (minor: number | null | undefined) => (minor ? String(minor / 100) : '');

/** A day (YYYY-MM-DD) in words. */
export const dayWords = (d: string | null | undefined) => (d ? dayText(new Date(`${d}T00:00:00`)) : '—');

/** Whether a chosen file is one the server takes (a PDF, JPEG or PNG). */
export const fileTypeOk = (file: File) => DOCUMENT_ACCEPT.split(',').includes(file.type);

/** The photos the server takes (JPEG or PNG), and whether a chosen file is one. */
export const PHOTO_ACCEPT = 'image/jpeg,image/png';
export const photoTypeOk = (file: File) => PHOTO_ACCEPT.split(',').includes(file.type);

/**
 * Several photos or PDFs to attach at once (a spend's receipt and its bills), listed by name once chosen; choosing
 * again replaces them. The form checks how many and what kind; the first goes with the record, the rest one by one.
 */
export function FilesField({
  label,
  hint,
  files,
  onChange,
  error,
  name,
  accept = DOCUMENT_ACCEPT,
}: {
  label: string;
  hint: string;
  files: File[];
  onChange: (f: File[]) => void;
  error?: string;
  name?: string;
  accept?: string;
}) {
  const id = useId();
  const issue = useFieldIssue(name);
  const message = error ?? issue.message;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="file"
        multiple
        accept={accept}
        onChange={(e) => {
          issue.edit();
          const picked = Array.from(e.target.files ?? []);
          onChange(picked.length ? picked : files);
        }}
        aria-invalid={!!message}
        aria-describedby={`${id}-hint`}
      />
      {files.length > 1 && (
        <ul className="small muted">
          {files.map((f, i) => (
            <li key={`${i}-${f.name}`}>{f.name}</li>
          ))}
        </ul>
      )}
      <span id={`${id}-hint`} className={message ? 'field-error' : 'field-hint'}>
        {message ?? hint}
      </span>
    </div>
  );
}

/** A photo or PDF to attach (`accept` narrows it), with its label, hint and problem (the form's, or the server's at `name`). */
export function FileField({
  label,
  hint,
  file,
  onChange,
  error,
  name,
  accept = DOCUMENT_ACCEPT,
}: {
  label: string;
  hint: string;
  file: File | null;
  onChange: (f: File | null) => void;
  error?: string;
  name?: string;
  accept?: string;
}) {
  const id = useId();
  const issue = useFieldIssue(name);
  const message = error ?? issue.message;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="file"
        accept={accept}
        onChange={(e) => {
          issue.edit();
          onChange(e.target.files?.[0] ?? file ?? null);
        }}
        aria-invalid={!!message}
        aria-describedby={`${id}-hint`}
      />
      <span id={`${id}-hint`} className={message ? 'field-error' : 'field-hint'}>
        {message ?? hint}
      </span>
    </div>
  );
}
