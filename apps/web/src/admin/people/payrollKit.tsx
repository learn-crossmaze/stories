// Pieces shared by the payroll pages: status badge, line editors, salary and inputs dialogs, payslip lists.
import { useEffect, useId, useRef, useState } from 'react';

import { command } from '../../data/api';
import { monthIST } from '../../shared/dates';
import { previousMonth } from '../../data/attendance';
import { type Component, downloadPayslip, fetchPayslip, getInputs, type MonthInputs, monthName, type Payslip, type Salary } from '../../data/payroll';
import { type ViewItem, viewFiles } from '../../shared/fileView';
import { rupees } from '../../shared/format';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ft } from '../../strings/files';
import { ht } from '../../strings/hr';
import { Dialog, DialogActions, FormError, TextField, useAction, useBusyReport, useSubmit } from '../components/Dialog';
import { Badge, makeStatusBadge, SkeletonRows } from '../../shared/ui';

export const RunBadge = makeStatusBadge<string>({ NONE: 'muted', DRAFT: 'info', SUBMITTED: 'warn', APPROVED: 'ok' }, ht.runStatus);

const whole = (v: string) => /^\d+$/.test(v.trim());

/** An editable line: amounts stay text until saved. */
type Row = { code?: string; name: string; amount: string };

/** Rows of name + amount (and a code for salary components), with add and remove. */
function LineRows({
  legend,
  hint,
  rows,
  onChange,
  withCode,
  addLabel,
  touched,
}: {
  legend: string;
  hint?: string;
  rows: Row[];
  onChange: (rows: Row[]) => void;
  withCode?: boolean;
  addLabel: string;
  touched: boolean;
}) {
  const hintId = useId();
  const set = (i: number, k: string, v: string) => onChange(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <fieldset className="choices line-rows" aria-describedby={hint ? hintId : undefined}>
      <legend>{legend}</legend>
      {hint && (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      )}
      {rows.map((r, i) => (
        <div key={i} className={withCode ? 'line-row line-row-code' : 'line-row'}>
          {withCode && (
            <TextField
              label={ht.componentCode}
              value={r.code ?? ''}
              onChange={(v) => set(i, 'code', v.toUpperCase())}
              error={touched && !/^[A-Z][A-Z0-9_]{0,15}$/.test(r.code ?? '') ? 'Letters, e.g. HRA.' : undefined}
            />
          )}
          <TextField label={withCode ? ht.componentName : ht.lineName} value={r.name} onChange={(v) => set(i, 'name', v)} error={touched && r.name.trim().length < 2 ? t.required : undefined} />
          <TextField
            label={withCode ? ht.componentAmount : ht.lineAmount}
            type="number"
            value={r.amount}
            onChange={(v) => set(i, 'amount', v)}
            error={touched && !whole(r.amount) ? 'Whole rupees.' : undefined}
          />
          <button type="button" className="btn btn-text" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`${ht.removeLine} ${r.name || i + 1}`}>
            {ht.removeLine}
          </button>
        </div>
      ))}
      <button type="button" className="btn btn-text" onClick={() => onChange([...rows, { name: '', amount: '', ...(withCode ? { code: '' } : {}) }])}>
        {addLabel}
      </button>
    </fieldset>
  );
}

const toRows = (xs: { code?: string; name: string; amount: number }[]): Row[] => xs.map((x) => ({ ...x, amount: String(x.amount) }));
const rowsOk = (rows: Row[], withCode = false) => rows.every((r) => r.name.trim().length >= 2 && whole(r.amount) && (!withCode || /^[A-Z][A-Z0-9_]{0,15}$/.test(r.code ?? '')));
const fromRows = (rows: Row[]) => rows.map((r) => ({ ...r, name: r.name.trim(), amount: Number(r.amount) }));

const STARTER: Component[] = [
  { code: 'BASIC', name: 'Basic', amount: 0 },
  { code: 'HRA', name: 'House rent allowance', amount: 0 },
  { code: 'SPECIAL', name: 'Special allowance', amount: 0 },
];

