// People → Leave: requests to decide, who is away, and balances with accrual.
import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { monthIST, todayIST } from '../../shared/dates';
import { type Employee, listEmployees } from '../../data/hr';
import {
  accrueLeave,
  approvedLeaveIn,
  approvedShortLeaves,
  available,
  balancesFor,
  cancelShortLeave,
  type CompOff,
  compOffsIn,
  daysLabel,
  decideCompOff,
  decideShortLeave,
  listLeaveTypes,
  type LeaveRequest,
  type LeaveType,
  pendingLeave,
  pendingShortLeaves,
  type ShortLeave,
} from '../../data/leave';
import type { Permission } from '../../generated/rbac';
import { paths } from '../../paths';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { type AsyncState, useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { lr } from '../../strings/leaveRules';
import { ConfirmWithReason, Dialog, DialogActions, FormError, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice, TabPanel, Tabs } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { DecideButtons, DecisionNotices, useHidden, useTicks } from './decisions';
import { AlsoAwayDialog, ApproveManyDialog } from './AlsoAway';
import { AdjustBalanceDialog, ApplyLeaveDialog, CancelLeaveDialog, RequestTable, useLeaveDecision } from './leaveKit';
import { CompOffTable, ShortLeaveTable } from './leaveRulesKit';
import { LineChip } from './LineChip';
import { myTurn } from '../../data/resignations';

type Tab = 'requests' | 'short' | 'compOff' | 'away' | 'balances';
const TAB_LINKS: Record<string, Tab> = { short: 'short', compoff: 'compOff' };
type Scope = string[] | 'ALL';
const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];

/** A permission for an employee's branch (head-office staff need it org-wide). */
function usePermFor(orgId: string, scope: Scope) {
  const { claims } = useAuth();
  return (p: Permission, branchId: string | null) => (branchId ? can(claims, p, orgId, branchId) : can(claims, p, orgId) && scope === 'ALL');
}

type PendingList = AsyncState<LeaveRequest[]>;

/** Leave waiting for a decision. The page owns the list (it also counts it for the tab) and the decisions. */
function RequestsView({ orgId, scope, list, rows, decision }: { orgId: string; scope: Scope; list: PendingList; rows: LeaveRequest[]; decision: ReturnType<typeof useLeaveDecision> }) {
  const { claims, user } = useAuth();
  const { branchName } = useWorkspace();
  const permFor = usePermFor(orgId, scope);
  // A convenience only: the server decides who may approve what (never your own leave).
  const mayDecide = (r: LeaveRequest) => r.employeeUid !== user?.uid && permFor('leave.approve', r.branchId) && myTurn(r.line, user?.uid, claims.sa);
  const ticks = useTicks(rows.filter(mayDecide));
  // Approving goes through who else is away (D44): one request's list, or each chosen one's busiest day.
  const [checking, setChecking] = useState<LeaveRequest | null>(null);
  const [approvingMany, setApprovingMany] = useState<LeaveRequest[] | null>(null);
  if (list.loading) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  const sending = ticks.chosen.length > 0 && ticks.chosen.every((r) => decision.busy(r.id));
  return (
    <>
      {list.error && <Notice tone="error">{list.error}</Notice>}
      <DecisionNotices decision={decision} rows={rows} name={(r) => `${r.employeeName}, ${ht.leaveDates(r.from, r.to)}`} />
      {!rows.length ? (
        <EmptyState icon="check" title={ht.pendingLeaveEmpty} message="" />
      ) : (
        <>
          {rows.some(mayDecide) && (
            <div className="toolbar">
              <button type="button" className="btn btn-filled" disabled={!ticks.chosen.length || sending} onClick={() => setApprovingMany(ticks.chosen)}>
                {sending ? t.saving : ht.approveSelected(ticks.chosen.length)}
              </button>
            </div>
          )}
          <RequestTable
            requests={rows}
            empty={ht.pendingLeaveEmpty}
            who={(r) => (r.branchId ? branchName(r.branchId) : ht.headOffice)}
            select={rows.some(mayDecide) ? { can: mayDecide, ...ticks } : undefined}
            busy={decision.busy}
            problem={(r) => decision.failed[r.id]}
            actions={(r) => (
              <>
                <LineChip line={r.line} />
                {mayDecide(r) && (
                  <DecideButtons
                    busy={decision.busy(r.id)}
                    onApprove={() => setChecking(r)}
                    onReject={() => decision.reject(r)}
                    approveLabel={ht.approveLeave(r.employeeName)}
                    rejectLabel={ht.rejectLeave(r.employeeName)}
                  />
                )}
              </>
            )}
          />
        </>
      )}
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
      {approvingMany && (
        <ApproveManyDialog
          orgId={orgId}
          requests={approvingMany}
          onApprove={() => {
            setApprovingMany(null);
            void decision.approveMany(approvingMany);
          }}
          onClose={() => setApprovingMany(null)}
        />
      )}
      {decision.dialog}
    </>
  );
}

