import { useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import {
  allRows,
  cancelImport,
  checkImport,
  getImport,
  type ImportBatch,
  IMPORT_KINDS,
  type ImportKind,
  type ImportRow,
  listImports,
  rollBackImport,
  runImport,
  sendRows,
  startImport,
  stopImport,
  STOPPABLE,
  WORKING,
} from '../../data/imports';
import type { Org } from '../../data/org';
import { when } from '../../shared/format';
import { readSpreadsheet, SpreadsheetError } from '../../shared/spreadsheet';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { saveSheet } from '../../shared/xlsx';
import { t } from '../../strings';
import { im } from '../../strings/imports';
import { ConfirmWithReason, Dialog, DialogActions, FormError, SelectField, useAction, useSubmit } from '../components/Dialog';
import { Notice, Stat } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { type ReadFile, readImportFile, reportName, reportSheet, templateSheet } from './importSheet';

// Organization → Import from old system (docs/IMPORT.md): templates, a file sent and checked (changing nothing), the
// check's report with a fix for every problem, the import run by the server's job with its progress, and the rollback.
// Owners with every branch and Super Admins (records.import); the server decides.

const ImportStatusBadge = makeStatusBadge<ImportBatch['status']>(
  { STAGING: 'warn', CHECKING: 'info', CHECKED: 'info', IMPORTING: 'info', DONE: 'ok', ROLLING_BACK: 'info', ROLLED_BACK: 'muted', CANCELLED: 'muted', STOPPED: 'warn' },
  im.status,
);

/** Rows shown on the page in each list; the report has them all. */
const SHOWN = 100;
/** How often the page asks how the job is getting on. */
const POLL_MS = 2500;

const ms = (v: number | null) => (v === null ? '—' : when(new Date(v)));

export function ImportPage() {
  const { org } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const open = params.get('import');
  if (!org) return <NoOrgState />;
  const show = (batchId: string | null) => setParams(batchId ? { import: batchId } : {});
  return open ? <ImportView org={org} batchId={open} onBack={() => show(null)} /> : <ImportList org={org} onOpen={show} />;
}

function ImportList({ org, onOpen }: { org: Org; onOpen: (batchId: string) => void }) {
  const list = useAsync(() => listImports(org.id), [org.id]);
  return (
    <>
      <header className="page-header">
        <h1>{im.title}</h1>
        <p className="muted">{im.intro}</p>
        <p className="muted">{im.order}</p>
      </header>
      <NewImport org={org} onStarted={onOpen} />
      <section aria-labelledby="imports-list">
        <h2 id="imports-list">{im.listTitle}</h2>
        {list.loading ? (
          <SkeletonRows />
        ) : list.error ? (
          <ErrorState message={list.error} onRetry={list.reload} />
        ) : !list.data?.length ? (
          <EmptyState icon="sheet" title={im.empty} message={im.emptyHint} />
        ) : (
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{im.colFile}</th>
                  <th scope="col">{im.colKind}</th>
                  <th scope="col">{im.colStatus}</th>
                  <th scope="col">{im.colRows}</th>
                  <th scope="col">{im.colWhen}</th>
                  <th scope="col">
                    <span className="sr-only">{im.colActions}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((b) => (
                  <tr key={b.batchId}>
                    <td>{b.fileName}</td>
                    <td>{im.kindLabel[b.kind]}</td>
                    <td>
                      <ImportStatusBadge status={b.status} />
                    </td>
                    <td>
                      <div>{b.rowCount.toLocaleString('en-IN')}</div>
                      <div className="muted small">{im.countsLine(b.counts)}</div>
                    </td>
                    <td>
                      <div>{ms(b.createdAt)}</div>
                      <div className="muted small">{b.createdByEmail}</div>
                    </td>
                    <td className="cell-actions">
                      <button type="button" className="btn btn-text" onClick={() => onOpen(b.batchId)} aria-label={im.openFor(b.fileName)}>
                        {im.open}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </section>
    </>
  );
}

/** Reads a chosen file into the kind's columns; says what is wrong with it in plain words. */
async function readFile(kind: ImportKind, file: File): Promise<{ read: ReadFile | null; error: string | null }> {
  try {
    const read = readImportFile(kind, await readSpreadsheet(file));
    return { read, error: read.problem };
  } catch (e) {
    return { read: null, error: e instanceof SpreadsheetError && e.message === 'xls' ? im.fileOldExcel : im.fileUnreadable(file.name) };
  }
}

/** Choosing what to import, its template and the file; sending its rows and starting the check. */
function NewImport({ org, onStarted }: { org: Org; onStarted: (batchId: string) => void }) {
  const [kind, setKind] = useState<ImportKind>('MEMBERS');
  const [keep, setKeep] = useState(false);
  const [file, setFile] = useState<{ name: string; read: ReadFile } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const fileId = useId();
  const hintId = useId();

  async function choose(f: File | undefined) {
    if (!f) return;
    setReading(true);
    const { read, error } = await readFile(kind, f);
    setReading(false);
    setFileError(error);
    setFile(read && !error ? { name: f.name, read } : null);
    if (input.current) input.current.value = '';
  }

  const { busy, error, submit } = useSubmit(async () => {
    if (!file) return;
    setSent(0);
    const batchId = await startImport(org.id, kind, file.name, file.read.rows, kind === 'MEMBERS' && keep, setSent);
    await checkImport(org.id, batchId);
    onStarted(batchId);
  });

  return (
    <section className="card" aria-labelledby="new-import">
      <h2 id="new-import">{im.newImport}</h2>
      <form onSubmit={submit} noValidate>
        <SelectField
          label={im.kindPick}
          value={kind}
          onChange={(k) => {
            setKind(k);
            setFile(null);
            setFileError(null);
          }}
          options={IMPORT_KINDS.map((k) => ({ value: k, label: im.kindLabel[k] }))}
          hint={im.kindAbout[kind]}
        />
        <p>
          <button type="button" className="btn btn-outlined" onClick={() => saveSheet('xlsx', `template-${kind.toLowerCase()}`, templateSheet(kind))}>
            <Icon name="sheet" /> {im.template}
          </button>
        </p>
        <p className="muted small">{im.templateHint}</p>
        {kind === 'MEMBERS' && (
          <label className="check">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} aria-describedby={`${hintId}-keep`} />
            {im.keepNumbers}
          </label>
        )}
        {kind === 'MEMBERS' && (
          <p id={`${hintId}-keep`} className="field-hint">
            {im.keepNumbersHint}
          </p>
        )}
        <div className="field">
          <label htmlFor={fileId}>{im.chooseFile}</label>
          <input
            ref={input}
            id={fileId}
            type="file"
            accept=".xlsx,.csv,.txt"
            aria-describedby={hintId}
            aria-invalid={!!fileError}
            disabled={busy || reading}
            onChange={(e) => void choose(e.target.files?.[0])}
          />
          <span id={hintId} className="field-hint">
            {reading ? im.reading : im.fileHint}
          </span>
          {fileError && <span className="field-error">{fileError}</span>}
        </div>
        {file && (
          <p role="status">
            {im.fileRead(file.read.rows.length, file.name)} {file.read.ignored.length > 0 && <span className="muted">{im.ignored(file.read.ignored)}</span>}
          </p>
        )}
        {busy && sent !== null && file && (
          <p role="status">
            <progress value={sent} max={file.read.rows.length} aria-label={im.progressLabel} /> {im.sending(sent, file.read.rows.length)}
          </p>
        )}
        <FormError error={error} />
        <button type="submit" className="btn btn-filled" disabled={!file || busy}>
          {busy ? t.saving : im.sendAndCheck}
        </button>
      </form>
    </section>
  );
}

/** One import: where it stands (asked again while the job works), what to do next, and the rows to look at. */
function ImportView({ org, batchId, onBack }: { org: Org; batchId: string; onBack: () => void }) {
  const batch = useAsync(() => getImport(org.id, batchId), [org.id, batchId]);
  const b = batch.data;
  const working = !!b && WORKING.includes(b.status);
  const reload = batch.reload;
  useEffect(() => {
    if (!working) return;
    const timer = setTimeout(reload, POLL_MS);
    return () => clearTimeout(timer);
  }, [working, reload, b?.progress.done, b?.heartbeatAt]);

  return (
    <>
      <p>
        <button type="button" className="btn btn-text" onClick={onBack}>
          ← {im.back}
        </button>
      </p>
      <header className="page-header">
        <h1>{b ? `${im.kindLabel[b.kind]}: ${b.fileName}` : im.title}</h1>
        {b && (
          <p>
            <ImportStatusBadge status={b.status} /> <span className="muted">{`${ms(b.createdAt)} · ${b.createdByEmail ?? ''}`}</span>
          </p>
        )}
      </header>
      {batch.loading && !b ? <SkeletonRows /> : batch.error && !b ? <ErrorState message={batch.error} onRetry={reload} /> : b ? <ImportState org={org} batch={b} onChanged={reload} /> : null}
    </>
  );
}

/** Why a rollback was refused: the rows that hold it back. */
function RefusedNotice({ refused }: { refused: NonNullable<ImportBatch['rollbackRefused']> }) {
  return (
    <Notice tone="warn">
      {im.rollBackRefused(refused.count)}
      <ul>
        {refused.rows.slice(0, 20).map((r) => (
          <li key={r.n}>{`${im.colRow} ${r.n}: ${r.reason}`}</li>
        ))}
      </ul>
    </Notice>
  );
}

function ImportState({ org, batch: b, onChanged }: { org: Org; batch: ImportBatch; onChanged: () => void }) {
  const { claims } = useAuth();
  const act = useAction();
  const [confirm, setConfirm] = useState<'cancel' | 'rollback' | 'stop' | null>(null);
  const ready = (b.counts.OK ?? 0) + (b.counts.WARN ?? 0);
  const working = WORKING.includes(b.status);
  // Only a Super Admin stops an import the job is stuck on (the server decides: imports-stop).
  const mayStop = claims.sa && STOPPABLE.includes(b.status);

  return (
    <>
      {working && (
        <section aria-live="polite">
          <p>
            <progress value={b.progress.done} max={Math.max(b.progress.total, 1)} aria-label={im.progressLabel} /> {im.progress(b.progress.done, b.progress.total)}
          </p>
          <p className="muted">{im.working}</p>
        </section>
      )}
      {mayStop && (
        <section>
          <p className="muted small">{im.stopHint}</p>
          <div className="actions">
            <button type="button" className="btn btn-outlined danger" onClick={() => setConfirm('stop')}>
              {im.stop}
            </button>
          </div>
        </section>
      )}
      {!working && b.status !== 'STAGING' && <Counts batch={b} />}
      {b.status === 'STAGING' && <ResendRows org={org} batch={b} onDone={onChanged} onLeave={() => setConfirm('cancel')} />}
      {b.status === 'CHECKED' && (
        <section>
          <p className="muted">{ready ? im.checkedIntro : im.nothingReady}</p>
          <div className="actions">
            {ready > 0 && (
              <button type="button" className="btn btn-filled" disabled={act.busy} onClick={() => void act.run(async () => (await runImport(org.id, b.batchId), onChanged()), 'run')}>
                {act.pending === 'run' ? t.saving : im.run(ready)}
              </button>
            )}
            <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => void act.run(async () => (await checkImport(org.id, b.batchId), onChanged()), 'check')}>
              {act.pending === 'check' ? t.saving : im.checkAgain}
            </button>
            <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => setConfirm('cancel')}>
              {im.cancel}
            </button>
          </div>
        </section>
      )}
      {b.status === 'DONE' && (
        <section>
          {b.rollbackRefused ? <RefusedNotice refused={b.rollbackRefused} /> : <p className="muted">{im.doneIntro}</p>}
          <div className="actions">
            <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => setConfirm('rollback')}>
              {im.rollBack}
            </button>
          </div>
        </section>
      )}
      {b.status === 'STOPPED' && (
        <section>
          {b.stopped && <Notice tone="warn">{im.stoppedIntro(b.stopped.byEmail, ms(b.stopped.at), b.stopped.reason)}</Notice>}
          {b.rollbackRefused && <RefusedNotice refused={b.rollbackRefused} />}
          <p className="muted">{b.counts.DONE ? im.stoppedRollBack : im.stoppedNothing}</p>
          {(b.counts.DONE ?? 0) > 0 && (
            <div className="actions">
              <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => setConfirm('rollback')}>
                {im.rollBack}
              </button>
            </div>
          )}
        </section>
      )}
      {b.status === 'ROLLED_BACK' && <p className="muted">{im.rolledBackIntro}</p>}
      <FormError error={act.error} />
      {!working && b.status !== 'STAGING' && b.status !== 'CANCELLED' && <Rows org={org} batch={b} />}
      {confirm === 'cancel' && (
        <Dialog title={im.cancelTitle} onClose={() => setConfirm(null)} narrow busy={act.busy}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void act.run(async () => {
                await cancelImport(org.id, b.batchId);
                setConfirm(null);
                onChanged();
              });
            }}
          >
            <p className="muted">{im.cancelBody}</p>
            <FormError error={act.error} />
            <DialogActions busy={act.busy} submitLabel={im.cancel} onCancel={() => setConfirm(null)} danger />
          </form>
        </Dialog>
      )}
      {confirm === 'stop' && (
        <ConfirmWithReason
          title={im.stopTitle}
          body={im.stopBody}
          confirmLabel={im.stop}
          onClose={() => setConfirm(null)}
          onConfirm={async (reason) => {
            await stopImport(org.id, b.batchId, reason);
            setConfirm(null);
            onChanged();
          }}
        />
      )}
      {confirm === 'rollback' && (
        <ConfirmWithReason
          title={im.rollBackTitle}
          body={im.rollBackBody}
          confirmLabel={im.rollBack}
          onClose={() => setConfirm(null)}
          onConfirm={async (reason) => {
            await rollBackImport(org.id, b.batchId, reason);
            setConfirm(null);
            onChanged();
          }}
        />
      )}
    </>
  );
}

