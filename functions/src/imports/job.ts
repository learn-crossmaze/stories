import { randomUUID } from 'node:crypto';

import { type DocumentSnapshot, FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { db } from '../core/firebase.js';
import { moduleOpenTo } from '../core/modules.js';
import { importBatchMachine, type ImportStatus, WORKING } from '../machines/imports.js';
import { applyRow, type RunBy } from './apply.js';
import { type CheckContext, loadContext, plainReader, readRow, uniqueValues } from './check.js';
import { ADULT_AGE, ageOn } from '../members/model.js';
import { batchRef, type Cells, type ImportBatch, type ImportKind, parseDate, type Phase, type RowState, rowKey, rowsCol, seenKey, seenRef, tasksCol, workingRef } from './model.js';
import { rowBlocker, undoRow } from './rollback.js';

// The import job (docs/IMPORT.md §6): checking, importing and rolling back run a slice at a time, so a file of
// thousands of rows never meets a time limit. Each slice takes the batch's lease (one worker at a time), works for up
// to SLICE_MS, writes where it got to (the phase and a cursor on the batch; each row's own state), and queues the next
// slice as a task document, whose creation runs it (index.ts `imports.work`). A slice that stops half way (a crash, a
// deploy) leaves the batch's heartbeat behind: the maintenance job queues it again (`resumeStalledImports`). Every step
// can run twice: a row's outcome is written with its record in one transaction.

/** How long one slice works before handing on (a Firestore-triggered function has 60 seconds by default). */
const SLICE_MS = 40_000;
/** How long a slice holds its batch: another slice may take it over after this. */
const LEASE_MS = 120_000;
/** A batch not heard from for this long is picked up again by the maintenance job. */
export const STALLED_MS = 5 * 60_000;

const CHECK_PAGE = 100;
const APPLY_PAGE = 20;

/** Rows imported after the others: members under 18, once the adults who may be their guardians are in. */
export const LATER = 1_000_000;

/**
 * Works on a batch for one slice. Resolves to whether more is left (and a task for it queued, unless `queue` is false:
 * tests call it until it resolves false).
 */
export async function workImport(orgId: string, batchId: string, opts: { sliceMs?: number; queue?: boolean } = {}): Promise<boolean> {
  const lease = randomUUID();
  const taken = await db.runTransaction(async (tx) => {
    const snap = await tx.get(batchRef(orgId, batchId));
    if (!snap.exists || !WORKING.includes(snap.get('status') as ImportStatus)) return null;
    const held = snap.get('lease') as { by: string; until: Timestamp } | undefined;
    if (held && held.until.toMillis() > Date.now()) return null;
    tx.update(snap.ref, { lease: { by: lease, until: Timestamp.fromMillis(Date.now() + LEASE_MS) }, heartbeatAt: FieldValue.serverTimestamp() });
    tx.set(workingRef(orgId, batchId), { orgId, batchId, heartbeatAt: FieldValue.serverTimestamp() });
    return snap;
  });
  if (!taken) return false;
  // On, or Upcoming and the step was started by a Super Admin trying it (D94): the person who started it, still one.
  if (!(await moduleOpenTo(orgId, 'imports', null, taken.get('startedBy') as string | undefined))) {
    // Switched off: the batch waits where it is; the maintenance job picks it up once the module is on again.
    await release(orgId, batchId, lease);
    return false;
  }
  const until = Date.now() + (opts.sliceMs ?? SLICE_MS);
  let more = true;
  try {
    while (more && Date.now() < until) more = await step(orgId, batchId, lease);
  } finally {
    await release(orgId, batchId, lease);
  }
  if (more && opts.queue !== false) await tasksCol(orgId).add({ batchId, at: FieldValue.serverTimestamp() });
  return more;
}

async function release(orgId: string, batchId: string, lease: string) {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(batchRef(orgId, batchId));
    if (snap.get('lease.by') === lease) tx.update(snap.ref, { lease: FieldValue.delete(), heartbeatAt: FieldValue.serverTimestamp() });
  });
}

/**
 * One page of the batch's current phase. Resolves false when the batch has left the job's hands, or this slice's
 * lease has gone (a Super Admin stopped it, `imports-stop`, and perhaps a new step started with a slice of its own).
 */
