// Branch work → Asset report (docs/BRANCH_OPS.md §4): every asset at one branch or all the branches the person sees
// assets at, with what they cost, where they are and the warranties and AMCs ending within 30 days; exportable.
// Server: functions/src/assets/register.ts (assets-report).
import { PageTitle } from '../../shared/pageTitle';
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { assetReport, type AssetReport } from '../../data/assets';
import { paths } from '../../paths';
import { money } from '../../shared/format';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { ar } from '../../strings/assets';
import { SelectField } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { Stat } from '../components/kit';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';
import { AssetBadge } from './AssetsPage';

const ALL = '';

function exportOf(report: AssetReport, branchLabel: string) {
  const c = ar.exportCols;
  return {
    baseName: exportName('assets', branchLabel),
    sheet: {
      name: ar.sheetRegister,
      rows: [
        [c.tag, c.name, c.category, c.make, c.model, c.serial, c.branch, c.status, c.holder, c.condition, c.bought, c.price, c.vendor, c.invoice, c.warranty, c.amc, c.disposed],
        ...report.rows.map((r) => [
          r.tag,
          r.name,
          ar.category[r.category],
          r.make,
          r.model,
          r.serial,
          r.branchName,
          ar.status[r.status],
          r.holder?.name ?? '',
          ar.condition[r.condition],
          r.purchase.date ?? '',
          r.purchase.priceMinor === null ? '' : inRupees(r.purchase.priceMinor),
          r.purchase.vendorName,
          r.purchase.invoiceNumber,
          r.warrantyUntil ?? '',
          r.amcUntil ?? '',
          r.disposal?.on ?? '',
        ]),
      ],
    },
  };
}

export function AssetReportPage() {
  const { claims } = useAuth();
  const { org, myBranches, branchName } = useWorkspace();
  const [branchId, setBranchId] = useState(ALL);
  const [disposed, setDisposed] = useState(false);
  const report = useAsync(() => (org ? assetReport(org.id, branchId || null, disposed) : Promise.resolve(null)), [org?.id, branchId, disposed]);
  if (!org) return <NoOrgState />;
  const branches = myBranches.filter((b) => can(claims, 'assets.view', org.id, b.id));
  const data = report.data;
  const branchLabel = branchId ? branchName(branchId) : ar.allBranches;
  return (
    <>
      <header className="page-header">
        <PageTitle>{ar.navReport}</PageTitle>
        <p className="muted">{ar.reportIntro}</p>
      </header>
      <div className="toolbar">
        <SelectField label={ar.reportBranch} value={branchId} onChange={setBranchId} options={[{ value: ALL, label: ar.allBranches }, ...branches.map((b) => ({ value: b.id, label: b.name }))]} />
        <label className="check">
          <input type="checkbox" checked={disposed} onChange={(e) => setDisposed(e.target.checked)} /> {ar.withDisposed}
        </label>
        {data && data.rows.length > 0 && <ExportMenu what={ar.exportReport} build={() => exportOf(data, branchLabel)} />}
      </div>
      {report.loading && !data ? (
        <SkeletonRows />
      ) : !data ? (
        <ErrorState message={report.error ?? ''} onRetry={report.reload} />
      ) : (
        <>
          <div className="stats">
            <Stat label={ar.totalCount} value={data.totals.count} />
            <Stat label={ar.totalValue} value={money(data.totals.valueMinor)} />
            <Stat label={ar.countsAssigned} value={data.totals.byStatus.ASSIGNED ?? 0} />
            <Stat label={ar.countsRepair} value={data.totals.byStatus.IN_REPAIR ?? 0} tone={data.totals.byStatus.IN_REPAIR ? 'warn' : undefined} />
          </div>
          <section className="section" aria-labelledby="assets-ending">
            <h2 id="assets-ending">{ar.endingTitle}</h2>
            {data.endingSoon.length ? (
              <ul className="plain-list">
                {data.endingSoon.map((e) => (
                  <li key={`${e.assetId}-${e.what}`}>
                    <Link to={paths.opsAsset(e.assetId)}>{e.tag}</Link> {e.name} · {e.branchName} · {ar.endingWhat[e.what]} {dayWords(e.until)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">{ar.endingNone}</p>
            )}
          </section>
          <section className="section" aria-labelledby="assets-all">
            <h2 id="assets-all">{ar.listLabel}</h2>
            {!data.rows.length ? (
              <EmptyState icon="laptop" title={ar.empty} message={ar.emptyHint} />
            ) : (
              <TableWrap label={ar.listLabel}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{ar.colTag}</th>
                      <th scope="col">{ar.colName}</th>
                      <th scope="col">{ar.colBranch}</th>
                      <th scope="col">{ar.colStatus}</th>
                      <th scope="col">{ar.colHolder}</th>
                      <th scope="col">{ar.colBought}</th>
                      <th scope="col" className="num">
                        {ar.colPrice}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => (
                      <tr key={r.assetId}>
                        <td className="nowrap mono">
                          <Link to={paths.opsAsset(r.assetId)} aria-label={ar.open(r.tag)}>
                            {r.tag}
                          </Link>
                        </td>
                        <td>
                          {r.name}
                          <div className="small muted">{ar.category[r.category]}</div>
                        </td>
                        <td>{r.branchName}</td>
                        <td>
                          <AssetBadge status={r.status} />
                        </td>
                        <td>{r.holder?.name ?? '—'}</td>
                        <td className="nowrap">{dayWords(r.purchase.date)}</td>
                        <td className="num">{r.purchase.priceMinor === null ? '—' : money(r.purchase.priceMinor)}</td>
                      </tr>
                    ))}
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