/** Short leave waiting for a decision (docs/HRMS.md §9, D62). Never one's own: the server refuses it too. */
/**
 * Short leave waiting for a decision, and the approved short leave of this month on (HR cancels either with a reason,
 * leave-shortCancel; docs/HRMS.md §9).
 */
function ShortView({ orgId, scope }: { orgId: string; scope: Scope }) {
  const { claims, user } = useAuth();
  const { branchName } = useWorkspace();
  const permFor = usePermFor(orgId, scope);
  const list = useAsync(async () => {
    const [waiting, approved] = await Promise.all([pendingShortLeaves(orgId, scope), approvedShortLeaves(orgId, scope, `${monthIST()}-01`)]);
    return { waiting, approved };
  }, [orgId, JSON.stringify(scope)]);
  const action = useAction();
  const [rejecting, setRejecting] = useState<ShortLeave | null>(null);
  const [cancelling, setCancelling] = useState<ShortLeave | null>(null);
  const mayDecide = (r: ShortLeave) => r.employeeUid !== user?.uid && permFor('leave.approve', r.branchId) && myTurn(r.line, user?.uid, claims.sa);
  const mayCancel = (r: ShortLeave) => r.employeeUid !== user?.uid && permFor('leave.adjust', r.branchId);
  const who = (r: ShortLeave) => `${r.employeeName} · ${r.branchId ? branchName(r.branchId) : ht.headOffice}`;
  const cancelButton = (r: ShortLeave) =>
    mayCancel(r) && (
      <button type="button" className="btn btn-text" disabled={action.busy} onClick={() => setCancelling(r)} aria-label={lr.cancelShortOf(r.employeeName, r.date)}>
        {lr.cancelShort}
      </button>
    );
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error || !list.data) return <ErrorState message={list.error ?? t.errorGeneric} onRetry={list.reload} />;
  return (
    <>
      <FormError error={action.error} />
      <ShortLeaveTable
        rows={list.data.waiting}
        empty={lr.shortWaitingEmpty}
        who={who}
        actions={(r) => (
          <>
            <LineChip line={r.line} />
            {mayDecide(r) && (
              <DecideButtons
                busy={action.pending === r.id}
                hold={action.busy}
                onApprove={() =>
                  void action.run(async () => {
                    await decideShortLeave(orgId, r.id, 'APPROVE');
                    list.reload();
                  }, r.id)
                }
                onReject={() => setRejecting(r)}
                approveLabel={lr.approveShort(r.employeeName)}
                rejectLabel={lr.rejectShort(r.employeeName)}
              />
            )}
            {cancelButton(r)}
          </>
        )}
      />
      <h2>{lr.shortApproved}</h2>
      <ShortLeaveTable rows={list.data.approved} empty={lr.shortApprovedEmpty} who={who} actions={cancelButton} />
      {rejecting && (
        <ConfirmWithReason
          title={lr.rejectShortTitle(rejecting.employeeName)}
          body={lr.rejectBody}
          confirmLabel={lr.reject}
          onConfirm={async (note) => {
            await decideShortLeave(orgId, rejecting.id, 'REJECT', note);
            setRejecting(null);
            list.reload();
          }}
          onClose={() => setRejecting(null)}
        />
      )}
      {cancelling && (
        <ConfirmWithReason
          title={lr.cancelShortOf(cancelling.employeeName, cancelling.date)}
          body={lr.cancelShortBody}
          confirmLabel={lr.cancelShortConfirm}
          onConfirm={async (note) => {
            await cancelShortLeave(orgId, cancelling.id, note);
            setCancelling(null);
            list.reload();
          }}
          onClose={() => setCancelling(null)}
        />
      )}
    </>
  );
}

