// People → Payroll: prepare a branch's month from finalized attendance, submit it, and approve it (someone else).
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { command } from '../../data/api';
import { monthLock, previousMonth } from '../../data/attendance';
import { monthIST } from '../../shared/dates';
import { downloadAllPayslips, monthName, type Payslip, prepareRun, getRun, runPayslips, submitRun } from '../../data/payroll';
import type { Permission } from '../../generated/rbac';
import { paths } from '../../paths';
import { Badge, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { rupees } from '../../shared/format';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { ConfirmWithReason, Dialog, DialogActions, FormError, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { InputsDialog, PayslipButton, RunBadge } from './payrollKit';
import type { Cell, Sheet } from '../../shared/xlsx';
import { ft } from '../../strings/files';
import { rc } from '../../strings/records';
import { ExportMenu } from '../components/ExportMenu';
import { exportName } from '../exports';

const sum = (xs: { amount: number }[]) => xs.reduce((n, x) => n + x.amount, 0);

/**
 * A run's salary register: a row per payslip (days, each earning by its component, the deductions, net pay and the
 * cost to the employer, in rupees) and a total row. Bank details are not in it: the console holds only the last four
 * digits of an account, and the full number is shown one person at a time, each viewing recorded.
 */
export function salaryRegister(month: string, where: string, slips: Payslip[]): Sheet {
  // Each earning component a column, in the order they first appear.
  const components = new Map<string, string>();
  for (const s of slips) for (const e of s.earnings) if (!components.has(e.code)) components.set(e.code, e.name);
  const names = [...components.values()];
  const heads = [...components].map(([code, name]) => (names.filter((n) => n === name).length > 1 ? `${name} (${code})` : name));
  const amounts = (s: Payslip) => [
    ...[...components.keys()].map((code) => s.earnings.filter((e) => e.code === code).reduce((n, e) => n + e.amount, 0)),
    sum(s.otherEarnings),
    s.gross,
    s.pfEmployee,
    s.esiEmployee,
    s.pt,
    s.tds,
    sum(s.otherDeductions),
    s.deductions,
    s.net,
    s.employerCost,
  ];
  const lines = slips.map((s) => ({ s, money: amounts(s) }));
  const totals = lines.reduce<number[]>((t, l) => l.money.map((v, i) => (t[i] ?? 0) + v), []);
  const rows: Cell[][] = [
    [
      ft.employeeCode,
      ft.name,
      ft.branch,
      ft.month,
      ft.payableDays,
      ft.daysInMonth,
      ...heads,
      ft.otherEarnings,
      ft.gross,
      ft.pfEmployee,
      ft.esiEmployee,
      ft.pt,
      ft.tds,
      ft.otherDeductions,
      ft.deductions,
      ft.net,
      ft.employerCost,
      ft.note,
    ],
    ...lines.map(({ s, money }) => [s.employeeCode, s.employeeName, where, month, s.days.payable, s.days.inMonth, ...money, s.missingSalary ? ft.noSalary : s.problems.join('; ')]),
    ['', ft.total, where, month, '', '', ...totals, ''],
  ];
  return { name: `${ht.navPayroll} ${month}`, rows, boldRows: [1, rows.length] };
}

export function PayrollPage() {
  const { claims, user } = useAuth();
  const { org, myBranches, branch } = useWorkspace();
  const scope = org ? branchScope(claims, org.id) : 'ALL';
  const [month, setMonth] = useState(previousMonth(monthIST()));
  // Head-office staff (no branch) are paid in their own run, by org-wide staff.
  const choices = [...myBranches.map((b) => ({ value: b.id, label: b.name })), ...(scope === 'ALL' ? [{ value: 'HO', label: ht.headOffice }] : [])];
  // Follows the current branch until someone picks (branches load after the first render).
  const [picked, setWhere] = useState<string | null>(null);
  const where = picked ?? branch?.id ?? choices[0]?.value ?? 'HO';
  const branchId = where === 'HO' ? null : where;
  const orgId = org?.id ?? '';
  const perm = (p: Permission) => (branchId ? can(claims, p, orgId, branchId) : can(claims, p, orgId) && scope === 'ALL');
  // The run and the payslips are read apart: payslips change only when the run is prepared (or approved), so
  // saving someone's inputs reads the run again and nothing else.
  const data = useAsync(async () => {
    if (!org) return null;
    const [run, lock] = await Promise.all([getRun(org.id, month, branchId), monthLock(org.id, month, branchId)]);
    return { run, finalized: lock?.status === 'FINALIZED' };
  }, [org?.id, month, where]);
  const slips = useAsync(() => (org && perm('payslips.viewAll') ? runPayslips(org.id, month, branchId) : Promise.resolve([] as Payslip[])), [org?.id, month, where]);
  // Inputs saved over this read of the run: it is out of date from that moment, before the run is read again.
  const [inputsSavedOver, setInputsSavedOver] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error, run: runAction } = useAction();
  const bulk = useAction();
  // Said only for the month and place it was saved for.
  const [bulkSaved, setBulkSaved] = useState<{ at: string; text: string } | null>(null);
  const [approving, setApproving] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [inputsFor, setInputsFor] = useState<Payslip | null>(null);
  if (!org) return <NoOrgState />;

  const run = data.data?.run ?? null;
  const status = run?.status ?? 'NONE';
  const canRun = perm('payroll.run');
  const canApprove = perm('payroll.approve');
  const ownRun = !!run && (run.preparedBy === user?.uid || run.submittedBy === user?.uid || (!!user && !!run.contributors?.includes(user.uid)));
  const editable = status === 'NONE' || status === 'DRAFT';
  const whereLabel = choices.find((c) => c.value === where)?.label ?? '';
  const stale = !!run && (run.stale || inputsSavedOver === data.data);
  // The payslips the viewer steps through (none is made for someone without a salary).
  const viewable = slips.data?.filter((x) => !x.missingSalary);
  const reloadAll = () => {
    data.reload();
    slips.reload();
  };
  const act = (fn: () => Promise<string | null>) =>
    runAction(async () => {
      setNotice(null);
      setNotice(await fn());
      reloadAll();
    });

  return (
    <>
      <header className="page-header">
        <h1>{ht.navPayroll}</h1>
        <p className="muted">{ht.payrollIntro}</p>
      </header>
      <div className="toolbar">
        <label className="field-inline">
          {ht.monthLabel}
          <input type="month" value={month} max={previousMonth(monthIST())} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
        {choices.length > 1 && (
          <label className="field-inline">
            {ht.payrollFor}
            <select value={where} onChange={(e) => setWhere(e.target.value)}>
              {choices.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {canRun && editable && data.data?.finalized && (
          <button
            type="button"
            className={status === 'NONE' || stale ? 'btn btn-filled' : 'btn btn-outlined'}
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const res = await prepareRun(org.id, month, branchId);
                return ht.prepareDone(res.employees, res.problems);
              })
            }
          >
            {status === 'NONE' ? ht.prepareRun : ht.prepareAgain}
          </button>
        )}
        {canRun && status === 'DRAFT' && !stale && !run?.problemCount && (
          <button type="button" className="btn btn-filled" disabled={busy} onClick={() => void act(async () => (await submitRun(org.id, month, branchId), null))}>
            {ht.submitRun}
          </button>
        )}
        {canApprove && status === 'SUBMITTED' && !ownRun && (
          <>
            <button type="button" className="btn btn-filled" onClick={() => setApproving(true)}>
              {ht.approveRun}
            </button>
            <button type="button" className="btn btn-outlined" onClick={() => setRejecting(true)}>
              {ht.rejectRun}
            </button>
          </>
        )}
      </div>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={error} />
      {data.loading && !data.data ? (
        <SkeletonRows />
      ) : data.error || !data.data ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : (
        <>
          <section className="card section" aria-labelledby="run-title">
            <h2 id="run-title" className="row">
              {monthName(month)} · {whereLabel} <RunBadge status={status} />
            </h2>
            {!run ? (
              <p className="muted">{data.data.finalized ? ht.noRunYet : ht.needsFinalizedAttendance}</p>
            ) : (
              <>
                <dl className="run-summary">
                  <div>
                    <dt>{ht.totalsGross}</dt>
                    <dd>{rupees(run.totals.gross)}</dd>
                  </div>
                  <div>
                    <dt>{ht.totalsDeductions}</dt>
                    <dd>{rupees(run.totals.deductions)}</dd>
                  </div>
                  <div>
                    <dt>{ht.totalsNet}</dt>
                    <dd>{rupees(run.totals.net)}</dd>
                  </div>
                  <div>
                    <dt>{ht.totalsEmployerCost}</dt>
                    <dd>{rupees(run.totals.employerCost)}</dd>
                  </div>
                </dl>
                <p className="muted small">
                  {[ht.runPreparedBy(run.preparedByEmail), run.submittedByEmail && ht.runSubmittedBy(run.submittedByEmail), run.approvedByEmail && ht.runApprovedBy(run.approvedByEmail)]
                    .filter(Boolean)
                    .join(', ')}{' '}
                  · {ht.settingsInForce(run.settingsFrom)}
                </p>
                {stale && editable && <Notice tone="warn">{ht.runStale}</Notice>}
                {run.rejectNote && status === 'DRAFT' && <Notice tone="warn">{ht.runRejected(run.rejectNote)}</Notice>}
                {status === 'SUBMITTED' && canApprove && ownRun && <p className="muted">{ht.ownRunNote}</p>}
                {run.problemCount > 0 && (
                  <div className="section">
                    <h3>{ht.problemsTitle}</h3>
                    <ul>
                      {run.problems.map((p, i) => (
                        <li key={i}>
                          <Link to={paths.adminEmployee(p.employeeId)}>{p.employeeName}</Link>: {p.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </section>
          {slips.loading ? (
            <SkeletonRows />
          ) : slips.error && !slips.data ? (
            <ErrorState message={slips.error} onRetry={slips.reload} />
          ) : (
            !!slips.data?.length && (
              <>
                {/* Only those who see every payslip get them, and so the register. */}
                <div className="toolbar">
                  <div className="list-actions">
                    <ExportMenu
                      what={ht.registerOf(monthName(month), whereLabel)}
                      build={() => {
                        const list = slips.data ?? [];
                        // "Saved 3 rows": the payslips, not the total row under them.
                        return { baseName: exportName('salary-register', month, whereLabel), sheet: salaryRegister(month, whereLabel, list), count: list.length };
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-outlined"
                      disabled={bulk.busy || status !== 'APPROVED'}
                      aria-describedby={status === 'APPROVED' ? undefined : 'payslips-all-why'}
                      onClick={() =>
                        void bulk.run(async () => {
                          setBulkSaved(null);
                          const saved = await downloadAllPayslips(org.id, month, branchId);
                          setBulkSaved({ at: `${month}:${where}`, text: rc.payslipsAllDone(saved.count, saved.fileName) });
                        })
                      }
                    >
                      {bulk.busy ? rc.payslipsAllBusy : rc.payslipsAll}
                    </button>
                    {status !== 'APPROVED' && (
                      <span className="muted" id="payslips-all-why">
                        {rc.payslipsAllNotYet}
                      </span>
                    )}
                  </div>
                </div>
                {bulkSaved?.at === `${month}:${where}` && (
                  <p className="muted" role="status">
                    {bulkSaved.text}
                  </p>
                )}
                <FormError error={bulk.error} />
                <TableWrap>
                  <table className="table compact">
                    <thead>
                      <tr>
                        <th scope="col">{ht.colName}</th>
                        <th scope="col" className="num">
                          {ht.colPayable}
                        </th>
                        <th scope="col" className="num">
                          {ht.colGross}
                        </th>
                        <th scope="col" className="num">
                          {ht.colDeductions}
                        </th>
                        <th scope="col" className="num">
                          {ht.colNet}
                        </th>
                        <th scope="col">
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {slips.data.map((s) => (
                        <tr key={s.id}>
                          <td>
                            <Link to={paths.adminEmployee(s.employeeId)}>{s.employeeName}</Link>
                            {s.missingSalary && <Badge tone="danger"> {ht.noSalary}</Badge>}
                            {s.tds > 0 && <div className="muted small">TDS {rupees(s.tds)}</div>}
                          </td>
                          <td className="num">
                            {s.days.payable}/{s.days.inMonth}
                          </td>
                          <td className="num">{rupees(s.gross)}</td>
                          <td className="num">{rupees(s.deductions)}</td>
                          <td className="num">
                            <strong>{rupees(s.net)}</strong>
                          </td>
                          <td className="cell-actions">
                            {canRun && editable && s.employeeUid !== user?.uid && (
                              <button type="button" className="btn btn-text" onClick={() => setInputsFor(s)} aria-label={`${ht.inputs} ${s.employeeName}`}>
                                {ht.inputs}
                              </button>
                            )}
                            {!s.missingSalary && <PayslipButton orgId={org.id} slip={s} slips={viewable} />}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              </>
            )
          )}
        </>
      )}
      {inputsFor && (
        <InputsDialog
          orgId={org.id}
          employee={{ id: inputsFor.employeeId, fullName: inputsFor.employeeName }}
          month={month}
          onClose={() => setInputsFor(null)}
          onDone={() => {
            setInputsSavedOver(data.data);
            data.reload();
          }}
        />
      )}
      {approving && run && <ApproveDialog orgId={org.id} month={month} branchId={branchId} employees={run.employees} net={run.totals.net} onClose={() => setApproving(false)} onDone={reloadAll} />}
      {rejecting && (
        <ConfirmWithReason
          title={ht.rejectRunTitle(monthName(month))}
          body={ht.rejectRunBody}
          confirmLabel={ht.rejectRun}
          onClose={() => setRejecting(false)}
          onConfirm={async (note) => {
            await command('payroll-decide', { orgId: org.id, month, branchId, decision: 'REJECT', note });
            setRejecting(false);
            reloadAll();
          }}
        />
      )}
    </>
  );
}

function ApproveDialog({
  orgId,
  month,
  branchId,
  employees,
  net,
  onClose,
  onDone,
}: {
  orgId: string;
  month: string;
  branchId: string | null;
  employees: number;
  net: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const { busy, error, submit } = useSubmit(async () => {
    await command('payroll-decide', { orgId, month, branchId, decision: 'APPROVE' });
    onDone();
    onClose();
  });
  return (
    <Dialog title={ht.approveRunTitle(monthName(month))} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <p>{ht.approveRunBody(employees, rupees(net))}</p>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ht.approveRun} onCancel={onClose} />
      </form>
    </Dialog>
  );
}
