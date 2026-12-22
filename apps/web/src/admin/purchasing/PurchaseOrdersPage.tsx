// Purchasing → Purchase orders (docs/PURCHASING.md §3–§4): those waiting for the person's decision at any branch they
// approve at, and the branch's orders (open, all, or one status) with a new one raised from here. Server:
// functions/src/purchasing/orders.ts.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { listOrders, ORDER_STATUSES, type Order, type OrderStatus, type OrderView, ordersToApprove } from '../../data/purchasing';
import { paths } from '../../paths';
import { money } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { pu } from '../../strings/purchasing';
import { SelectField } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { NeedBranch, Notice } from '../components/kit';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';
import { OrderDialog } from './OrderDialog';

export const OrderBadge = makeStatusBadge<OrderStatus>(
  { DRAFT: 'muted', PENDING: 'warn', APPROVED: 'info', SENT: 'info', PARTLY_RECEIVED: 'warn', RECEIVED: 'ok', CLOSED: 'muted', CANCELLED: 'danger' },
  pu.status,
);

/** The table of orders, each opening its page. */
export function OrderTable({ list, label, showBranch }: { list: Order[]; label: string; showBranch?: (branchId: string) => string }) {
  return (
    <TableWrap label={label}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{pu.colNumber}</th>
            {showBranch && <th scope="col">{pu.colBranch}</th>}
            <th scope="col">{pu.colDate}</th>
            <th scope="col">{pu.colVendor}</th>
            <th scope="col">{pu.colLines}</th>
            <th scope="col" className="num">
              {pu.colTotal}
            </th>
            <th scope="col">{pu.colStatus}</th>
            <th scope="col">{pu.colBy}</th>
          </tr>
        </thead>
        <tbody>
          {list.map((o) => (
            <tr key={o.orderId}>
              <td className="nowrap">
                <Link to={paths.adminPurchaseOrder(o.orderId)} aria-label={pu.open(o.number)}>
                  {o.number}
                </Link>
              </td>
              {showBranch && <td>{showBranch(o.branchId)}</td>}
              <td className="nowrap">{dayWords(o.orderDate)}</td>
              <td>{o.vendor.name}</td>
              <td>{pu.linesCount(o.lines.length)}</td>
              <td className="num">{money(o.totals.totalMinor)}</td>
              <td>
                <OrderBadge status={o.status} />
              </td>
              <td className="small">{o.createdBy.name}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function sheetOf(branchName: string, view: string, list: Order[]) {
  return {
    baseName: exportName('purchase-orders', branchName, view.toLowerCase()),
    sheet: {
      name: pu.sheetOrders,
      rows: [
        [pu.colNumber, pu.colDate, pu.colVendor, pu.colLines, pu.colTotal, pu.colStatus, pu.colBy],
        ...list.map((o) => [o.number, o.orderDate, o.vendor.name, o.lines.length, inRupees(o.totals.totalMinor), pu.status[o.status], o.createdBy.name]),
      ],
    },
  };
}

const VIEWS: OrderView[] = ['OPEN', 'ALL', ...ORDER_STATUSES];

function BranchOrders({ orgId, branchId, branchName }: { orgId: string; branchId: string; branchName: string }) {
  const { claims } = useAuth();
  const navigate = useNavigate();
  const [view, setView] = useState<OrderView>('OPEN');
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const list = useAsync(() => listOrders(orgId, branchId, view), [orgId, branchId, view]);
  const mayRaise = can(claims, 'purchasing.manage', orgId, branchId);
  const rows = list.data ?? [];
  return (
    <section className="section" aria-labelledby="branch-orders">
      <div className="page-header-row">
        <h2 id="branch-orders">{pu.ordersLabel}</h2>
        <div className="toolbar">
          {rows.length > 0 && <ExportMenu what={pu.exportList} build={() => sheetOf(branchName, view, rows)} />}
          {mayRaise && (
            <button type="button" className="btn btn-filled" onClick={() => setAdding(true)}>
              <Icon name="plus" /> {pu.newOrder}
            </button>
          )}
        </div>
      </div>
      {done && <Notice tone="ok">{done}</Notice>}
      <div className="toolbar">
        <SelectField label={pu.show} value={view} onChange={setView} options={VIEWS.map((v) => ({ value: v, label: pu.views[v] }))} />
      </div>
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !rows.length ? (
        view === 'OPEN' ? (
          <EmptyState icon="parcel" title={pu.noOrders} message={pu.noOrdersHint} />
        ) : (
          <p className="muted">{pu.emptyView}</p>
        )
      ) : (
        <OrderTable list={rows} label={pu.ordersLabel} />
      )}
      {adding && (
        <OrderDialog
          orgId={orgId}
          branchId={branchId}
          onClose={() => setAdding(false)}
          onSaved={(r) => {
            setDone(r.status === 'DRAFT' ? pu.saved(r.number) : pu.submitted(r.number, r.status === 'APPROVED'));
            list.reload();
            navigate(paths.adminPurchaseOrder(r.orderId));
          }}
        />
      )}
    </section>
  );
}

/** Waiting for the person's decision, at every branch they approve at (never their own). */
function ToApprove({ orgId }: { orgId: string }) {
  const { branches } = useWorkspace();
  const list = useAsync(() => ordersToApprove(orgId), [orgId]);
  const nameOf = (id: string) => branches.find((b) => b.id === id)?.name ?? id;
  return (
    <section className="section" aria-labelledby="orders-to-approve">
      <h2 id="orders-to-approve">{pu.toApprove}</h2>
      <p className="muted">{pu.toApproveHint}</p>
      {list.loading && !list.data ? (
        <SkeletonRows rows={2} />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !list.data?.length ? (
        <p className="muted">{pu.noneToApprove}</p>
      ) : (
        <OrderTable list={list.data} label={pu.toApprove} showBranch={nameOf} />
      )}
    </section>
  );
}

export function PurchaseOrdersPage() {
  const { org, myBranches } = useWorkspace();
  const { claims } = useAuth();
  if (!org) return <NoOrgState />;
  const approves = can(claims, 'purchasing.approve', org.id);
  return (
    <>
      <header className="page-header">
        <PageTitle>{pu.navOrders}</PageTitle>
        <p className="muted">{pu.ordersIntro}</p>
      </header>
      {approves && <ToApprove orgId={org.id} />}
      <NeedBranch>{(branchId) => <BranchOrders key={branchId} orgId={org.id} branchId={branchId} branchName={myBranches.find((b) => b.id === branchId)?.name ?? ''} />}</NeedBranch>
    </>
  );
}