/** Comp-offs waiting for a decision, and the approved ones still to use with their expiry (D63). */
function CompOffView({ orgId, scope }: { orgId: string; scope: Scope }) {
  const { claims, user } = useAuth();
  const { branchName } = useWorkspace();
  const permFor = usePermFor(orgId, scope);
  const list = useAsync(async () => {
    const [waiting, given] = await Promise.all([compOffsIn(orgId, 'PENDING', scope), compOffsIn(orgId, 'APPROVED', scope)]);
    return { waiting, given };
  }, [orgId, JSON.stringify(scope)]);
  const action = useAction();
  const [rejecting, setRejecting] = useState<CompOff | null>(null);
  const mayDecide = (r: CompOff) => r.employeeUid !== user?.uid && permFor('leave.approve', r.branchId) && myTurn(r.line, user?.uid, claims.sa);
  const who = (r: CompOff) => `${r.employeeName} · ${r.branchId ? branchName(r.branchId) : ht.headOffice}`;
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error || !list.data) return <ErrorState message={list.error ?? t.errorGeneric} onRetry={list.reload} />;
  return (
    <>
      <FormError error={action.error} />
      <CompOffTable
        rows={list.data.waiting}
        empty={lr.compOffWaitingEmpty}
        who={who}
        actions={(r) => (
          <>
            <LineChip line={r.line} />
            {mayDecide(r) && (
              <DecideButtons
                busy={action.pending === r.id}
                hold={action.busy}
                onApprove={() =>
                  void action.run(async () => {
                    await decideCompOff(orgId, r.id, 'APPROVE');
                    list.reload();
                  }, r.id)
                }
                onReject={() => setRejecting(r)}
                approveLabel={lr.approveCompOff(r.employeeName)}
                rejectLabel={lr.rejectCompOff(r.employeeName)}
              />
            )}
          </>
        )}
      />
      <h2>{lr.compOffGiven}</h2>
      <CompOffTable rows={list.data.given} empty={lr.compOffDaysEmpty} who={who} />
      {rejecting && (
        <ConfirmWithReason
          title={lr.rejectCompOffTitle(rejecting.employeeName)}
          body={lr.rejectBody}
          confirmLabel={lr.reject}
          onConfirm={async (note) => {
            await decideCompOff(orgId, rejecting.id, 'REJECT', note);
            setRejecting(null);
            list.reload();
          }}
          onClose={() => setRejecting(null)}
        />
      )}
    </>
  );
}

