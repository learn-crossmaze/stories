// Purchasing → Vendor bills (docs/PURCHASING.md §7): the branch's vendor bills recorded against its purchase orders:
// those to pay (the soonest due first), those due within a week or overdue, the paid ones, or all; each paid from
// here, and the list exported. Server: functions/src/purchasing/bills.ts.
import { PageTitle } from '../../shared/pageTitle';
import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { type Bill, type BillView, listBills } from '../../data/purchasing';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { pu } from '../../strings/purchasing';
import { SelectField } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { NeedBranch, Notice } from '../components/kit';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';
import { BillTable, flagText } from './bills';

const VIEWS: BillView[] = ['UNPAID', 'DUE', 'PAID', 'ALL'];

function sheetOf(branchName: string, view: BillView, bills: Bill[]) {
  return {
    baseName: exportName('vendor-bills', branchName, view.toLowerCase()),
    sheet: {
      name: pu.sheetBills,
      rows: [
        [pu.colBillNo, pu.colOrder, pu.colVendor, pu.billDate, pu.colDue, pu.colAmount, pu.billGst, pu.colStatus, pu.paidOn, pu.reference, pu.billFlagged],
        ...bills.map((b) => [
          b.billNumber,
          b.orderNumber,
          b.vendor.name,
          b.billDate,
          b.dueOn,
          inRupees(b.amountMinor),
          inRupees(b.gstMinor),
          pu.billStatus[b.status],
          b.paid?.paidOn ?? '',
          b.paid?.reference ?? '',
          b.flags.map(flagText).join(' '),
        ]),
      ],
    },
  };
}

function BranchBills({ orgId, branchId, branchName }: { orgId: string; branchId: string; branchName: string }) {
  const { claims } = useAuth();
  const [view, setView] = useState<BillView>('UNPAID');
  const [done, setDone] = useState<string | null>(null);
  const list = useAsync(() => listBills(orgId, branchId, view), [orgId, branchId, view]);
  const bills = list.data?.bills ?? [];
  return (
    <section className="section" aria-labelledby="vendor-bills">
      <div className="page-header-row">
        <h2 id="vendor-bills">{pu.bills}</h2>
        <div className="toolbar">{bills.length > 0 && <ExportMenu what={pu.navBills} build={() => sheetOf(branchName, view, bills)} />}</div>
      </div>
      {done && <Notice tone="ok">{done}</Notice>}
      <div className="toolbar">
        <SelectField label={pu.show} value={view} onChange={setView} options={VIEWS.map((v) => ({ value: v, label: pu.billViews[v] }))} />
      </div>
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !bills.length ? (
        <EmptyState icon="payments" title={pu.noBillsView} message={pu.billsIntro} />
      ) : (
        <BillTable
          orgId={orgId}
          bills={bills}
          label={pu.bills}
          canManage={can(claims, 'purchasing.manage', orgId, branchId)}
          showOrder
          onChanged={(note) => {
            setDone(note);
            list.reload();
          }}
        />
      )}
    </section>
  );
}

export function VendorBillsPage() {
  const { org, myBranches } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{pu.navBills}</PageTitle>
        <p className="muted">{pu.billsIntro}</p>
      </header>
      <NeedBranch>{(branchId) => <BranchBills key={branchId} orgId={org.id} branchId={branchId} branchName={myBranches.find((b) => b.id === branchId)?.name ?? ''} />}</NeedBranch>
    </>
  );
}
