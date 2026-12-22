import { randomUUID } from 'node:crypto';

import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { Actor } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { importBatchMachine, type ImportStatus } from '../machines/imports.js';
import { countRows } from './job.js';
import { batchesCol, batchRef, cleanCells, IMPORT_FIELDS, IMPORT_KINDS, type ImportKind, MAX_LINE, MAX_ROWS, rowRef, rowsCol, ROWS_PER_CALL, tasksCol, workingRef } from './model.js';

// The import's actions (docs/IMPORT.md): a batch is made for a file, its rows sent a few hundred at a time, then
// checked, imported or rolled back by the job (imports/job.ts), which these actions start. All of it needs the right
// to import at every branch (an owner with all branches; a Super Admin): it brings in records for any branch.

const batchInput = { orgId: id, batchId: id };

/** Who may import: the right at every branch of the organization. */
const mayImport = (actor: Actor, orgId: string, tx?: Transaction) => actor.require('records.import', orgId, undefined, tx);

async function loadBatch(tx: Transaction, orgId: string, batchId: string) {
  const snap = await tx.get(batchRef(orgId, batchId));
  if (!snap.exists) throw errors.notFound('Import');
  return snap;
}

/**
 * Starts the job on a batch: the status it moves to, the phase it starts with, and the first slice queued. Each start
 * is a new `run`: a row is undone only for the run it belongs to, so a slice of a rollback a Super Admin stopped, still
 * running when the rollback is started again, touches nothing of the new one (imports/rollback.ts).
 */
