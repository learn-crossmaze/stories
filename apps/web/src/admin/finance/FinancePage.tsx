// Finance → Purchases & payments (docs/EXPENSES.md, docs/PURCHASING.md): one page for buying and paying at a branch,
// as LITMUS lays it out: what waits for the person's approval on top, then tabs for the purchase orders, the bills (with
// an order or without), the payments made, the vendors and the settings, all narrowed by one vendor filter. The tab and
// the vendor are in the address (`?tab=bills&vendor=…`), so a link or the back button opens the same view. Each tab
// shows only where its module is on and the person may use it; the server checks again.
import { type ReactNode, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { expenseForm } from '../../data/expenses';
import { listVendors } from '../../data/purchasing';
import { NoOrgState } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { PageTitle } from '../../shared/pageTitle';
import { fi } from '../../strings/finance';
import { SelectField } from '../components/Dialog';
import { BranchOrAll, OneBranchPart, TabPanel, Tabs } from '../components/kit';
import { ExpensesToApprove } from '../expenses/ExpensesPage';
import { BranchOrders, OrdersToApprove } from '../purchasing/PurchaseOrdersPage';
import { VendorBillsList } from '../purchasing/VendorBillsPage';
import { VendorsTab } from '../purchasing/VendorsPage';
import { useWorkspace } from '../Workspace';
import { BillsTab } from './BillsTab';
import { PaymentsTab } from './PaymentsTab';
import { SettingsTab } from './SettingsTab';

export const FINANCE_TABS = ['orders', 'bills', 'payments', 'vendors', 'settings'] as const;
export type FinanceTab = (typeof FINANCE_TABS)[number];

/** The vendors to filter by: the whole list for those who see purchasing, else those offered on a bill. */
function useVendorChoices(orgId: string, branchId: string | null, fromList: boolean, fromForm: boolean) {
  return useAsync(async () => {
    if (fromList) return (await listVendors(orgId)).vendors.map((v) => ({ value: v.vendorId, label: v.name }));
    if (fromForm && branchId) return (await expenseForm(orgId, branchId)).vendors.map((v) => ({ value: v.vendorId, label: v.name }));
    return [];
  }, [orgId, branchId, fromList, fromForm]);
}

/**
 * One branch's buying and paying, or (`branchId` null, "All branches", D181): what waits for approval, every branch's
 * orders with their branch, the vendors and the settings. Bills and payments stay one branch's (each branch has its own
 * mix of modules and its own payers): their tabs ask for a branch.
 */
function BranchFinance({ orgId, branchId }: { orgId: string; branchId: string | null }) {
  const { claims } = useAuth();
  const { branchName, moduleState } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const at = (p: Parameters<typeof can>[1]) => can(claims, p, orgId, branchId ?? '*');
  const expensesOn = moduleState('expenses') === 'ON';
  const purchasingOn = moduleState('purchasing') === 'ON';
  const seesPurchasing = purchasingOn && at('purchasing.view');
  const shown: Record<FinanceTab, boolean> = {
    orders: purchasingOn && (at('purchasing.view') || at('purchasing.raise')),
    bills: (expensesOn && (at('expenses.submit') || at('expenses.approve') || at('expenses.pay'))) || seesPurchasing,
    // Payments and the company's accounts serve both kinds of bill, so either module keeps them (D111).
    payments: (expensesOn || purchasingOn) && (at('expenses.pay') || at('expenses.approve')),
    vendors: purchasingOn && can(claims, 'purchasing.view', orgId),
    settings: (expensesOn || purchasingOn) && (can(claims, 'config.manage', orgId) || at('expenses.pay')),
  };
  const tabs = FINANCE_TABS.filter((t) => shown[t]);
  const asked = params.get('tab') as FinanceTab | null;
  const tab: FinanceTab | undefined = asked && tabs.includes(asked) ? asked : tabs[0];
  const vendorId = params.get('vendor') || null;
  const choices = useVendorChoices(orgId, branchId, purchasingOn && can(claims, 'purchasing.view', orgId), expensesOn && at('expenses.submit'));
  const set = (key: 'tab' | 'vendor', value: string) =>
    setParams(
      (p) => {
        if (value) p.set(key, value);
        else p.delete(key);
        // Each tab starts on its own default view.
        if (key === 'tab') p.delete('show');
        return p;
      },
      { replace: key === 'vendor' },
    );
  const approvesOrders = purchasingOn && can(claims, 'purchasing.approve', orgId);
  const approvesBills = expensesOn && can(claims, 'expenses.approve', orgId);
  const name = branchId ? branchName(branchId) : '';
  if (!tab) return <p className="muted">{fi.moduleOff}</p>;
  const panel: Record<FinanceTab, () => ReactNode> = {
    orders: () => <BranchOrders orgId={orgId} branchId={branchId} branchName={name} vendorId={vendorId} />,
    bills: () =>
      !branchId ? (
        <OneBranchPart what={fi.billsWhat} />
      ) : expensesOn ? (
        <BillsTab orgId={orgId} branchId={branchId} branchName={name} vendorId={vendorId} />
      ) : (
        <VendorBillsList orgId={orgId} branchId={branchId} branchName={name} vendorId={vendorId} />
      ),
    payments: () => (branchId ? <PaymentsTab orgId={orgId} branchId={branchId} branchName={name} vendorId={vendorId} /> : <OneBranchPart what={fi.paymentsWhat} />),
    vendors: () => <VendorsTab orgId={orgId} vendorId={vendorId} />,
    settings: () => <SettingsTab orgId={orgId} keepsSettings={can(claims, 'config.manage', orgId)} />,
  };
  return (
    <>
      {(approvesOrders || approvesBills) && (
        <section className="section" aria-labelledby="finance-to-approve">
          <h2 id="finance-to-approve">{fi.toApprove}</h2>
          <p className="muted small">{fi.toApproveHint}</p>
          {approvesOrders && <OrdersToApprove orgId={orgId} />}
          {approvesBills && <ExpensesToApprove orgId={orgId} />}
        </section>
      )}
      {(choices.data?.length ?? 0) > 0 && (
        <div className="toolbar">
          <SelectField label={fi.vendorFilter} value={vendorId ?? ''} onChange={(v) => set('vendor', v)} options={[{ value: '', label: fi.allVendors }, ...(choices.data ?? [])]} />
        </div>
      )}
      <Tabs idBase="finance" label={fi.tabsLabel} tabs={tabs.map((t) => ({ value: t, label: fi.tabs[t] }))} value={tab} onChange={(t) => set('tab', t)} />
      <TabPanel idBase="finance" value={tab}>
        {/* Keyed by the branch, so a tab's own filters start afresh at another branch. */}
        <div key={branchId ?? '*'}>{panel[tab]()}</div>
      </TabPanel>
    </>
  );
}

export function FinancePage() {
  const { org, myBranches, branch, setBranchId } = useWorkspace();
  const [params] = useSearchParams();
  const askedBranch = params.get('branch');
  // The morning reminder of bills due names its branch: work there, if the person works there. Once per link, so
  // choosing another branch in the top bar afterwards isn't undone.
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (!askedBranch || followed.current === askedBranch || !myBranches.some((b) => b.id === askedBranch)) return;
    followed.current = askedBranch;
    if (askedBranch !== branch?.id) setBranchId(askedBranch);
  }, [askedBranch, branch?.id, myBranches, setBranchId]);
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{fi.title}</PageTitle>
        <p className="muted">{fi.intro}</p>
      </header>
      <BranchOrAll>{(branchId) => <BranchFinance orgId={org.id} branchId={branchId} />}</BranchOrAll>
    </>
  );
}
