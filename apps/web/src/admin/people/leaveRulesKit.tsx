// Pieces for the newer leave rules, shared by the leave pages: a person's policy, short leave and comp-off
// (docs/HRMS.md §9; docs/DECISIONS.md D60, D62, D63).
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';

import { applyShortLeave, assignPolicy, type CompOff, type LeavePolicy, type PolicyRules, requestCompOff, type ShortLeave } from '../../data/leave';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { makeStatusBadge, TableWrap } from '../../shared/ui';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { hoursLabel, lr } from '../../strings/leaveRules';
import { Dialog, DialogActions, Form, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTime = (v: string) => /^\d{2}:\d{2}$/.test(v);

export const ShortBadge = makeStatusBadge<string>({ PENDING: 'info', APPROVED: 'ok', REJECTED: 'danger', CANCELLED: 'muted' }, ht.leaveStatus);
export const CompOffBadge = makeStatusBadge<string>({ PENDING: 'info', APPROVED: 'ok', REJECTED: 'danger', CANCELLED: 'muted', EXPIRED: 'muted' }, lr.compOffStatus);

/** HR picks a leave policy for one person (or their job title's again), with a reason. */
export function AssignPolicyDialog({
  orgId,
  employee,
  policies,
  current,
  onClose,
  onDone,
}: {
  orgId: string;
  employee: { id: string; fullName: string };
  policies: LeavePolicy[];
  current: string | null;
  onClose: () => void;
  onDone: (policyId: string | null) => void;
}) {
  const [policyId, setPolicyId] = useState(current ?? '');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const invalid = reason.trim().length < 3;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (invalid) return;
    await assignPolicy(orgId, employee.id, policyId || null, reason.trim());
    onDone(policyId || null);
    onClose();
  });
  return (
    <Dialog title={lr.assignTitle(employee.fullName)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <SelectField
          name="policyId"
          label={lr.colPolicy}
          value={policyId}
          onChange={setPolicyId}
          options={[{ value: '', label: lr.assignFollow }, ...policies.filter((p) => p.status === 'ACTIVE').map((p) => ({ value: p.id, label: p.name }))]}
          hint={lr.assignHint}
        />
        <TextField name="reason" label={t.reasonLabel} value={reason} onChange={setReason} error={touched && invalid ? t.required : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Ask for short leave: one's own, or with `employee` for someone else (a leave approver). */
export function ShortLeaveDialog({
  orgId,
  rules,
  employee,
  onClose,
  onDone,
}: {
  orgId: string;
  rules: PolicyRules['shortLeave'];
  employee?: { id: string; fullName: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const max = rules?.maxMinutes ?? 240;
  const [date, setDate] = useState(todayIST());
  const [from, setFrom] = useState('09:00');
  const [minutes, setMinutes] = useState(String(Math.min(60, max)));
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const n = Number(minutes);
  const errors = {
    date: isDate(date) ? undefined : t.required,
    from: isTime(from) ? undefined : t.required,
    minutes: Number.isInteger(n) && n >= 15 && n <= max ? undefined : rules ? lr.shortMinutesHint(rules.maxMinutes, rules.perMonth) : t.required,
    reason: reason.trim().length >= 3 ? undefined : t.required,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await applyShortLeave({ orgId, ...(employee ? { employeeId: employee.id } : {}), date, from, minutes: n, reason: reason.trim() });
    onDone();
    onClose();
  });
  const e = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={employee ? lr.askShortFor(employee.fullName) : lr.askShort} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <div className="form-grid">
          <TextField name="date" label={lr.shortDate} type="date" value={date} onChange={setDate} error={e('date')} />
          <TextField name="from" label={lr.shortFrom} type="time" value={from} onChange={setFrom} error={e('from')} />
        </div>
        <TextField
          name="minutes"
          label={lr.shortMinutes}
          type="number"
          value={minutes}
          onChange={setMinutes}
          error={e('minutes')}
          hint={rules ? lr.shortMinutesHint(rules.maxMinutes, rules.perMonth) : undefined}
        />
        <TextField name="reason" label={ht.leaveReason} value={reason} onChange={setReason} error={e('reason')} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={lr.askShort} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Ask for a comp-off for a day off worked: one's own, or with `employee` for someone else (a leave approver). */
export function CompOffDialog({ orgId, employee, onClose, onDone }: { orgId: string; employee?: { id: string; fullName: string }; onClose: () => void; onDone: (message: string) => void }) {
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const errors = { date: isDate(date) && date < todayIST() ? undefined : t.required, reason: reason.trim().length >= 3 ? undefined : t.required };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.date || errors.reason) return;
    const res = await requestCompOff({ orgId, ...(employee ? { employeeId: employee.id } : {}), date, reason: reason.trim() });
    onDone(lr.compOffDone(res.days, res.expiresOn));
    onClose();
  });
  return (
    <Dialog title={employee ? lr.askCompOffFor(employee.fullName) : lr.askCompOff} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="date" label={lr.compOffDate} type="date" value={date} onChange={setDate} hint={lr.compOffDateHint} error={touched ? errors.date : undefined} />
        <TextField name="reason" label={ht.leaveReason} value={reason} onChange={setReason} error={touched ? errors.reason : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={lr.askCompOff} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** A list of short leave; `who` adds the person's column, `actions` row buttons. */
export function ShortLeaveTable({ rows, empty, who, actions }: { rows: ShortLeave[]; empty: string; who?: (r: ShortLeave) => string; actions?: (r: ShortLeave) => ReactNode }) {
  if (!rows.length) return <p className="muted">{empty}</p>;
  return (
    <TableWrap label={lr.shortLeave}>
      <table className="table">
        <thead>
          <tr>
            {who && <th scope="col">{lr.colPerson}</th>}
            <th scope="col">{lr.colWhen}</th>
            <th scope="col">{ht.leaveReason}</th>
            <th scope="col">{ht.colStatus}</th>
            {actions && (
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              {who && (
                <td>
                  <Link to={paths.adminEmployee(r.employeeId)}>{r.employeeName}</Link>
                  <div className="muted small">{who(r)}</div>
                </td>
              )}
              <td className="nowrap">
                {r.date}
                <div className="muted small">
                  {r.from} · {hoursLabel(r.minutes)}
                </div>
              </td>
              <td>
                {r.reason}
                {(r.cancelNote || r.decisionNote) && <div className="muted small">{r.cancelNote ?? r.decisionNote}</div>}
              </td>
              <td>
                <ShortBadge status={r.status} />
              </td>
              {actions && <td className="cell-actions">{actions(r)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

/** A list of comp-offs with their expiry; `who` adds the person's column, `actions` row buttons. */
export function CompOffTable({ rows, empty, who, actions }: { rows: CompOff[]; empty: string; who?: (r: CompOff) => string; actions?: (r: CompOff) => ReactNode }) {
  if (!rows.length) return <p className="muted">{empty}</p>;
  return (
    <TableWrap label={lr.compOff}>
      <table className="table">
        <thead>
          <tr>
            {who && <th scope="col">{lr.colPerson}</th>}
            <th scope="col">{lr.colWhen}</th>
            <th scope="col">{ht.leaveReason}</th>
            <th scope="col">{ht.colStatus}</th>
            {actions && (
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              {who && (
                <td>
                  <Link to={paths.adminEmployee(r.employeeId)}>{r.employeeName}</Link>
                  <div className="muted small">{who(r)}</div>
                </td>
              )}
              <td className="nowrap">
                {lr.compOffLine(r.date, r.dayOff, r.days)}
                <div className="muted small">{r.status === 'EXPIRED' && r.lapsedDays ? lr.lapsed(r.lapsedDays) : lr.expiresOn(r.expiresOn)}</div>
              </td>
              <td>
                {r.reason}
                {r.decisionNote && <div className="muted small">{r.decisionNote}</div>}
              </td>
              <td>
                <CompOffBadge status={r.status} />
              </td>
              {actions && <td className="cell-actions">{actions(r)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}