async function step(orgId: string, batchId: string, lease: string): Promise<boolean> {
  const snap = await batchRef(orgId, batchId).get();
  const b = snap.data() as (ImportBatch & { runBy?: RunBy; reason?: string }) | undefined;
  if (!b || !WORKING.includes(b.status) || snap.get('lease.by') !== lease) return false;
  const ctx = await loadContext(orgId, batchId, b.kind, b.options?.keepNumbers === true);
  switch (b.phase as Phase) {
    case 'KEYS':
      return keysPage(ctx, snap, b.cursor ?? 0);
    case 'ROWS':
      return rowsPage(ctx, snap, b.cursor ?? 0);
    case 'APPLY':
      return applyPage(ctx, snap, b.runBy!);
    case 'VERIFY':
      return verifyPage(ctx, snap, b.cursor ?? 0);
    case 'UNDO':
      return undoPage(ctx, snap, b.runBy!);
    default:
      logger.error('imports: a batch at work with no phase', { orgId, batchId, status: b.status });
      return false;
  }
}

const page = (orgId: string, batchId: string, after: number, size = CHECK_PAGE) => rowsCol(orgId, batchId).orderBy('n').startAfter(after).limit(size).get();

/** Check, first pass: the values the file must hold once, the first row with each keeping it. */
async function keysPage(ctx: CheckContext, batch: DocumentSnapshot, cursor: number): Promise<boolean> {
  const rows = await page(ctx.orgId, ctx.batchId, cursor);
  if (rows.empty) {
    await batch.ref.update({ phase: 'ROWS', cursor: 0, progress: { done: 0, total: batch.get('rowCount') as number }, heartbeatAt: FieldValue.serverTimestamp() });
    return true;
  }
  const wanted = new Map<string, { n: number; adult: boolean | null }>();
  for (const r of rows.docs) {
    const cells = r.get('cells') as Cells;
    const adult = adultIn(ctx.kind, cells);
    for (const u of uniqueValues(ctx.kind, cells)) if (!wanted.has(u.key)) wanted.set(u.key, { n: r.get('n') as number, adult: u.key.startsWith('num_') ? adult : null });
  }
  const refs = [...wanted.keys()].map((k) => seenRef(ctx.orgId, ctx.batchId, k));
  const found = await db.getAll(...refs);
  const w = db.batch();
  found.forEach((s, i) => {
    if (!s.exists) w.set(refs[i], wanted.get(refs[i].id)!);
  });
  // Books on loan: the rows of each member, to tell whether the file lends them more than their plan allows, with each
  // row's key in the import index (a row imported already is among the books they hold, imports/check.ts). A union,
  // so a page counted twice (a slice that stopped half way) counts each row once.
  if (ctx.kind === 'LOANS') {
    const byMember = new Map<string, { ns: number[]; keys: Record<string, string> }>();
    for (const r of rows.docs) {
      const cells = r.get('cells') as Cells;
      const old = cells.oldNumber;
      if (!old) continue;
      const n = r.get('n') as number;
      const entry = byMember.get(old) ?? { ns: [], keys: {} };
      entry.ns.push(n);
      entry.keys[String(n)] = rowKey('LOANS', cells);
      byMember.set(old, entry);
    }
    for (const [old, { ns, keys }] of byMember) w.set(seenRef(ctx.orgId, ctx.batchId, seenKey('loans', old)), { rows: FieldValue.arrayUnion(...ns), keys }, { merge: true });
  }
  const last = rows.docs[rows.size - 1].get('n') as number;
  w.update(batch.ref, { cursor: last, 'progress.done': FieldValue.increment(rows.size), heartbeatAt: FieldValue.serverTimestamp() });
  await w.commit();
  return true;
}

/** Whether a member row is of someone aged 18 or more (null: not a member row, or no date of birth to tell). */
function adultIn(kind: ImportKind, c: Cells): boolean | null {
  const dob = kind === 'MEMBERS' ? parseDate(c.dob) : null;
  return dob === null ? null : ageOn(dob, new Date()) >= ADULT_AGE;
}

