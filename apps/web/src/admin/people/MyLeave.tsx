// A staff member's own leave: balances, requests and applying (account menu → My leave).
import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { todayIST } from '../../shared/dates';
import { myEmployee } from '../../data/hr';
import { branchLeaveTypes, daysLabel, leaveBalance, listLeaveTypes, type LeaveRequest, myLedger, myRequests, typesAt } from '../../data/leave';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { ApplyLeaveDialog, BalanceCards, CancelLeaveDialog, LedgerList, RequestTable } from './leaveKit';

const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];

export function MyLeavePage() {
  const { user } = useAuth();
  const { org } = useWorkspace();
  const [year, setYear] = useState(todayIST().slice(0, 4));
  const [applying, setApplying] = useState(false);
  const [cancelling, setCancelling] = useState<LeaveRequest | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const me = useAsync(() => (org && user ? myEmployee(org.id, user.uid) : Promise.resolve(null)), [org?.id, user?.uid]);
  // Only the balance is found by the employee record; the rest start at once (`me` above shares that one read).
  const data = useAsync(async () => {
    if (!org || !user) return null;
    const [types, balance, requests, ledger, byBranch] = await Promise.all([
      listLeaveTypes(org.id),
      myEmployee(org.id, user.uid).then((e) => (e ? leaveBalance(org.id, e.id, year) : null)),
      myRequests(org.id, user.uid, year),
      myLedger(org.id, user.uid, year),
      branchLeaveTypes(org.id),
    ]);
    return { types, balance, requests, ledger, byBranch };
  }, [org?.id, user?.uid, year]);
  if (!org) return <NoOrgState />;
  const today = todayIST();
  const cancellable = (r: LeaveRequest) => r.status === 'PENDING' || (r.status === 'APPROVED' && r.from > today);
  const working = !!me.data && WORKING.includes(me.data.status);

  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <h1>{ht.navMyLeave}</h1>
          <p className="muted">{ht.myLeaveIntro}</p>
        </div>
        {working && data.data && (
          <button type="button" className="btn btn-filled" onClick={() => setApplying(true)}>
            {ht.applyLeave}
          </button>
        )}
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {me.loading ? (
        <SkeletonRows />
      ) : !me.data ? (
        <EmptyState icon="calendar" title={ht.noEmployeeRecord} message="" />
      ) : data.loading && !data.data ? (
        <SkeletonRows />
      ) : data.error || !data.data ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : (
        <>
          <section className="section" aria-labelledby="my-balance">
            <div className="page-header-row">
              <h2 id="my-balance">{ht.balance}</h2>
              <label className="field-inline">
                {ht.yearLabel}
                <select value={year} onChange={(e) => setYear(e.target.value)}>
                  {[Number(today.slice(0, 4)) + 1, Number(today.slice(0, 4)), Number(today.slice(0, 4)) - 1].map((y) => (
                    <option key={y} value={String(y)}>
                      {y}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <BalanceCards types={data.data.types} balance={data.data.balance} />
          </section>
          <section className="section" aria-labelledby="my-requests">
            <h2 id="my-requests">{ht.tabRequests}</h2>
            <RequestTable
              requests={data.data.requests}
              empty={ht.leaveEmpty}
              actions={(r) =>
                cancellable(r) && (
                  <button type="button" className="btn btn-text" onClick={() => setCancelling(r)} aria-label={ht.cancelLeaveFor(r.from)}>
                    {ht.cancelLeave}
                  </button>
                )
              }
            />
          </section>
          <section className="section" aria-labelledby="my-ledger">
            <h2 id="my-ledger">{ht.ledger}</h2>
            <LedgerList entries={data.data.ledger} types={data.data.types} />
          </section>
        </>
      )}
      {applying && data.data && (
        <ApplyLeaveDialog
          orgId={org.id}
          types={typesAt(data.data.types, data.data.byBranch, me.data?.branchId)}
          balance={data.data.balance}
          onClose={() => setApplying(false)}
          onDone={(days) => {
            setNotice(ht.leaveApplied(daysLabel(days)));
            data.reload();
          }}
        />
      )}
      {cancelling && <CancelLeaveDialog orgId={org.id} request={cancelling} own onClose={() => setCancelling(null)} onDone={data.reload} />}
    </>
  );
}