/** A new salary version from a month (starts from the latest one). */
export function SalaryDialog({
  orgId,
  employee,
  latest,
  onClose,
  onDone,
}: {
  orgId: string;
  employee: { id: string; fullName: string };
  latest: Salary | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [from, setFrom] = useState(monthIST());
  const [rows, setRows] = useState(toRows(latest?.earnings ?? STARTER));
  const [flags, setFlags] = useState({ pf: latest?.pf ?? true, esi: latest?.esi ?? true, pt: latest?.pt ?? true });
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const gross = rows.reduce((n, r) => n + (whole(r.amount) ? Number(r.amount) : 0), 0);
  const errors = {
    from: /^\d{4}-\d{2}$/.test(from) ? undefined : t.required,
    rows: !rows.length
      ? 'Add at least one component.'
      : !rows.some((r) => r.code === 'BASIC')
        ? 'Include a BASIC component.'
        : new Set(rows.map((r) => r.code)).size !== rows.length
          ? 'Each code once.'
          : undefined,
    reason: reason.trim().length >= 3 ? undefined : t.required,
  };
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.from || errors.rows || errors.reason || !rowsOk(rows, true)) return;
    await command('salary-save', { orgId, employeeId: employee.id, effectiveFrom: from, earnings: fromRows(rows), ...flags, reason: reason.trim() });
    onDone();
    onClose();
  });
  return (
    <Dialog title={ht.salaryTitle(employee.fullName)} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        <TextField label={ht.salaryFrom} hint={ht.salaryFromHint} type="month" value={from} onChange={setFrom} error={touched ? errors.from : undefined} />
        <LineRows legend={ht.salaryComponents} hint={ht.salaryComponentsHint} rows={rows} onChange={setRows} withCode addLabel={ht.addComponent} touched={touched} />
        {touched && errors.rows && <p className="field-error">{errors.rows}</p>}
        <p>
          <strong>{ht.monthlyGross(rupees(gross))}</strong>
        </p>
        <fieldset className="choices">
          <legend className="sr-only">{ht.salary}</legend>
          {(
            [
              ['pf', ht.salaryPf],
              ['esi', ht.salaryEsi],
              ['pt', ht.salaryPt],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="check">
              <input type="checkbox" checked={flags[k]} onChange={(e) => setFlags((f) => ({ ...f, [k]: e.target.checked }))} /> {label}
            </label>
          ))}
        </fieldset>
        <TextField label={t.reasonLabel} value={reason} onChange={setReason} error={touched ? errors.reason : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

/**
 * TDS and one-off earnings or deductions for a month. The dialog opens at once and fills in when the month's
 * inputs arrive. With nothing saved for the month yet, last month's TDS is offered (TDS only, and said to be
 * unsaved): it is usually the same, and nothing is kept until the person saves.
 */
export function InputsDialog({ orgId, employee, month, onClose, onDone }: { orgId: string; employee: { id: string; fullName: string }; month: string; onClose: () => void; onDone: () => void }) {
  const before = previousMonth(month);
  // A read that fails counts as nothing saved, as before (a month with no inputs yet cannot be read by branch staff).
  const current = useAsync(async () => {
    const [now, last] = await Promise.all([getInputs(orgId, employee.id, month).catch(() => null), getInputs(orgId, employee.id, before).catch(() => null)]);
    return { now, copiedTds: !now && last && last.tds > 0 ? last.tds : null };
  }, [orgId, employee.id, month]);
  const [saving, setSaving] = useState(false);
  return (
    <Dialog title={ht.inputsTitle(employee.fullName, monthName(month))} onClose={onClose} busy={saving}>
      {current.loading ? (
        <SkeletonRows rows={3} />
      ) : (
        <InputsForm
          orgId={orgId}
          employee={employee}
          month={month}
          initial={current.data?.now ?? null}
          copied={current.data?.copiedTds ? { tds: current.data.copiedTds, from: before } : null}
          onClose={onClose}
          onDone={onDone}
          onBusyChange={setSaving}
        />
      )}
    </Dialog>
  );
}

function InputsForm({
  orgId,
  employee,
  month,
  initial,
  copied,
  onClose,
  onDone,
  onBusyChange,
}: {
  orgId: string;
  employee: { id: string; fullName: string };
  month: string;
  initial: MonthInputs | null;
  copied: { tds: number; from: string } | null;
  onClose: () => void;
  onDone: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [tds, setTds] = useState(String(initial?.tds ?? copied?.tds ?? 0));
  const [earn, setEarn] = useState(toRows(initial?.otherEarnings ?? []));
  const [ded, setDed] = useState(toRows(initial?.otherDeductions ?? []));
  const [touched, setTouched] = useState(false);
  // The dialog was already open (and focused) while this loaded: the first field takes over.
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector('input')?.focus(), []);
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (!whole(tds) || !rowsOk(earn) || !rowsOk(ded)) return;
    await command('payroll-setInputs', { orgId, employeeId: employee.id, month, tds: Number(tds), otherEarnings: fromRows(earn), otherDeductions: fromRows(ded) });
    onDone();
    onClose();
  });
  useBusyReport(busy, onBusyChange);
  return (
    <form ref={form} onSubmit={submit} noValidate>
      <p className="muted small">{ht.inputsHint}</p>
      <TextField
        label={ht.tds}
        type="number"
        value={tds}
        onChange={setTds}
        hint={copied && tds === String(copied.tds) ? ht.tdsCopied(monthName(copied.from)) : undefined}
        error={touched && !whole(tds) ? 'Whole rupees.' : undefined}
      />
      <LineRows legend={ht.otherEarnings} rows={earn} onChange={setEarn} addLabel={ht.addLine} touched={touched} />
      <LineRows legend={ht.otherDeductions} rows={ded} onChange={setDed} addLabel={ht.addLine} touched={touched} />
      <FormError error={error} />
      <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
    </form>
  );
}