/** Check, second pass: every rule on every row; the row keeps its issues and whether it can be imported. */
async function rowsPage(ctx: CheckContext, batch: DocumentSnapshot, cursor: number): Promise<boolean> {
  const rows = await page(ctx.orgId, ctx.batchId, cursor);
  if (rows.empty) {
    await finish(ctx.orgId, batch, 'CHECKED');
    return false;
  }
  // The `seen` entries this page needs: its own values, and the guardians it names.
  const keys = new Set<string>();
  for (const r of rows.docs) {
    const cells = r.get('cells') as Cells;
    for (const u of uniqueValues(ctx.kind, cells)) keys.add(u.key);
    if (cells.guardianOldNumber) keys.add(seenKey('num', cells.guardianOldNumber));
    if (ctx.kind === 'LOANS' && cells.oldNumber) keys.add(seenKey('loans', cells.oldNumber));
  }
  const refs = [...keys].map((k) => seenRef(ctx.orgId, ctx.batchId, k));
  const seen = new Map((await db.getAll(...refs)).filter((s) => s.exists).map((s) => [s.id, s]));
  const read = await Promise.all(rows.docs.map((r) => readRow(ctx, plainReader, r.get('n') as number, r.get('cells') as Cells, seen)));
  const w = db.batch();
  rows.docs.forEach((r, i) => {
    const { issues, imported, later } = read[i];
    const n = r.get('n') as number;
    const state: RowState = imported ? 'SKIPPED' : issues.some((x) => x.level === 'PROBLEM') ? 'PROBLEM' : issues.length ? 'WARN' : 'OK';
    w.update(r.ref, { issues, state, seq: later ? LATER + n : n, result: null, error: null, blocker: FieldValue.delete() });
  });
  const last = rows.docs[rows.size - 1].get('n') as number;
  w.update(batch.ref, { cursor: last, 'progress.done': FieldValue.increment(rows.size), heartbeatAt: FieldValue.serverTimestamp() });
  await w.commit();
  return true;
}

/** Import: the next rows that passed the check, adults before members under 18. */
async function applyPage(ctx: CheckContext, batch: DocumentSnapshot, by: RunBy): Promise<boolean> {
  const rows = await rowsCol(ctx.orgId, ctx.batchId).where('state', 'in', ['OK', 'WARN']).orderBy('seq').limit(APPLY_PAGE).get();
  if (rows.empty) {
    await finish(ctx.orgId, batch, 'DONE');
    return false;
  }
  // One at a time: a member under 18 needs their guardian's row in first, and rows of one member touch one record.
  for (const r of rows.docs) await applyRow(ctx, by, r.get('n') as number);
  return true;
}

/** Rollback, first pass: whether anything happened to each imported row's records since. Changes nothing but the report. */
async function verifyPage(ctx: CheckContext, batch: DocumentSnapshot, cursor: number): Promise<boolean> {
  const rows = await rowsCol(ctx.orgId, ctx.batchId).where('state', '==', 'DONE').orderBy('seq').startAfter(cursor).limit(CHECK_PAGE).get();
  if (rows.empty) {
    // Only rows still to be undone: a row an earlier pass kept (a rollback a Super Admin stopped, now started again)
    // keeps its reason for the record, and stays as it is.
    const held = rowsCol(ctx.orgId, ctx.batchId).where('state', '==', 'DONE').where('blocker', '!=', null);
    const [count, sample] = await Promise.all([held.count().get(), held.limit(20).get()]);
    const blocked = count.data().count;
    if (blocked) {
      // Refused: nothing is removed, and the report says which rows hold it back. An import a Super Admin stopped goes
      // back to stopped (some of its rows were never imported, or already rolled back), any other to imported.
      await settle(ctx.orgId, batch, batch.get('stopped') ? 'STOPPED' : 'DONE', {
        phase: null,
        cursor: 0,
        rollbackRefused: { count: blocked, rows: sample.docs.map((d) => ({ n: d.get('n') as number, reason: d.get('blocker') as string })), at: FieldValue.serverTimestamp() },
        heartbeatAt: FieldValue.serverTimestamp(),
      });
      return false;
    }
    const total = (batch.get('counts.DONE') as number | undefined) ?? 0;
    return guarded(batch, (tx) => tx.update(batch.ref, { phase: 'UNDO', cursor: 0, progress: { done: 0, total }, heartbeatAt: FieldValue.serverTimestamp() }));
  }
  const blockers = await Promise.all(rows.docs.map((r) => rowBlocker(ctx.orgId, ctx.batchId, ctx.kind, r.get('result'))));
  const last = rows.docs[rows.size - 1].get('seq') as number;
  return guarded(batch, (tx) => {
    rows.docs.forEach((r, i) => tx.update(r.ref, { blocker: blockers[i] ?? FieldValue.delete() }));
    tx.update(batch.ref, { cursor: last, 'progress.done': FieldValue.increment(rows.size), heartbeatAt: FieldValue.serverTimestamp() });
  });
}