function startJob(tx: Transaction, orgId: string, batchId: string, by: Actor, patch: Record<string, unknown>) {
  tx.update(batchRef(orgId, batchId), {
    ...patch,
    // Who started this step: while the module is Upcoming, the job works on it only for a Super Admin (D94).
    startedBy: by.uid,
    run: randomUUID(),
    cursor: 0,
    lease: FieldValue.delete(),
    heartbeatAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  tx.set(workingRef(orgId, batchId), { orgId, batchId, heartbeatAt: FieldValue.serverTimestamp() });
  tx.create(tasksCol(orgId).doc(), { batchId, at: FieldValue.serverTimestamp() });
}

/**
 * A new import for one file: its kind, its name, how many rows will be sent, and the number of the last of them. Rows
 * keep their line in the file (the heading is line 1, and empty lines leave gaps), so the last number is not the count.
 */
export const create = command(
  'imports-create',
  z
    .strictObject({
      orgId: id,
      kind: z.enum(IMPORT_KINDS),
      fileName: z.string().trim().min(1).max(200),
      rowCount: z
        .number()
        .int()
        .min(1)
        .max(MAX_ROWS, `A file can have at most ${MAX_ROWS.toLocaleString('en-IN')} rows: split it into several files.`),
      lastRow: z
        .number()
        .int()
        .min(1)
        .max(MAX_LINE, `A file can be at most ${MAX_LINE.toLocaleString('en-IN')} lines long: split it into several files.`),
      keepNumbers: z.boolean().default(false),
    })
    .refine((v) => v.lastRow >= v.rowCount, { message: 'must be at least the number of rows', path: ['lastRow'] }),
  async ({ actor, input, requestId }, tx) => {
    await mayImport(actor, input.orgId, tx);
    const ref = batchesCol(input.orgId).doc();
    tx.create(ref, {
      kind: input.kind,
      fileName: input.fileName,
      rowCount: input.rowCount,
      lastRow: input.lastRow,
      options: { keepNumbers: input.kind === 'MEMBERS' && input.keepNumbers },
      status: importBatchMachine.start('STAGING'),
      phase: null,
      cursor: 0,
      counts: {},
      progress: { done: 0, total: input.rowCount },
      createdBy: actor.uid,
      createdByEmail: actor.email,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'import.create',
      entityType: 'import',
      entityId: ref.id,
      after: { kind: input.kind, fileName: input.fileName, rowCount: input.rowCount, lastRow: input.lastRow, keepNumbers: input.keepNumbers },
    });
    return { batchId: ref.id };
  },
  null,
  { limit: { perUser: 30 } },
);

const cell = z.string().max(500);

/** Up to 200 rows of the file, by row number (the same row sent again replaces itself). Only while it is being received. */
export const addRows = command(
  'imports-addRows',
  z.strictObject({
    ...batchInput,
    rows: z
      .array(z.strictObject({ n: z.number().int().min(1).max(MAX_LINE), cells: z.record(z.string().max(40), cell) }))
      .min(1)
      .max(ROWS_PER_CALL),
  }),
  async ({ actor, input }, tx) => {
    await mayImport(actor, input.orgId, tx);
    const batch = await loadBatch(tx, input.orgId, input.batchId);
    if (batch.get('status') !== 'STAGING') throw errors.conflict('INVALID_TRANSITION', 'This import has all its rows already.');
    const kind = batch.get('kind') as ImportKind;
    const fields = new Set<string>(IMPORT_FIELDS[kind]);
    const lastRow = batch.get('lastRow') as number;
    for (const r of input.rows) {
      if (r.n > lastRow) throw errors.invalid(`Row ${r.n} is past row ${lastRow}, the last of the file this import was made for.`, 'rows');
      const unknown = Object.keys(r.cells).find((k) => !fields.has(k));
      if (unknown) throw errors.invalid(`"${unknown}" is not a column of this kind of file.`, 'rows');
    }
    // Staging only: nothing is imported yet, so no audit entry (the check and the import have theirs).
    for (const r of input.rows) {
      tx.set(rowRef(input.orgId, input.batchId, r.n), { n: r.n, cells: cleanCells(kind, r.cells), state: 'NEW', issues: [], seq: r.n, at: FieldValue.serverTimestamp() });
    }
    return { received: input.rows.length };
  },
  null,
  { limit: { perUser: 1000 } },
);

/** Checks every row (once all have arrived), or checks again; changes nothing but the report. */
export const check = command(
  'imports-check',
  z.strictObject(batchInput),
  async ({ actor, input, requestId }, tx) => {
    await mayImport(actor, input.orgId, tx);
    const batch = await loadBatch(tx, input.orgId, input.batchId);
    const from = batch.get('status') as ImportStatus;
    const rowCount = batch.get('rowCount') as number;
    const received = (await tx.get(rowsCol(input.orgId, input.batchId).count())).data().count;
    if (from === 'STAGING' && received < rowCount) {
      throw errors.conflict('IMPORT_ROWS_MISSING', `${rowCount - received} of the ${rowCount} rows have not arrived yet. Upload the file again.`);
    }
    const status = importBatchMachine.assert(from, 'CHECKING', { subject: 'This import' });
    startJob(tx, input.orgId, input.batchId, actor, { status, phase: 'KEYS', received, progress: { done: 0, total: rowCount }, rollbackRefused: FieldValue.delete() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'import.check',
      entityType: 'import',
      entityId: input.batchId,
      before: { status: from },
      after: { status, rows: received },
    });
    return { status };
  },
  null,
  { limit: { perUser: 60 } },
);

/** Imports the rows that passed the check (rows with problems are left out). */
export const run = command(
  'imports-run',
  z.strictObject(batchInput),
  async ({ actor, input, requestId }, tx) => {
    await mayImport(actor, input.orgId, tx);
    const batch = await loadBatch(tx, input.orgId, input.batchId);
    const from = batch.get('status') as ImportStatus;
    const status = importBatchMachine.assert(from, 'IMPORTING', { subject: 'This import' });
    const ready = ((batch.get('counts.OK') as number | undefined) ?? 0) + ((batch.get('counts.WARN') as number | undefined) ?? 0);
    if (!ready) throw errors.conflict('IMPORT_NOTHING_TO_DO');
    startJob(tx, input.orgId, input.batchId, actor, {
      status,
      phase: 'APPLY',
      runBy: { uid: actor.uid, email: actor.email },
      progress: { done: 0, total: ready },
      startedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'import.run',
      entityType: 'import',
      entityId: input.batchId,
      before: { status: from },
      after: { status, rows: ready },
    });
    return { status };
  },
  null,
  { limit: { perUser: 60 } },
);

/** Rolls an import back, while nothing has happened to what it brought in (else it is refused, with the report). */
export const rollback = command(
  'imports-rollback',
  z.strictObject({ ...batchInput, reason }),
  async ({ actor, input, requestId }, tx) => {
    await mayImport(actor, input.orgId, tx);
    const batch = await loadBatch(tx, input.orgId, input.batchId);
    const from = batch.get('status') as ImportStatus;
    const status = importBatchMachine.assert(from, 'ROLLING_BACK', { subject: 'This import' });
    const total = (batch.get('counts.DONE') as number | undefined) ?? 0;
    if (!total) throw errors.conflict('IMPORT_NOTHING_TO_DO', 'Nothing was imported in this import, so there is nothing to roll back.');
    startJob(tx, input.orgId, input.batchId, actor, {
      status,
      phase: 'VERIFY',
      runBy: { uid: actor.uid, email: actor.email },
      reason: input.reason,
      progress: { done: 0, total },
      rollbackRefused: FieldValue.delete(),
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'import.rollback',
      entityType: 'import',
      entityId: input.batchId,
      reason: input.reason,
      before: { status: from, imported: total },
      after: { status },
    });
    return { status };
  },
  null,
  { limit: { perUser: 30 } },
);

/** Leaves an import that was never run (its rows stay for the record). */
export const cancel = command(
  'imports-cancel',
  z.strictObject(batchInput),
  async ({ actor, input, requestId }, tx) => {
    await mayImport(actor, input.orgId, tx);
    const batch = await loadBatch(tx, input.orgId, input.batchId);
    const from = batch.get('status') as ImportStatus;
    const status = importBatchMachine.assert(from, 'CANCELLED', { subject: 'This import' });
    tx.update(batch.ref, { status, cancelledBy: actor.uid, cancelledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'import.cancel',
      entityType: 'import',
      entityId: input.batchId,
      before: { status: from },
      after: { status },
    });
    return { status };
  },
  null,
  { limit: { perUser: 60 } },
);

/**
 * Stops an import or a rollback the job is stuck on (a failure outside any row: loading what the rows are checked
 * against, finishing a phase), which would otherwise wait for the maintenance job for ever. A Super Admin, with a
 * reason. The rows imported (or rolled back) so far stay as they are, the rest are left, and the job never takes the
 * batch up again; what it brought in can still be rolled back (`imports-rollback`), as far as nothing happened to it.
 */
export const stop = command(
  'imports-stop',
  z.strictObject({ ...batchInput, reason }),
  async ({ actor, input, requestId }, tx) => {
    actor.requireSuperAdmin();
    const batch = await loadBatch(tx, input.orgId, input.batchId);
    const from = batch.get('status') as ImportStatus;
    const status = importBatchMachine.assert(from, 'STOPPED', { subject: 'This import' });
    // The rows as they stand: a stopped batch never reached the end of its phase, which counts them.
    const counts = await countRows(input.orgId, input.batchId, tx);
    tx.update(batch.ref, {
      status,
      phase: null,
      cursor: 0,
      counts,
      lease: FieldValue.delete(),
      stopped: { from, reason: input.reason, by: actor.uid, byEmail: actor.email, at: FieldValue.serverTimestamp() },
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.delete(workingRef(input.orgId, input.batchId));
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'import.stop',
      entityType: 'import',
      entityId: input.batchId,
      reason: input.reason,
      before: { status: from, phase: (batch.get('phase') as string | null) ?? null },
      after: { status, imported: counts.DONE, rolledBack: counts.ROLLED_BACK },
    });
    return { status };
  },
  null,
  { limit: { perUser: 30 } },
);

const shown = (snap: FirebaseFirestore.DocumentSnapshot) => {
  const d = snap.data() ?? {};
  const time = (v: unknown) => (v && typeof v === 'object' && 'toMillis' in v ? (v as FirebaseFirestore.Timestamp).toMillis() : null);
  return {
    batchId: snap.id,
    kind: d.kind as ImportKind,
    fileName: d.fileName as string,
    rowCount: d.rowCount as number,
    keepNumbers: d.options?.keepNumbers === true,
    status: d.status as ImportStatus,
    phase: (d.phase as string | null) ?? null,
    counts: (d.counts ?? {}) as Record<string, number>,
    progress: (d.progress ?? { done: 0, total: 0 }) as { done: number; total: number },
    rollbackRefused: (d.rollbackRefused ?? null) as { count: number; rows: { n: number; reason: string }[] } | null,
    reason: (d.reason as string | undefined) ?? null,
    stopped: d.stopped ? { from: d.stopped.from as ImportStatus, reason: d.stopped.reason as string, byEmail: (d.stopped.byEmail as string | null) ?? null, at: time(d.stopped.at) } : null,
    createdByEmail: (d.createdByEmail as string | null) ?? null,
    createdAt: time(d.createdAt),
    checkedAt: time(d.checkedAt),
    importedAt: time(d.importedAt),
    rolledBackAt: time(d.rolledBackAt),
    heartbeatAt: time(d.heartbeatAt),
  };
};

/** The organization's imports, newest first. */
export const list = query('imports-list', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await mayImport(actor, input.orgId);
  const snap = await batchesCol(input.orgId).orderBy('createdAt', 'desc').limit(100).get();
  return { imports: snap.docs.map(shown) };
});

/** One import and where it stands (the page asks again while the job works). */
export const get = query('imports-get', z.strictObject(batchInput), async ({ actor, input }) => {
  await mayImport(actor, input.orgId);
  const snap = await db.doc(batchRef(input.orgId, input.batchId).path).get();
  if (!snap.exists) throw errors.notFound('Import');
  return shown(snap);
});

const ROW_STATES = ['NEW', 'OK', 'WARN', 'PROBLEM', 'DONE', 'SKIPPED', 'FAILED', 'ROLLED_BACK', 'KEPT'] as const;

/** An import's rows, in order, with their issues and outcome (a state to see only those; `after` to page on). */
export const rows = query(
  'imports-rows',
  z.strictObject({ ...batchInput, state: z.enum(ROW_STATES).optional(), after: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(500).default(200) }),
  async ({ actor, input }) => {
    await mayImport(actor, input.orgId);
    let q = rowsCol(input.orgId, input.batchId).orderBy('n');
    if (input.state) q = rowsCol(input.orgId, input.batchId).where('state', '==', input.state).orderBy('n');
    const snap = await q
      .startAfter(input.after)
      .limit(input.limit + 1)
      .get();
    const docs = snap.docs.slice(0, input.limit);
    return {
      rows: docs.map((d) => ({
        n: d.get('n') as number,
        cells: (d.get('cells') ?? {}) as Record<string, string>,
        state: d.get('state') as string,
        issues: (d.get('issues') ?? []) as { field: string | null; level: string; message: string; fix: string }[],
        error: (d.get('error') as string | null | undefined) ?? null,
        blocker: (d.get('blocker') as string | undefined) ?? null,
        memberId: (d.get('result.memberId') as string | undefined) ?? null,
      })),
      next: snap.size > input.limit ? (docs[docs.length - 1].get('n') as number) : null,
    };
  },
);