function AwayView({ orgId, scope }: { orgId: string; scope: Scope }) {
  const { user } = useAuth();
  const { branchName } = useWorkspace();
  const permFor = usePermFor(orgId, scope);
  const [month, setMonth] = useState(monthIST());
  const list = useAsync(() => approvedLeaveIn(orgId, month, scope), [orgId, month, JSON.stringify(scope)]);
  const [cancelling, setCancelling] = useState<LeaveRequest | null>(null);
  const today = todayIST();
  const away = list.data?.filter((r) => r.dates.includes(today)) ?? [];
  return (
    <>
      <div className="toolbar">
        <label className="field-inline">
          {ht.monthLabel}
          <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
      </div>
      {month === monthIST() && away.length > 0 && (
        <p>
          <strong>{ht.onLeaveToday}:</strong> {away.map((r) => r.employeeName).join(', ')}
        </p>
      )}
      {list.loading ? (
        <SkeletonRows />
      ) : list.error ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : (
        <RequestTable
          requests={list.data ?? []}
          empty={ht.awayEmpty}
          who={(r) => (r.branchId ? branchName(r.branchId) : ht.headOffice)}
          actions={(r) =>
            r.employeeUid !== user?.uid &&
            permFor('leave.adjust', r.branchId) && (
              <button type="button" className="btn btn-text" onClick={() => setCancelling(r)} aria-label={`${ht.cancelLeaveFor(r.from)} · ${r.employeeName}`}>
                {ht.cancelLeave}
              </button>
            )
          }
        />
      )}
      {cancelling && <CancelLeaveDialog orgId={orgId} request={cancelling} own={false} onClose={() => setCancelling(null)} onDone={list.reload} />}
    </>
  );
}