/** Rollback, second pass: each imported row undone, members under 18 before their guardians. */
async function undoPage(ctx: CheckContext, batch: DocumentSnapshot, by: RunBy): Promise<boolean> {
  const rows = await rowsCol(ctx.orgId, ctx.batchId).where('state', '==', 'DONE').orderBy('seq', 'desc').limit(APPLY_PAGE).get();
  if (rows.empty) {
    await finish(ctx.orgId, batch, 'ROLLED_BACK');
    return false;
  }
  for (const r of rows.docs) await undoRow(ctx.orgId, ctx.batchId, ctx.kind, by, r, batch.get('run') as string | undefined);
  return true;
}

const STATES: RowState[] = ['OK', 'WARN', 'PROBLEM', 'DONE', 'SKIPPED', 'FAILED', 'ROLLED_BACK', 'KEPT'];

/** The rows in each state, counted afresh (so a slice run twice never counts twice); through `tx` in a command. */
export async function countRows(orgId: string, batchId: string, tx?: Transaction) {
  const counts = await Promise.all(
    STATES.map(async (s) => {
      const q = rowsCol(orgId, batchId).where('state', '==', s).count();
      return [s, (await (tx ? tx.get(q) : q.get())).data().count] as const;
    }),
  );
  return Object.fromEntries(counts) as Record<RowState, number>;
}

/**
 * Writes this slice's work only while the batch is as the slice found it: the same status, and still this slice's
 * lease. A batch a Super Admin stopped meanwhile (`imports-stop`), or stopped and started again (a rollback started
 * afresh, with a slice of its own), is left as it is. Resolves to whether it wrote, which is also whether the slice
 * goes on.
 */
async function guarded(batch: DocumentSnapshot, write: (tx: Transaction) => void): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const now = await tx.get(batch.ref);
    if (now.get('status') !== batch.get('status') || now.get('lease.by') !== batch.get('lease.by')) return false;
    write(tx);
    return true;
  });
}

/**
 * Moves the batch on from the status this slice found it in (`guarded`): the stop took a stopped batch out of the
 * job's list already, and a step started after it has an entry of its own there.
 */
async function settle(orgId: string, batch: DocumentSnapshot, to: ImportStatus, patch: Record<string, unknown>) {
  const from = batch.get('status') as string;
  return guarded(batch, (tx) => {
    tx.update(batch.ref, { ...patch, status: importBatchMachine.assert(from, to) });
    tx.delete(workingRef(orgId, batch.id));
  });
}

/** The phase's end: the batch's counts, and its next status. */
async function finish(orgId: string, batch: DocumentSnapshot, to: ImportStatus) {
  const counts = await countRows(orgId, batch.id);
  await settle(orgId, batch, to, {
    phase: null,
    cursor: 0,
    counts,
    [`${to === 'CHECKED' ? 'checked' : to === 'DONE' ? 'imported' : 'rolledBack'}At`]: FieldValue.serverTimestamp(),
    heartbeatAt: FieldValue.serverTimestamp(),
  });
}

/** A task document's slice (index.ts): removes the task, then works on its batch. */
export async function runImportTask(orgId: string, taskId: string): Promise<void> {
  const task = await tasksCol(orgId).doc(taskId).get();
  if (!task.exists) return;
  await task.ref.delete();
  await workImport(orgId, task.get('batchId') as string);
}

/** Maintenance (every 15 minutes): a batch whose slices stopped is queued again. */
export async function resumeStalledImports(): Promise<number> {
  const stalled = await db
    .collection('importsWorking')
    .where('heartbeatAt', '<', Timestamp.fromMillis(Date.now() - STALLED_MS))
    .limit(50)
    .get();
  for (const w of stalled.docs) {
    const orgId = w.get('orgId') as string;
    const batchId = w.get('batchId') as string;
    const batch = await batchRef(orgId, batchId).get();
    if (!batch.exists || !WORKING.includes(batch.get('status') as ImportStatus)) await w.ref.delete();
    else {
      await w.ref.update({ heartbeatAt: FieldValue.serverTimestamp() });
      await tasksCol(orgId).add({ batchId, at: FieldValue.serverTimestamp() });
    }
  }
  return stalled.size;
}