function Counts({ batch: b }: { batch: ImportBatch }) {
  const c = b.counts;
  const shown =
    b.status === 'CHECKED'
      ? ([
          ['OK', 'good'],
          ['WARN', 'warn'],
          ['PROBLEM', 'bad'],
          ['SKIPPED', 'muted'],
        ] as const)
      : ([
          ['DONE', 'good'],
          ['SKIPPED', 'muted'],
          ['FAILED', 'bad'],
          ['PROBLEM', 'muted'],
          ['ROLLED_BACK', 'muted'],
          ['KEPT', 'warn'],
        ] as const);
  // A stopped import's rows it never reached: still ready, to bring in by importing the file again.
  const left = b.status === 'STOPPED' ? (c.OK ?? 0) + (c.WARN ?? 0) : 0;
  return (
    <div className="stats">
      {shown
        .filter(([s]) => s === shown[0][0] || (c[s] ?? 0) > 0)
        .map(([s, tone]) => (
          <Stat key={s} value={(c[s] ?? 0).toLocaleString('en-IN')} label={im.rowState[s]} tone={tone} />
        ))}
      {left > 0 && <Stat value={left.toLocaleString('en-IN')} label={im.stoppedLeft} tone="warn" />}
    </div>
  );
}

/** The rows to look at: problems and warnings after a check, failures after the import, those kept after a rollback. */
function Rows({ org, batch: b }: { org: Org; batch: ImportBatch }) {
  const states =
    b.status === 'CHECKED'
      ? (['PROBLEM', 'WARN'] as const)
      : b.status === 'ROLLED_BACK'
        ? (['KEPT'] as const)
        : b.status === 'STOPPED'
          ? (['FAILED', 'PROBLEM', 'KEPT'] as const)
          : (['FAILED', 'PROBLEM'] as const);
  const rows = useAsync(async () => {
    const lists = await Promise.all(states.map((s) => allRows(org.id, b.batchId, s)));
    return lists.flat().sort((x, y) => x.n - y.n);
  }, [org.id, b.batchId, b.status, JSON.stringify(b.counts)]);
  const save = useAction();
  if (rows.loading) return <SkeletonRows />;
  if (rows.error) return <ErrorState message={rows.error} onRetry={rows.reload} />;
  const all = rows.data ?? [];
  if (!all.length) return b.status === 'CHECKED' ? <p className="muted">{im.noProblems}</p> : null;
  const problems = all.filter((r) => r.state !== 'WARN');
  const warnings = all.filter((r) => r.state === 'WARN');
  const title = b.status === 'CHECKED' ? im.problemsTitle : b.status === 'ROLLED_BACK' ? im.keptIntro : b.status === 'STOPPED' ? im.stoppedRowsTitle : im.failedTitle;
  return (
    <section>
      <p>
        <button type="button" className="btn btn-outlined" disabled={save.busy} onClick={() => void save.run(async () => saveSheet('xlsx', reportName(b.kind, b.fileName), reportSheet(all)))}>
          <Icon name="sheet" /> {im.report}
        </button>{' '}
        <span className="muted small">{im.reportHint}</span>
      </p>
      {problems.length > 0 && <IssueTable title={title} rows={problems} />}
      {warnings.length > 0 && <IssueTable title={im.warningsTitle} rows={warnings} />}
    </section>
  );
}

