// The Leave tab of an employee profile: balances, requests and the ledger behind them.
import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { monthIST, todayIST } from '../../shared/dates';
import type { Employee } from '../../data/hr';
import { branchLeaveTypes, daysLabel, employeeRequests, leaveBalance, ledgerFor, listLeaveTypes, listPolicies, offers, policyOf, type LeaveRequest, rulesIn, typesAt } from '../../data/leave';
import { ErrorState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { lr } from '../../strings/leaveRules';
import { Notice } from '../components/kit';
import { AlsoAwayDialog } from './AlsoAway';
import { DecideButtons, DecisionNotices } from './decisions';
import { AdjustBalanceDialog, ApplyLeaveDialog, BalanceCards, CancelLeaveDialog, LedgerList, RequestTable, useLeaveDecision } from './leaveKit';
import { AssignPolicyDialog } from './leaveRulesKit';

export function EmployeeLeavePanel({ orgId, employee, canApprove, canAdjust }: { orgId: string; employee: Employee; canApprove: boolean; canAdjust: boolean }) {
  const { claims, user } = useAuth();
  const self = !!employee.uid && employee.uid === user?.uid;
  const [year, setYear] = useState(todayIST().slice(0, 4));
  const own = self && !canApprove && !canAdjust ? (employee.uid ?? undefined) : undefined;
  const data = useAsync(async () => {
    const [types, balance, requests, ledger, byBranch, policies] = await Promise.all([
      listLeaveTypes(orgId),
      leaveBalance(orgId, employee.id, year),
      employeeRequests(orgId, employee.id, year, own ? { ownUid: own } : { scope: branchScope(claims, orgId) }),
      ledgerFor(orgId, employee.id, year, own ? { ownUid: own } : { scope: branchScope(claims, orgId) }),
      branchLeaveTypes(orgId),
      listPolicies(orgId),
    ]);
    return { types, balance, requests, ledger, byBranch, policies };
  }, [orgId, employee.id, year]);
  const [applying, setApplying] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [cancelling, setCancelling] = useState<LeaveRequest | null>(null);
  // Approving shows who else at the branch is away then first (D44).
  const [checking, setChecking] = useState<LeaveRequest | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The policy HR picked here, until the profile is read again (undefined: as the record says).
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [assigning, setAssigning] = useState(false);
  // Leave policies are organization-wide settings (the server checks again; never one's own).
  const canAssign = !self && can(claims, 'hr.config', orgId) && branchScope(claims, orgId) === 'ALL';
  // The row stays and changes status, so the list is read again after each decision.
  const decision = useLeaveDecision(orgId, data.reload);
  const now = Number(todayIST().slice(0, 4));
  const today = todayIST();
  const working = employee.status !== 'OFFBOARDED' && employee.status !== 'DRAFT';
  const mayCancel = (r: LeaveRequest) => (r.status === 'PENDING' || r.status === 'APPROVED') && (self ? r.status === 'PENDING' || r.from > today : canAdjust);

  if (data.loading && !data.data) return <SkeletonRows />;
  if (data.error || !data.data) return <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />;
  const d = data.data;
  const month = monthIST();
  // This month's policy, and the one chosen now: a change applies from next month (D60).
  const policy = policyOf(d.policies, employee, month);
  const next = policyOf(d.policies, { ...employee, leavePolicyId: picked === undefined ? employee.leavePolicyId : picked });
  const rules = rulesIn(policy.policy, month);
  return (
    <>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <p className="row">
        <span>{lr.policyLine(policy.policy.name, policy.how)}</span>
        {next.policy.id !== policy.policy.id && <span className="muted">{lr.policyFromNext(next.policy.name)}</span>}
        {canAssign && (
          <button type="button" className="btn btn-text" onClick={() => setAssigning(true)}>
            {lr.changePolicy}
          </button>
        )}
      </p>
      <section className="section" aria-labelledby="leave-balance">
        <div className="page-header-row">
          <h2 id="leave-balance">{ht.balance}</h2>
          <div className="row">
            <label className="field-inline">
              {ht.yearLabel}
              <select value={year} onChange={(e) => setYear(e.target.value)}>
                {[now + 1, now, now - 1].map((y) => (
                  <option key={y} value={String(y)}>
                    {y}
                  </option>
                ))}
              </select>
            </label>
            {!self && canApprove && working && (
              <button type="button" className="btn btn-outlined" onClick={() => setApplying(true)}>
                {ht.applyOnBehalf}
              </button>
            )}
            {!self && canAdjust && working && (
              <button type="button" className="btn btn-outlined" onClick={() => setAdjusting(true)}>
                {ht.adjustBalance}
              </button>
            )}
          </div>
        </div>
        <BalanceCards types={d.types} balance={d.balance} />
      </section>
      <section className="section" aria-labelledby="leave-requests">
        <h2 id="leave-requests">{ht.tabRequests}</h2>
        <DecisionNotices decision={decision} rows={d.requests} name={(r) => ht.leaveDates(r.from, r.to)} />
        <RequestTable
          requests={d.requests}
          empty={ht.leaveEmpty}
          busy={decision.busy}
          problem={(r) => decision.failed[r.id]}
          actions={(r) => (
            <>
              {!self && canApprove && r.status === 'PENDING' && (
                <DecideButtons
                  busy={decision.busy(r.id)}
                  hold={data.refreshing}
                  onApprove={() => setChecking(r)}
                  onReject={() => decision.reject(r)}
                  approveLabel={`${ht.approve} ${ht.leaveDates(r.from, r.to)}`}
                  rejectLabel={`${ht.reject} ${ht.leaveDates(r.from, r.to)}`}
                />
              )}
              {mayCancel(r) && (
                <button type="button" className="btn btn-text" onClick={() => setCancelling(r)} aria-label={ht.cancelLeaveFor(r.from)}>
                  {ht.cancelLeave}
                </button>
              )}
            </>
          )}
        />
      </section>
      <section className="section" aria-labelledby="leave-ledger">
        <h2 id="leave-ledger">{ht.ledger}</h2>
        <LedgerList entries={d.ledger} types={d.types} />
      </section>
      {decision.dialog}
      {checking && (
        <AlsoAwayDialog
          orgId={orgId}
          request={checking}
          busy={decision.busy(checking.id)}
          onApprove={() => {
            setChecking(null);
            void decision.approve(checking);
          }}
          onReject={() => {
            setChecking(null);
            decision.reject(checking);
          }}
          onClose={() => setChecking(null)}
        />
      )}
      {applying && (
        <ApplyLeaveDialog
          orgId={orgId}
          types={typesAt(d.types, d.byBranch, employee.branchId).filter((ty) => offers(rules, ty.id))}
          balance={d.balance}
          employee={employee}
          onClose={() => setApplying(false)}
          onDone={(days, approved) => {
            setNotice(approved ? ht.leaveRecordedApproved(daysLabel(days)) : ht.leaveApplied(daysLabel(days)));
            data.reload();
          }}
        />
      )}
      {adjusting && (
        <AdjustBalanceDialog orgId={orgId} employee={employee} types={d.types.filter((ty) => ty.status === 'ACTIVE')} year={year} onClose={() => setAdjusting(false)} onDone={data.reload} />
      )}
      {cancelling && <CancelLeaveDialog orgId={orgId} request={cancelling} own={self} onClose={() => setCancelling(null)} onDone={data.reload} />}
      {assigning && (
        <AssignPolicyDialog
          orgId={orgId}
          employee={employee}
          policies={d.policies.policies}
          current={next.how === 'OWN' ? next.policy.id : null}
          onClose={() => setAssigning(false)}
          onDone={(id) => {
            setPicked(id);
            setNotice(lr.assignSaved);
          }}
        />
      )}
    </>
  );
}
