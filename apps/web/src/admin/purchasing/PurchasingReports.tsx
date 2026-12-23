// Purchasing → Purchasing reports (docs/PURCHASING.md §8): the open purchase orders, what is still to come on them
// (overdue past the date wanted), and the spend per vendor for a range of months by the bills' dates, for one branch or
// every branch the person sees purchasing at. Each table saves as Excel or CSV. Server: functions/src/purchasing/reports.ts.
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope } from '../../auth/claims';
import { purchasingReport, type Report } from '../../data/purchasing';
import { paths } from '../../paths';
import { monthIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { Badge, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { pu } from '../../strings/purchasing';
import { SelectField } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';
import { OrderBadge } from './PurchaseOrdersPage';

/** How many months from `from` to `to`, both counted. */
const monthsFrom = (from: string, to: string) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;

function sheets(r: Report, scope: string, from: string, to: string, branchOf: (id: string) => string) {
  return {
    open: {
      baseName: exportName('open-purchase-orders', scope),
      sheet: {
        name: pu.sheetOpen,
        rows: [
          [pu.colNumber, pu.colBranch, pu.colVendor, pu.colDate, pu.colWanted, pu.colStatus, pu.colTotal, pu.colToCome, pu.colBilledAmount],
          ...r.openOrders.map((o) => [
            o.number,
            branchOf(o.branchId),
            o.vendor,
            o.orderDate,
            o.expectedOn ?? '',
            pu.status[o.status],
            inRupees(o.totalMinor),
            inRupees(o.toComeMinor),
            inRupees(o.billedMinor),
          ]),
        ],
      },
    },
    pending: {
      baseName: exportName('pending-deliveries', scope),
      sheet: {
        name: pu.sheetPending,
        rows: [
          [pu.colNumber, pu.colBranch, pu.colVendor, pu.colItem, pu.colIsbn, pu.colOrdered, pu.colReceived, pu.colShort, pu.colWanted, pu.overdue],
          ...r.pendingDeliveries.map((d) => [d.number, branchOf(d.branchId), d.vendor, d.title, d.isbn ?? '', d.ordered, d.received, d.toCome, d.expectedOn ?? '', d.overdue ? pu.overdue : '']),
        ],
      },
    },
    spend: {
      baseName: exportName('spend-per-vendor', scope, from, to),
      sheet: {
        name: pu.sheetSpend,
        rows: [
          [pu.colVendor, pu.colBills, pu.colBilledAmount, pu.gstTotal, pu.colPaid, pu.colUnpaid],
          ...r.spend.byVendor.map((v) => [v.name, v.count, inRupees(v.billedMinor), inRupees(v.gstMinor), inRupees(v.paidMinor), inRupees(v.unpaidMinor)]),
          [pu.total, r.spend.total.count, inRupees(r.spend.total.billedMinor), inRupees(r.spend.total.gstMinor), inRupees(r.spend.total.paidMinor), inRupees(r.spend.total.unpaidMinor)],
        ],
        boldRows: [1, r.spend.byVendor.length + 2],
      },
    },
  };
}

export function PurchasingReportsPage() {
  const { org, branch, branchName } = useWorkspace();
  const { claims } = useAuth();
  const now = monthIST();
  const [from, setFrom] = useState(now);
  const [to, setTo] = useState(now);
  const seesMany = !!org && (branchScope(claims, org.id) === 'ALL' || (branchScope(claims, org.id) as string[]).length > 1);
  const [where, setWhere] = useState<'ALL' | 'BRANCH'>(seesMany ? 'ALL' : 'BRANCH');
  const branchId = where === 'BRANCH' ? (branch?.id ?? null) : null;
  const span = monthsFrom(from, to);
  const fine = span >= 1 && span <= 12;
  const report = useAsync(() => (org && fine && (where === 'ALL' || branchId) ? purchasingReport(org.id, branchId, from, to) : Promise.resolve(null)), [org?.id, from, to, where, branchId]);
  if (!org) return <NoOrgState />;
  const r = report.data;
  const scope = where === 'BRANCH' ? (branch?.name ?? '') : 'all';
  const files = r ? sheets(r, scope, from, to, branchName) : null;
  return (
    <>
      <header className="page-header">
        <PageTitle>{pu.navReports}</PageTitle>
        <p className="muted">{pu.reportsIntro}</p>
      </header>
      <div className="toolbar">
        <label className="field-inline">
          {pu.fromMonth}
          <input type="month" value={from} max={now} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </label>
        <label className="field-inline">
          {pu.toMonth}
          <input type="month" value={to} max={now} onChange={(e) => e.target.value && setTo(e.target.value)} />
        </label>
        {seesMany && (
          <SelectField
            label={pu.branch}
            value={where}
            onChange={setWhere}
            options={[
              { value: 'ALL', label: pu.allBranches },
              { value: 'BRANCH', label: branch?.name ?? pu.branch },
            ]}
          />
        )}
      </div>
      {!fine && <p className="field-error">{pu.tooManyMonths}</p>}
      {report.loading && !r ? (
        <SkeletonRows />
      ) : report.error && !r ? (
        <ErrorState message={report.error} onRetry={report.reload} />
      ) : !r || !files ? null : (
        <>
          <section className="section" aria-labelledby="open-orders">
            <div className="page-header-row">
              <h2 id="open-orders">{pu.openOrders}</h2>
              {r.openOrders.length > 0 && <ExportMenu what={pu.exportOpen} build={() => ({ ...files.open, count: r.openOrders.length })} />}
            </div>
            {!r.openOrders.length ? (
              <p className="muted">{pu.noOpenOrders}</p>
            ) : (
              <TableWrap label={pu.openOrders}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{pu.colNumber}</th>
                      <th scope="col">{pu.colBranch}</th>
                      <th scope="col">{pu.colVendor}</th>
                      <th scope="col">{pu.colWanted}</th>
                      <th scope="col">{pu.colStatus}</th>
                      <th scope="col" className="num">
                        {pu.colTotal}
                      </th>
                      <th scope="col" className="num">
                        {pu.colToCome}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.openOrders.map((o) => (
                      <tr key={o.orderId}>
                        <td className="nowrap">
                          <Link to={paths.adminPurchaseOrder(o.orderId)} aria-label={pu.open(o.number)}>
                            {o.number}
                          </Link>
                        </td>
                        <td>{branchName(o.branchId)}</td>
                        <td>{o.vendor}</td>
                        <td className="nowrap">
                          {o.expectedOn ? dayWords(o.expectedOn) : '—'}
                          {o.overdue && (
                            <div>
                              <Badge tone="danger">{pu.overdue}</Badge>
                            </div>
                          )}
                        </td>
                        <td>
                          <OrderBadge status={o.status} />
                        </td>
                        <td className="num">{money(o.totalMinor)}</td>
                        <td className="num">{money(o.toComeMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>

          <section className="section" aria-labelledby="pending-deliveries">
            <div className="page-header-row">
              <h2 id="pending-deliveries">{pu.pending}</h2>
              {r.pendingDeliveries.length > 0 && <ExportMenu what={pu.exportPending} build={() => ({ ...files.pending, count: r.pendingDeliveries.length })} />}
            </div>
            {!r.pendingDeliveries.length ? (
              <p className="muted">{pu.noPending}</p>
            ) : (
              <TableWrap label={pu.pending}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{pu.colNumber}</th>
                      <th scope="col">{pu.colItem}</th>
                      <th scope="col">{pu.colVendor}</th>
                      <th scope="col" className="num">
                        {pu.colOrdered}
                      </th>
                      <th scope="col" className="num">
                        {pu.colReceived}
                      </th>
                      <th scope="col" className="num">
                        {pu.colShort}
                      </th>
                      <th scope="col">{pu.colWanted}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.pendingDeliveries.map((d) => (
                      <tr key={`${d.orderId}-${d.lineId}`}>
                        <td className="nowrap">{d.number}</td>
                        <td>
                          {d.title}
                          {d.isbn && <div className="small muted">{pu.isbnOf(d.isbn)}</div>}
                        </td>
                        <td>{d.vendor}</td>
                        <td className="num">{d.ordered}</td>
                        <td className="num">{d.received}</td>
                        <td className="num">{d.toCome}</td>
                        <td className="nowrap">
                          {d.expectedOn ? dayWords(d.expectedOn) : '—'}
                          {d.overdue && (
                            <div>
                              <Badge tone="danger">{pu.overdue}</Badge>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>

          <section className="section" aria-labelledby="spend-vendor">
            <div className="page-header-row">
              <h2 id="spend-vendor">{pu.spendByVendor}</h2>
              {r.spend.byVendor.length > 0 && <ExportMenu what={pu.exportSpend} build={() => ({ ...files.spend, count: r.spend.byVendor.length })} />}
            </div>
            {!r.spend.byVendor.length ? (
              <p className="muted">{pu.noSpend}</p>
            ) : (
              <TableWrap label={pu.spendByVendor}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{pu.colVendor}</th>
                      <th scope="col" className="num">
                        {pu.colBills}
                      </th>
                      <th scope="col" className="num">
                        {pu.colBilledAmount}
                      </th>
                      <th scope="col" className="num">
                        {pu.gstTotal}
                      </th>
                      <th scope="col" className="num">
                        {pu.colPaid}
                      </th>
                      <th scope="col" className="num">
                        {pu.colUnpaid}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.spend.byVendor.map((v) => (
                      <tr key={v.vendorId}>
                        <td>{v.name}</td>
                        <td className="num">{v.count}</td>
                        <td className="num">{money(v.billedMinor)}</td>
                        <td className="num">{money(v.gstMinor)}</td>
                        <td className="num">{money(v.paidMinor)}</td>
                        <td className="num">{money(v.unpaidMinor)}</td>
                      </tr>
                    ))}
                    <tr>
                      <th scope="row">{pu.total}</th>
                      <td className="num">{r.spend.total.count}</td>
                      <td className="num">{money(r.spend.total.billedMinor)}</td>
                      <td className="num">{money(r.spend.total.gstMinor)}</td>
                      <td className="num">{money(r.spend.total.paidMinor)}</td>
                      <td className="num">{money(r.spend.total.unpaidMinor)}</td>
                    </tr>
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>
        </>
      )}
    </>
  );
}