function IssueTable({ title, rows }: { title: string; rows: ImportRow[] }) {
  const id = useId();
  const shown = rows.slice(0, SHOWN);
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {rows.length > SHOWN && <p className="muted small">{im.showing(SHOWN, rows.length)}</p>}
      <TableWrap>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{im.colRow}</th>
              <th scope="col">{im.colProblem}</th>
              <th scope="col">{im.colFix}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.n}>
                <td className="mono">{r.n}</td>
                <td>
                  <ul className="plain-list">
                    {r.issues.map((i, k) => (
                      <li key={k}>
                        {i.field && <strong>{`${im.field[i.field as keyof typeof im.field] ?? i.field}: `}</strong>}
                        {i.message}
                      </li>
                    ))}
                    {r.error && <li>{r.error}</li>}
                    {r.blocker && <li>{r.blocker}</li>}
                  </ul>
                </td>
                <td>
                  <ul className="plain-list">
                    {r.issues
                      .filter((i) => i.fix)
                      .map((i, k) => (
                        <li key={k}>{i.fix}</li>
                      ))}
                    {r.error && <li>{im.fixFailed}</li>}
                  </ul>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </section>
  );
}

/** An import whose rows didn't all arrive: the same file chosen again sends them (rows already sent aren't doubled). */
function ResendRows({ org, batch: b, onDone, onLeave }: { org: Org; batch: ImportBatch; onDone: () => void; onLeave: () => void }) {
  const [sent, setSent] = useState<number | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const id = useId();
  const act = useAction();
  async function choose(f: File | undefined) {
    if (!f) return;
    const { read, error } = await readFile(b.kind, f);
    setFileError(error);
    if (!read || error) return;
    await act.run(async () => {
      setSent(0);
      await sendRows(org.id, b.batchId, read.rows, setSent);
      await checkImport(org.id, b.batchId);
      onDone();
    });
  }
  return (
    <section>
      <Notice tone="warn">{im.sendFailed}</Notice>
      <div className="field">
        <label htmlFor={id}>{im.sendAgain}</label>
        <input id={id} type="file" accept=".xlsx,.csv,.txt" disabled={act.busy} aria-invalid={!!fileError} onChange={(e) => void choose(e.target.files?.[0])} />
        {fileError && <span className="field-error">{fileError}</span>}
      </div>
      {act.busy && sent !== null && (
        <p role="status">
          <progress value={sent} max={b.rowCount} aria-label={im.progressLabel} /> {im.sending(sent, b.rowCount)}
        </p>
      )}
      <FormError error={act.error} />
      <button type="button" className="btn btn-text" disabled={act.busy} onClick={onLeave}>
        {im.cancel}
      </button>
    </section>
  );
}
