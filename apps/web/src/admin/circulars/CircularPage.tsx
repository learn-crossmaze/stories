// Staff → Circulars → one circular (docs/BRANCH_OPS.md §3): what it says and who it is for, its versions, and the
// report of who has acknowledged the version in force (exportable); changing it (a published one as a new version),
// reminding those who haven't, and withdrawing it. Server: functions/src/circulars/circulars.ts.
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { circularReport, fetchCircularPdf, getCircular, remindCircular, withdrawCircular } from '../../data/circulars';
import { paths } from '../../paths';
import { viewFiles } from '../../shared/fileView';
import { when } from '../../shared/format';
import { ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { cc } from '../../strings/circulars';
import { ConfirmWithReason, useAction } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { Notice } from '../components/kit';
import { exportName } from '../exports';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';
import { CircularBadge, CircularDialog, useAudienceText } from './CircularsPage';

function Report({ orgId, circularId, title, refreshKey }: { orgId: string; circularId: string; title: string; refreshKey: number }) {
  const report = useAsync(() => circularReport(orgId, circularId), [orgId, circularId, refreshKey]);
  if (report.loading && !report.data) return <SkeletonRows rows={3} />;
  if (!report.data) return <ErrorState message={report.error ?? ''} onRetry={report.reload} />;
  const { rows, totals } = report.data;
  const c = cc.exportCols;
  const build = () => ({
    baseName: exportName('circular', title),
    sheet: {
      name: cc.sheetReport,
      rows: [[c.name, c.branches, c.acknowledgedAt, c.earlier], ...rows.map((r) => [r.name, r.branches === 'ALL' ? cc.allBranches : r.branches, r.acknowledgedAt ?? '', r.earlierVersion ?? ''])],
    },
  });
  return (
    <>
      <div className="page-header-row">
        <p>{cc.reportTotals(totals.acknowledged, totals.readers)}</p>
        {rows.length > 0 && <ExportMenu what={cc.exportReport} build={build} />}
      </div>
      {rows.length > 0 && (
        <TableWrap label={cc.reportTitle}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{cc.colName}</th>
                <th scope="col">{cc.colBranches}</th>
                <th scope="col">{cc.colWhen}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.uid}>
                  <td>{r.employeeId ? <Link to={paths.adminEmployee(r.employeeId)}>{r.name}</Link> : r.name}</td>
                  <td className="small">{r.branches === 'ALL' ? cc.allBranches : r.branches}</td>
                  <td>
                    {r.acknowledgedAt ? when(r.acknowledgedAt) : cc.notYet}
                    {r.earlierVersion && <div className="small muted">{cc.earlier(r.earlierVersion)}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </>
  );
}

export function CircularPage() {
  const { circularId = '' } = useParams();
  const { org } = useWorkspace();
  const orgId = org?.id ?? '';
  const one = useAsync(() => (orgId ? getCircular(orgId, circularId) : Promise.resolve(null)), [orgId, circularId]);
  const audienceText = useAudienceText(orgId);
  const [open, setOpen] = useState<'edit' | 'withdraw' | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const action = useAction();
  if (!org) return <NoOrgState />;
  if (one.loading && !one.data) return <SkeletonRows />;
  const data = one.data;
  if (!data) return <ErrorState message={one.error ?? cc.notFound} onRetry={one.reload} />;
  const c = data.circular;
  const after = (note: string) => {
    setDone(note);
    one.reload();
    setRefreshKey((k) => k + 1);
  };
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <p className="muted small">
            <Link to={paths.adminCirculars}>{cc.back}</Link>
          </p>
          <h1>
            {c.title} <CircularBadge status={c.status} />
          </h1>
          <p className="muted">
            {c.version > 1 && `${cc.version(c.version)} · `}
            {cc.forLabel}: {audienceText(c.audience)}
            {c.ackBy && ` · ${cc.colAckBy}: ${dayWords(c.ackBy)}`}
          </p>
        </div>
        <div className="toolbar">
          {c.status !== 'WITHDRAWN' && (
            <button type="button" className="btn btn-filled" onClick={() => setOpen('edit')}>
              {cc.edit}
            </button>
          )}
          {c.status === 'PUBLISHED' && (
            <button
              type="button"
              className="btn btn-outlined"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await remindCircular(orgId, c.circularId);
                  setDone(cc.reminded);
                })
              }
            >
              {cc.remind}
            </button>
          )}
          {c.status !== 'WITHDRAWN' && (
            <button type="button" className="btn btn-outlined" onClick={() => setOpen('withdraw')}>
              {cc.withdraw}
            </button>
          )}
        </div>
      </header>
      {done && <Notice tone="ok">{done}</Notice>}
      {action.error && <Notice tone="error">{action.error}</Notice>}
      {c.withdrawn && <Notice tone="warn">{cc.withdrawnNote(c.withdrawn.reason)}</Notice>}
      <section className="card" aria-labelledby="circular-text">
        <h2 id="circular-text" className="h3">
          {cc.body}
        </h2>
        {c.publishedBy && c.publishedAt && <p className="muted small">{cc.publishedBy(c.publishedBy.name, when(c.publishedAt))}</p>}
        <p className="note-text">{c.body}</p>
        {c.pdf && (
          <p>
            <button
              type="button"
              className="btn btn-outlined"
              onClick={() => void viewFiles([{ key: `circular:${c.circularId}:${c.version}`, name: c.title, load: () => fetchCircularPdf(orgId, c.circularId) }])}
            >
              {cc.openPdf} ({c.pdf.fileName})
            </button>
          </p>
        )}
      </section>
      {c.status === 'PUBLISHED' && (
        <section className="card" aria-labelledby="circular-report">
          <h2 id="circular-report" className="h3">
            {cc.reportTitle}
          </h2>
          <Report orgId={orgId} circularId={c.circularId} title={c.title} refreshKey={refreshKey} />
        </section>
      )}
      {data.versions.length > 0 && (
        <section className="card" aria-labelledby="circular-versions">
          <h2 id="circular-versions" className="h3">
            {cc.versionsTitle}
          </h2>
          <ul className="plain-list">
            {data.versions.map((v) => (
              <li key={v.version}>
                <span>
                  {cc.version(v.version)}: {v.title}
                  {v.pdfName && <span className="muted small"> · {v.pdfName}</span>}
                </span>
                <span className="muted small">{v.publishedBy && v.publishedAt ? cc.publishedBy(v.publishedBy, when(v.publishedAt)) : ''}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {open === 'edit' && (
        <CircularDialog orgId={orgId} existing={c} onClose={() => setOpen(null)} onSaved={(r) => after(r.status === 'DRAFT' ? cc.saved : r.version > 1 ? cc.republished(r.version) : cc.published)} />
      )}
      {open === 'withdraw' && (
        <ConfirmWithReason
          title={cc.withdrawTitle(c.title)}
          body={cc.withdrawBody}
          confirmLabel={cc.withdraw}
          onClose={() => setOpen(null)}
          onConfirm={async (reason) => {
            await withdrawCircular(orgId, c.circularId, reason);
            setOpen(null);
            after(cc.withdrawn);
          }}
        />
      )}
    </>
  );
}