type SlipRef = Pick<Payslip, 'employeeId' | 'employeeName' | 'month'>;
const slipKey = (s: SlipRef) => `payslip:${s.employeeId}:${s.month}`;

/** Payslips as files for the viewer, each fetched when it is first shown (every opening is recorded). */
export const payslipFiles = (orgId: string, slips: SlipRef[]): ViewItem[] =>
  slips.map((s) => ({ key: slipKey(s), name: ft.payslipName(s.employeeName, monthName(s.month)), load: () => fetchPayslip(orgId, s.employeeId, s.month) }));

/**
 * View (in the file viewer; with `slips`, Previous and Next step through them) and Download (the PDF saved as it is),
 * with their own error message.
 */
export function PayslipButton({ orgId, slip, slips }: { orgId: string; slip: SlipRef; slips?: SlipRef[] }) {
  const view = useAction();
  const save = useAction();
  const list = slips?.some((s) => slipKey(s) === slipKey(slip)) ? slips : [slip];
  const error = view.error ?? save.error;
  const what = [slip.employeeName, monthName(slip.month)] as const;
  return (
    <>
      <button
        type="button"
        className="btn btn-text"
        disabled={view.busy}
        aria-label={ft.viewPayslipFor(...what)}
        onClick={() => {
          save.setError(null);
          void view.run(() =>
            viewFiles(
              payslipFiles(orgId, list),
              list.findIndex((s) => slipKey(s) === slipKey(slip)),
            ),
          );
        }}
      >
        {ft.viewPayslip}
      </button>
      <button
        type="button"
        className="btn btn-text"
        disabled={save.busy}
        aria-label={ft.downloadPayslipFor(...what)}
        onClick={() => {
          view.setError(null);
          void save.run(() => downloadPayslip(orgId, slip.employeeId, slip.month));
        }}
      >
        {save.busy ? t.saving : ft.downloadPayslip}
      </button>
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

/** One person's payslips by month. */
export function PayslipList({ orgId, slips }: { orgId: string; slips: Payslip[] }) {
  if (!slips.length) return <p className="muted">{ht.noPayslips}</p>;
  return (
    <ul className="plain-list">
      {slips.map((s) => (
        <li key={s.id}>
          <span>
            <strong>{monthName(s.month)}</strong> · {ht.colNet} {rupees(s.net)}
            <span className="muted small">
              {' '}
              · {ht.colGross} {rupees(s.gross)} · {ht.colPayable} {s.days.payable}/{s.days.inMonth}
            </span>
            {!s.published && <Badge tone="info"> {ht.draftSlip}</Badge>}
          </span>
          <span className="row">
            <PayslipButton orgId={orgId} slip={s} slips={slips} />
          </span>
        </li>
      ))}
    </ul>
  );
}
