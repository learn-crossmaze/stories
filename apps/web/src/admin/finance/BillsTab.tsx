// Purchases & payments → Bills (docs/EXPENSES.md §4): one list of a branch's bills, those without an order (a vendor
// on the list or a one-off payee) and vendors' bills against purchase orders, with one status (To pay, Part paid,
// Paid), what is still owed and when it is due; paid from here in full or in parts. Someone who only adds bills sees
// their own ("My bills"). Server: functions/src/expenses/register.ts.
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { listExpenses } from '../../data/expenses';
import { BILL_VIEWS, type BillRow, type BillState, type BillsView, listFinanceBills } from '../../data/finance';
import { paths } from '../../paths';
import { money } from '../../shared/format';
import { Badge, EmptyState, ErrorState, Icon, makeStatusBadge, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { ex } from '../../strings/expenses';
import { fi } from '../../strings/finance';
import { SelectField } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { Notice, Stat } from '../components/kit';
import { exportName, inRupees } from '../exports';
import { dayWords } from '../cash/parts';
import { ExpenseDialog, ExpenseTable } from '../expenses/ExpensesPage';
import { useWorkspace } from '../Workspace';
import { PayDialog } from './payments';

export const BillStateBadge = makeStatusBadge<BillState>({ TO_PAY: 'warn', PART_PAID: 'info', PAID: 'ok', WAITING: 'warn', SENT_BACK: 'danger', CANCELLED: 'muted' }, fi.billState);

type View = BillsView | 'MINE';

function sheetOf(branchName: string, view: View, bills: BillRow[]) {
  const c = fi.exportCols;
  return {
    baseName: exportName('bills', branchName, view.toLowerCase()),
    sheet: {
      name: fi.sheetBills,
      rows: [
        [c.bill, c.vendorBill, c.order, c.category, c.vendor, c.billDate, c.dueOn, c.total, c.gst, c.outstanding, c.status, c.raisedBy],
        ...bills.map((b) => [
          b.number,
          b.billNumber,
          b.order?.number ?? '',
          b.category ?? '',
          b.vendor.name,
          b.billDate,
          b.dueOn ?? '',
          inRupees(b.amountMinor),
          inRupees(b.gstMinor),
          inRupees(b.outstandingMinor),
          fi.billState[b.state],
          b.raisedBy.name,
        ]),
      ],
    },
  };
}

/** Where a bill opens: one without an order on its own page, a vendor's bill on its order's. */
const linkOf = (b: BillRow) => (b.kind === 'EXPENSE' ? paths.adminExpense(b.id) : paths.adminPurchaseOrder(b.order!.id));

function BillsTable({ bills, mayPay, onPay }: { bills: BillRow[]; mayPay: boolean; onPay: (b: BillRow) => void }) {
  return (
    <TableWrap label={fi.billsLabel}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{fi.colNumber}</th>
            <th scope="col">{fi.colDate}</th>
            <th scope="col">{fi.colVendor}</th>
            <th scope="col">{fi.colCategory}</th>
            <th scope="col" className="num">
              {fi.colTotal}
            </th>
            <th scope="col" className="num">
              {fi.colOutstanding}
            </th>
            <th scope="col">{fi.colDue}</th>
            <th scope="col">{fi.colStatus}</th>
            {mayPay && (
              <th scope="col">
                <span className="sr-only">{fi.colActions}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {bills.map((b) => (
            <tr key={`${b.kind}-${b.id}`}>
              <td className="nowrap">
                <Link to={linkOf(b)} aria-label={b.kind === 'EXPENSE' ? fi.openBill(b.number) : fi.openOrder(b.number)}>
                  {b.number}
                </Link>
                {b.billNumber && <div className="small muted">{fi.billOf(b.billNumber)}</div>}
              </td>
              <td className="nowrap">{dayWords(b.billDate)}</td>
              <td>
                {b.vendor.name}
                <div className="small muted">{b.raisedBy.name}</div>
              </td>
              <td>{b.order ? fi.againstOrder(b.order.number) : (b.category ?? '—')}</td>
              <td className="num">
                {money(b.amountMinor)}
                {b.gstMinor > 0 && <div className="small muted">{ex.gstPart(money(b.gstMinor))}</div>}
              </td>
              <td className="num">{b.outstandingMinor ? money(b.outstandingMinor) : '—'}</td>
              <td className="nowrap">
                {dayWords(b.dueOn)}
                {b.overdue && (
                  <div>
                    <Badge tone="danger">{fi.overdue}</Badge>
                  </div>
                )}
              </td>
              <td>
                <BillStateBadge status={b.state} />
              </td>
              {mayPay && (
                <td>
                  {(b.state === 'TO_PAY' || b.state === 'PART_PAID') && (
                    <button type="button" className="btn btn-text" onClick={() => onPay(b)} aria-label={fi.payWhat(b.number)}>
                      {fi.pay}
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

/** The branch's bills of both kinds, for those who pay, approve or see purchasing there. */
function AllBills({ orgId, branchId, branchName, vendorId, view }: { orgId: string; branchId: string; branchName: string; vendorId: string | null; view: BillsView }) {
  const { claims } = useAuth();
  const [paying, setPaying] = useState<BillRow | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const list = useAsync(() => listFinanceBills(orgId, branchId, view, vendorId), [orgId, branchId, view, vendorId]);
  const mayPay = can(claims, 'expenses.pay', orgId, branchId);
  const data = list.data;
  const bills = data?.bills ?? [];
  return (
    <>
      {done && <Notice tone="ok">{done}</Notice>}
      {data && (view === 'TO_PAY' || view === 'DUE') && (
        <div className="stats">
          <Stat label={fi.tileToPay} value={money(data.totals.outstandingMinor)} note={fi.tileCount(bills.length)} />
          <Stat label={fi.tileOverdue} value={data.totals.overdue} tone={data.totals.overdue ? 'bad' : undefined} />
        </div>
      )}
      {data && !data.sees.expenses && <p className="muted small">{fi.onlyVendorBills}</p>}
      {data && !data.sees.vendorBills && <p className="muted small">{fi.onlyExpenses}</p>}
      {data?.full && <p className="muted small">{fi.listFull}</p>}
      <div className="toolbar">{bills.length > 0 && <ExportMenu what={fi.exportBills} build={() => sheetOf(branchName, view, bills)} />}</div>
      {list.loading && !data ? (
        <SkeletonRows />
      ) : list.error && !data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !bills.length ? (
        <EmptyState icon="payments" title={fi.noBills} message={fi.noBillsHint} />
      ) : (
        <BillsTable bills={bills} mayPay={mayPay} onPay={setPaying} />
      )}
      {paying && (
        <PayDialog
          orgId={orgId}
          kind={paying.kind}
          id={paying.id}
          allowPetty={can(claims, 'cash.manage', orgId, branchId)}
          onClose={() => setPaying(null)}
          onDone={(note) => {
            setDone(note);
            list.reload();
          }}
        />
      )}
    </>
  );
}

/** The bills the person added (their drafts and those sent back too): all someone who only adds bills sees. */
function MyBills({ orgId, branchId }: { orgId: string; branchId: string }) {
  const list = useAsync(() => listExpenses(orgId, branchId, 'MINE'), [orgId, branchId]);
  const rows = list.data?.expenses ?? [];
  return list.loading && !list.data ? (
    <SkeletonRows />
  ) : list.error && !list.data ? (
    <ErrorState message={list.error} onRetry={list.reload} />
  ) : !rows.length ? (
    <EmptyState icon="payments" title={fi.noBills} message={fi.noBillsHint} />
  ) : (
    <ExpenseTable list={rows} label={fi.myBills} />
  );
}

export function BillsTab({ orgId, branchId, branchName, vendorId }: { orgId: string; branchId: string; branchName: string; vendorId: string | null }) {
  const { claims } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { moduleState } = useWorkspace();
  // Vendors' bills count only while purchasing is on here.
  const seesAll =
    can(claims, 'expenses.pay', orgId, branchId) || can(claims, 'expenses.approve', orgId, branchId) || (moduleState('purchasing') === 'ON' && can(claims, 'purchasing.view', orgId, branchId));
  const maySubmit = can(claims, 'expenses.submit', orgId, branchId);
  const asked = params.get('show') as View | null;
  const view: View = !seesAll ? 'MINE' : asked && (asked === 'MINE' || (BILL_VIEWS as readonly string[]).includes(asked)) ? asked : 'TO_PAY';
  // Opened from another page with a bill to add (`?new=1&vendor=…&description=…&amount=…`).
  const [prefill] = useState(() => (params.get('new') === '1' ? { vendor: params.get('vendor') ?? '', description: params.get('description') ?? '', amount: params.get('amount') ?? '' } : undefined));
  const [adding, setAdding] = useState(!!prefill);
  const [added, setAdded] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const setView = (v: View) =>
    setParams(
      (p) => {
        p.set('show', v);
        return p;
      },
      { replace: true },
    );
  const views: { value: View; label: string }[] = [...BILL_VIEWS.map((v) => ({ value: v as View, label: fi.billViews[v] })), ...(maySubmit ? [{ value: 'MINE' as View, label: fi.mineView }] : [])];
  return (
    <section className="section" aria-labelledby="bills-heading">
      <div className="page-header-row">
        <h2 id="bills-heading">{seesAll ? fi.billsLabel : fi.myBills}</h2>
        <div className="toolbar">
          {maySubmit && (
            <button type="button" className="btn btn-filled" onClick={() => setAdding(true)}>
              <Icon name="plus" /> {fi.newBill}
            </button>
          )}
        </div>
      </div>
      <p className="muted small">{fi.newBillHint}</p>
      {added && <Notice tone="ok">{added}</Notice>}
      {seesAll && (
        <div className="toolbar">
          <SelectField label={fi.show} value={view} onChange={setView} options={views} />
        </div>
      )}
      {view === 'MINE' ? <MyBills key={round} orgId={orgId} branchId={branchId} /> : <AllBills key={round} orgId={orgId} branchId={branchId} branchName={branchName} vendorId={vendorId} view={view} />}
      {adding && maySubmit && (
        <ExpenseDialog
          orgId={orgId}
          branchId={branchId}
          prefill={prefill}
          onClose={() => setAdding(false)}
          onSaved={(r, sent) => {
            setAdded(!sent ? ex.saved(r.number) : r.status === 'APPROVED' ? fi.added(r.number) : ex.submitted(r.number));
            setRound((n) => n + 1);
            if (!sent) navigate(paths.adminExpense(r.expenseId));
          }}
        />
      )}
    </section>
  );
}