function AccrualDialog({ orgId, onClose, onDone }: { orgId: string; onClose: () => void; onDone: (message: string) => void }) {
  const [month, setMonth] = useState(monthIST());
  const { busy, error, submit } = useSubmit(async () => {
    const res = await accrueLeave(orgId, month);
    onDone(ht.accrualDone(res.employees, res.days));
    onClose();
  });
  return (
    <Dialog title={ht.accrualTitle} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <p className="muted">{ht.accrualBody}</p>
        <TextField label={ht.monthLabel} type="month" value={month} onChange={setMonth} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ht.runAccrual} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

function BalancesView({ orgId, scope, onRecorded }: { orgId: string; scope: Scope; onRecorded: () => void }) {
  const { claims, user } = useAuth();
  const permFor = usePermFor(orgId, scope);
  const [year, setYear] = useState(todayIST().slice(0, 4));
  const data = useAsync(async () => {
    const [people, balances, types] = await Promise.all([listEmployees(orgId, scope), balancesFor(orgId, year, scope), listLeaveTypes(orgId)]);
    return { people: people.filter((p) => WORKING.includes(p.status)), balances: new Map(balances.map((b) => [b.employeeId, b])), types };
  }, [orgId, year, JSON.stringify(scope)]);
  const [accruing, setAccruing] = useState(false);
  const [adjusting, setAdjusting] = useState<Employee | null>(null);
  const [recording, setRecording] = useState<Employee | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canAccrue = can(claims, 'leave.adjust', orgId) && scope === 'ALL';
  const now = Number(todayIST().slice(0, 4));
  const columns: LeaveType[] = data.data?.types.filter((ty) => ty.status === 'ACTIVE' && !ty.unlimited) ?? [];

  return (
    <>
      <div className="toolbar">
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
        {canAccrue && (
          <button type="button" className="btn btn-outlined" onClick={() => setAccruing(true)}>
            {ht.runAccrual}
          </button>
        )}
      </div>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {data.loading && !data.data ? (
        <SkeletonRows />
      ) : data.error || !data.data ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : !data.data.people.length ? (
        <EmptyState icon="people" title={ht.noEmployeesHere} message="" />
      ) : (
        <>
          {data.data.balances.size === 0 && <p className="muted">{ht.noBalances(year)}</p>}
          <TableWrap>
            <table className="table compact">
              <thead>
                <tr>
                  <th scope="col">{ht.colName}</th>
                  {columns.map((ty) => (
                    <th key={ty.id} scope="col" className="num">
                      <abbr title={ty.name}>{ty.code}</abbr>
                    </th>
                  ))}
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.data.people.map((e) => {
                  const b = data.data!.balances.get(e.id);
                  const self = e.uid === user?.uid;
                  return (
                    <tr key={e.id}>
                      <td>
                        <Link to={paths.adminEmployee(e.id)}>{e.fullName}</Link>
                      </td>
                      {columns.map((ty) => (
                        <td key={ty.id} className="num">
                          {available(b?.types[ty.id])}
                          {!!b?.types[ty.id]?.pending && <div className="muted small">{daysLabel(b.types[ty.id].pending!)} waiting</div>}
                        </td>
                      ))}
                      <td className="cell-actions">
                        {!self && permFor('leave.approve', e.branchId) && (
                          <button type="button" className="btn btn-text" onClick={() => setRecording(e)} aria-label={ht.applyLeaveLabel(e.fullName)}>
                            {ht.applyOnBehalf}
                          </button>
                        )}
                        {!self && permFor('leave.adjust', e.branchId) && (
                          <button type="button" className="btn btn-text" onClick={() => setAdjusting(e)} aria-label={ht.adjustBalanceLabel(e.fullName)}>
                            {ht.adjustBalance}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        </>
      )}
      {accruing && <AccrualDialog orgId={orgId} onClose={() => setAccruing(false)} onDone={(m) => (setNotice(m), data.reload())} />}
      {adjusting && data.data && (
        <AdjustBalanceDialog orgId={orgId} employee={adjusting} types={data.data.types.filter((ty) => ty.status === 'ACTIVE')} year={year} onClose={() => setAdjusting(null)} onDone={data.reload} />
      )}
      {recording && data.data && (
        <ApplyLeaveDialog
          orgId={orgId}
          types={data.data.types}
          balance={data.data.balances.get(recording.id) ?? null}
          employee={recording}
          onClose={() => setRecording(null)}
          onDone={(days, approved) => {
            setNotice(approved ? ht.leaveRecordedApproved(daysLabel(days)) : ht.leaveApplied(daysLabel(days)));
            data.reload();
            // Recorded without approval: one more request waits under Requests.
            if (!approved) onRecorded();
          }}
        />
      )}
    </>
  );
}

export function LeavePage() {
  const { claims, user } = useAuth();
  const { org } = useWorkspace();
  const scope = org ? branchScope(claims, org.id) : 'ALL';
  // Notices of a request waiting with its manager link to its tab (`?tab=short`, `?tab=compoff`).
  const [search] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => TAB_LINKS[search.get('tab') ?? ''] ?? 'requests');
  const tabsId = useId();
  // One read of what waits, for the tab's count and for the Requests tab.
  const list = useAsync(() => (org ? pendingLeave(org.id, scope) : Promise.resolve([])), [org?.id, JSON.stringify(scope)]);
  // A decided request leaves the list at once; the list is read again once nothing is on its way.
  const { shown, hide } = useHidden(list.data);
  const decision = useLeaveDecision(org?.id ?? '', (r) => hide(r.id), list.reload);
  if (!org) return <NoOrgState />;
  const pick = (next: Tab) => {
    // Coming back to the requests: someone may have applied meanwhile.
    if (next === 'requests' && tab !== 'requests' && !decision.working) list.reload();
    setTab(next);
  };
  return (
    <>
      <header className="page-header">
        <h1>{ht.navLeave}</h1>
        <p className="muted">{ht.leaveIntro}</p>
      </header>
      <Tabs
        idBase={tabsId}
        value={tab}
        onChange={pick}
        tabs={[
          { value: 'requests' as const, label: ht.tabRequests, count: list.loading ? undefined : shown?.filter((r) => r.employeeUid !== user?.uid).length },
          { value: 'short' as const, label: lr.tabShort },
          { value: 'compOff' as const, label: lr.tabCompOff },
          { value: 'away' as const, label: ht.tabAway },
          { value: 'balances' as const, label: ht.tabBalances },
        ]}
      />
      <TabPanel idBase={tabsId} value={tab}>
        {tab === 'requests' && <RequestsView orgId={org.id} scope={scope} list={list} rows={shown ?? []} decision={decision} />}
        {tab === 'short' && <ShortView orgId={org.id} scope={scope} />}
        {tab === 'compOff' && <CompOffView orgId={org.id} scope={scope} />}
        {tab === 'away' && <AwayView orgId={org.id} scope={scope} />}
        {tab === 'balances' && <BalancesView orgId={org.id} scope={scope} onRecorded={list.reload} />}
      </TabPanel>
    </>
  );
}
