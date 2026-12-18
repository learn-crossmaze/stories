import { useState } from 'react';

import { deleteLeftovers, findLeftovers, type Leftover, type LeftoversDeleted, type LeftoverScan, type ScanProgress } from '../../data/leftovers';
import { confirmAsk } from '../../shared/Ask';
import { EmptyState, ErrorState, TableWrap } from '../../shared/ui';
import { ct } from '../../strings/control';
import { useAction } from '../components/Dialog';
import { type ExportData, ExportMenu } from '../components/ExportMenu';
import { exportName, stampOf } from '../exports';

// Master control → Leftover files (Super Admins; docs/ARCHITECTURE.md §5, Stored files): files in the places the app
// stores files that no record owns any more. Looking changes nothing; the list can be saved, and deleting asks first.
// The server checks each file again before it goes, deletes after its record of the deletion is saved, and keeps that
// record in the platform log. Server: functions/src/platform/files.ts; the same from a computer:
// functions/src/tools/leftoverFiles.ts.

/** Rows shown on the page; the export has them all. */
const SHOWN = 200;

const sizeFmt = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
/** "1.2 MB", "340 KB", "12 bytes". */
export function sizeOf(bytes: number): string {
  if (bytes >= 1_000_000) return `${sizeFmt.format(bytes / 1_000_000)} MB`;
  if (bytes >= 1_000) return `${sizeFmt.format(bytes / 1_000)} KB`;
  return `${bytes} byte${bytes === 1 ? '' : 's'}`;
}

const placeOf = (area: string) => ct.fileAreas[area] ?? area;
const whyOf = (why: string) => ct.leftoverWhy[why] ?? why;

function exportOf(files: Leftover[]): ExportData {
  return {
    baseName: exportName(ct.leftoversExportName),
    sheet: {
      name: ct.leftoversTitle,
      rows: [
        [ct.leftoversColPlace, ct.leftoversColWhy, ct.leftoversColFile, ct.leftoversColSize, ct.leftoversColStored],
        ...files.map((f) => [placeOf(f.area), whyOf(f.why), f.path, f.size, stampOf(f.created)]),
      ],
    },
  };
}

export function LeftoverFilesPage() {
  const [scan, setScan] = useState<LeftoverScan | null>(null);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [done, setDone] = useState<LeftoversDeleted | null>(null);
  const look = useAction();
  const remove = useAction();
  const busy = look.busy || remove.busy;
  const files = scan?.leftovers ?? [];

  const find = () => {
    setDone(null);
    remove.setError(null);
    void look.run(async () => {
      try {
        setScan(await findLeftovers(setProgress));
      } finally {
        setProgress(null);
      }
    });
  };

  const deleteAll = async () => {
    const paths = files.map((f) => f.path);
    const yes = await confirmAsk({ title: ct.leftoversDeleteTitle(paths.length), message: ct.leftoversDeleteMessage, confirmLabel: ct.leftoversDeleteYes, danger: true });
    if (!yes) return;
    setDone(null);
    setDeleting(0);
    await remove.run(async () => {
      const gone = new Set<string>();
      try {
        const result = await deleteLeftovers(paths, (n) => setDeleting(n));
        result.deleted.forEach((p) => gone.add(p));
        setDone(result);
      } finally {
        setDeleting(null);
        // What went is no longer listed; what stayed (a record took it, or a batch failed) still is.
        setScan((s) => (s ? { ...s, leftovers: s.leftovers.filter((f) => !gone.has(f.path)) } : s));
      }
    });
  };

  const status =
    progress !== null
      ? ct.leftoversLooking(placeOf(progress.area), progress.page)
      : deleting !== null
        ? ct.leftoversDeleting(deleting, files.length)
        : done
          ? ct.leftoversDeleted(done.deleted.length, sizeOf(done.bytes), done.nowInUse)
          : '';

  return (
    <>
      <header className="page-header">
        <h1>{ct.leftoversTitle}</h1>
        <p className="muted">{ct.leftoversIntro}</p>
      </header>
      <div className="toolbar">
        <button type="button" className="btn btn-filled" onClick={find} disabled={busy} aria-busy={look.busy || undefined}>
          {scan ? ct.leftoversLookAgain : ct.leftoversLook}
        </button>
        {files.length > 0 && (
          <>
            <ExportMenu what={ct.leftoversTitle} build={() => exportOf(files)} />
            <button type="button" className="btn btn-danger" onClick={() => void deleteAll()} disabled={busy} aria-busy={remove.busy || undefined}>
              {ct.leftoversDelete(files.length)}
            </button>
          </>
        )}
      </div>
      <p role="status">{status}</p>
      {remove.error && (
        <p className="form-error" role="alert">
          {remove.error}
        </p>
      )}
      {look.error ? (
        <ErrorState message={look.error} onRetry={find} />
      ) : !scan || look.busy ? null : !files.length ? (
        <EmptyState icon="folder" title={ct.leftoversNoneTitle} message={ct.leftoversNoneMessage} />
      ) : (
        <>
          <p>
            {ct.leftoversSummary(
              files.length,
              sizeOf(files.reduce((sum, f) => sum + f.size, 0)),
              scan.inUse,
              scan.tooNew,
            )}
          </p>
          {files.length > SHOWN && <p className="muted">{ct.leftoversShown(SHOWN, files.length)}</p>}
          <TableWrap label={ct.leftoversTitle}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{ct.leftoversColPlace}</th>
                  <th scope="col">{ct.leftoversColWhy}</th>
                  <th scope="col">{ct.leftoversColFile}</th>
                  <th scope="col" className="num">
                    {ct.leftoversColSize}
                  </th>
                  <th scope="col">{ct.leftoversColStored}</th>
                </tr>
              </thead>
              <tbody>
                {files.slice(0, SHOWN).map((f) => (
                  <tr key={f.path}>
                    <td>{placeOf(f.area)}</td>
                    <td>{whyOf(f.why)}</td>
                    <td>
                      <code>{f.path}</code>
                    </td>
                    <td className="num">{sizeOf(f.size)}</td>
                    <td>{stampOf(f.created)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </>
      )}
    </>
  );
}
