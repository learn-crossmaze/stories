// A staff member's own leave: balances, requests and applying (account menu → My leave).
import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { monthIST, todayIST } from '../../shared/dates';
import { myEmployee } from '../../data/hr';
import {
  branchLeaveTypes,
  cancelCompOff,
  cancelShortLeave,
  type CompOff,
  daysLabel,
  leaveBalance,
  listLeaveTypes,
  listPolicies,
  type LeaveRequest,
  myCompOffs,
  myLedger,
  myRequests,
  myShortLeaves,
  offers,
  policyOf,
  rulesIn,
  type ShortLeave,
  typesAt,
} from '../../data/leave';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { lr } from '../../strings/leaveRules';
import { FormError, useAction } from '../components/Dialog';
import { confirmAsk } from '../../shared/Ask';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { ApplyLeaveDialog, BalanceCards, CancelLeaveDialog, LedgerList, RequestTable } from './leaveKit';
import { CompOffDialog, CompOffTable, ShortLeaveDialog, ShortLeaveTable } from './leaveRulesKit';

const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];

export function MyLeavePage() {
  const { user } = useAuth();
  const { org } = useWorkspace();
  const [year, setYear] = useState(todayIST().slice(0, 4));
  const [applying, setApplying] = useState(false);
  const [cancelling, setCancelling] = useState<LeaveRequest | null>(null);
  const [askingShort, setAskingShort] = useState(false);
  const [askingCompOff, setAskingCompOff] = useState(false);
  const action = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  const me = useAsync(() => (org && user ? myEmployee(org.id, user.uid) : Promise.resolve(null)), [org?.id, user?.uid]);
  // Only the balance is found by the employee record; the rest start at once (`me` above shares that one read).
  const data = useAsync(async () => {
    if (!org || !user) return null;
    const [types, balance, requests, ledger, byBranch, policies, shorts, compOffs] = await Promise.all([
      listLeaveTypes(org.id),
      myEmployee(org.id, user.uid).then((e) => (e ? leaveBalance(org.id, e.id, year) : null)),
      myRequests(org.id, user.uid, year),
      myLedger(org.id, user.uid, year),
      branchLeaveTypes(org.id),
      listPolicies(org.id),
      myShortLeaves(org.id, user.uid),
      myCompOffs(org.id, user.uid),
    ]);
    return { types, balance, requests, ledger, byBranch, policies, shorts, compOffs };
  }, [org?.id, user?.uid, year]);
  if (!org) return <NoOrgState />;
  const cancelShort = async (r: ShortLeave) => {
    if (!(await confirmAsk({ title: lr.cancelShortTitle(r.date), message: lr.shortLine(r.date, r.from, r.minutes), confirmLabel: lr.cancelShort, danger: true }))) return;
    await action.run(async () => {
      await cancelShortLeave(org.id, r.id);
      data.reload();
    }, r.id);
  };
  const withdrawCompOff = async (r: CompOff) => {
    if (!(await confirmAsk({ title: lr.withdrawTitle(r.date), message: lr.compOffLine(r.date, r.dayOff, r.days), confirmLabel: lr.withdrawCompOff, danger: true }))) return;
    await action.run(async () => {
      await cancelCompOff(org.id, r.id);
      data.reload();
    }, r.id);
  };
  const today = todayIST();
  const cancellable = (r: LeaveRequest) => r.status === 'PENDING' || (r.status === 'APPROVED' && r.from > today);
  const working = !!me.data && WORKING.includes(me.data.status);
  // Today's rules of one's own policy: which leave types, short leave and comp-off it offers (D60).
  const rules = me.data && data.data ? rulesIn(policyOf(data.data.policies, me.data, monthIST()).policy, monthIST()) : null;

  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <PageTitle>{ht.navMyLeave}</PageTitle>
          <p className="muted">{ht.myLeaveIntro}</p>
        </div>
        {working && data.data && (
          <div className="row">
            {!!rules?.shortLeave && (
              <button type="button" className="btn btn-outlined" onClick={() => setAskingShort(true)}>
                {lr.askShort}
              </button>
            )}
            {!!rules?.compOffDays && (
              <button type="button" className="btn btn-outlined" onClick={() => setAskingCompOff(true)}>
                {lr.askCompOff}
              </button>
            )}
            <button type="button" className="btn btn-filled" onClick={() => setApplying(true)}>
              {ht.applyLeave}
            </button>
          </div>
        )}
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={action.error} />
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
          {(!!rules?.shortLeave || data.data.shorts.length > 0) && (
            <section className="section" aria-labelledby="my-short">
              <h2 id="my-short">{lr.shortLeave}</h2>
              <ShortLeaveTable
                rows={data.data.shorts}
                empty={lr.shortEmpty}
                actions={(r) =>
                  (r.status === 'PENDING' || (r.status === 'APPROVED' && r.date > today)) && (
                    <button type="button" className="btn btn-text" disabled={action.busy} onClick={() => void cancelShort(r)} aria-label={lr.cancelShortTitle(r.date)}>
                      {lr.cancelShort}
                    </button>
                  )
                }
              />
            </section>
          )}
          {(!!rules?.compOffDays || data.data.compOffs.length > 0) && (
            <section className="section" aria-labelledby="my-compoff">
              <h2 id="my-compoff">{lr.compOff}</h2>
              <CompOffTable
                rows={data.data.compOffs}
                empty={lr.compOffEmpty}
                actions={(r) =>
                  r.status === 'PENDING' && (
                    <button type="button" className="btn btn-text" disabled={action.busy} onClick={() => void withdrawCompOff(r)} aria-label={lr.withdrawTitle(r.date)}>
                      {lr.withdrawCompOff}
                    </button>
                  )
                }
              />
            </section>
          )}
          <section className="section" aria-labelledby="my-ledger">
            <h2 id="my-ledger">{ht.ledger}</h2>
            <LedgerList entries={data.data.ledger} types={data.data.types} />
          </section>
        </>
      )}
      {applying && data.data && (
        <ApplyLeaveDialog
          orgId={org.id}
          types={typesAt(data.data.types, data.data.byBranch, me.data?.branchId).filter((ty) => !rules || offers(rules, ty.id))}
          balance={data.data.balance}
          onClose={() => setApplying(false)}
          onDone={(days) => {
            setNotice(ht.leaveApplied(daysLabel(days)));
            data.reload();
          }}
        />
      )}
      {cancelling && <CancelLeaveDialog orgId={org.id} request={cancelling} own onClose={() => setCancelling(null)} onDone={data.reload} />}
      {askingShort && rules?.shortLeave && (
        <ShortLeaveDialog
          orgId={org.id}
          rules={rules.shortLeave}
          onClose={() => setAskingShort(false)}
          onDone={() => {
            setNotice(lr.shortDone);
            data.reload();
          }}
        />
      )}
      {askingCompOff && (
        <CompOffDialog
          orgId={org.id}
          onClose={() => setAskingCompOff(false)}
          onDone={(m) => {
            setNotice(m);
            data.reload();
          }}
        />
      )}
    </>
  );
}
