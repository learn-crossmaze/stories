// The move behind `npm --prefix functions run migrate:audit-details` (moveAuditDetails.ts, which says how to run it):
// audit entries written before their details were kept apart (core/audit.ts) still carry `before` and `after` on the
// line, where every audit reader sees them. This moves them to `orgs/{o}/auditDetails/{same id}` with the `need` the
// code decides today, and takes them off the line. Kept apart from the command line so the emulator tests can run it.

import { FieldPath, FieldValue, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

import { auditDetails, auditDetailsRef, auditNeedKey } from '../core/audit.js';
import { db } from '../core/firebase.js';

export interface MoveCounts {
  orgs: number;
  /** Entries read in all organizations' logs. */
  entries: number;
  /** Entries whose details move (or, in a dry run, would move) to `auditDetails`. */
  moved: number;
  /** Entries with `before` and `after` both empty: only the empty fields go. */
  cleared: number;
  /** Entries with nothing on the line to move: already moved, or written by the current code. */
  done: number;
  /** The entries moved, by who may read their details (`audit.view` alone for settings). */
  byNeed: Record<string, number>;
  /** Actions the code no longer lists, by action: their details are for Super Admins only (core/audit.ts, UNLISTED). */
  unlisted: Record<string, number>;
}

export interface MoveOptions {
  /** Write the changes; without it nothing is written, and the counts say what would be. */
  apply: boolean;
  /** Entries read and written at a time: each moves in one batch of at most two writes per entry (500 at most). */
  pageSize?: number;
  log?: (line: string) => void;
}

const ONLY_AUDIT_VIEW = 'audit.view alone';
const add = (counts: Record<string, number>, key: string) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

/**
 * Moves the details of every organization's old audit entries, a page at a time. Each page commits in one batch, the
 * details and the line together, so an entry is never left with its details in both places or in neither. Running it
 * again moves nothing more: a line without `before` and `after` is skipped.
 */
export async function moveAuditDetails({ apply, pageSize = 200, log = () => {} }: MoveOptions): Promise<MoveCounts> {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 250) throw new Error('pageSize must be 1 to 250 (two writes an entry, 500 a batch).');
  const total: MoveCounts = { orgs: 0, entries: 0, moved: 0, cleared: 0, done: 0, byNeed: {}, unlisted: {} };
  // Every organization with a log, also one whose own document is gone (its log is still readable).
  for (const org of await db.collection('orgs').listDocuments()) {
    total.orgs++;
    const here = { entries: 0, moved: 0, cleared: 0, done: 0 };
    let last: QueryDocumentSnapshot | undefined;
    for (;;) {
      let page = db.collection(`orgs/${org.id}/auditLogs`).orderBy(FieldPath.documentId()).limit(pageSize);
      if (last) page = page.startAfter(last);
      const snap = await page.get();
      if (snap.empty) break;
      last = snap.docs[snap.docs.length - 1];
      const batch = db.batch();
      let changed = 0;
      for (const line of snap.docs) {
        here.entries++;
        const data = line.data();
        if (!('before' in data) && !('after' in data)) {
          here.done++;
          continue;
        }
        const action = String(data.action ?? '');
        const details = auditDetails({ action, branchId: (data.branchId as string | null | undefined) ?? null, before: data.before, after: data.after });
        if (details) {
          here.moved++;
          add(total.byNeed, details.need ?? ONLY_AUDIT_VIEW);
          if (auditNeedKey(action) === null) add(total.unlisted, action);
          if (apply) batch.set(auditDetailsRef(org.id, line.id), details);
        } else {
          here.cleared++;
        }
        if (apply) batch.update(line.ref, { before: FieldValue.delete(), after: FieldValue.delete(), hasDetails: details !== null });
        changed++;
      }
      if (apply && changed) await batch.commit();
      if (snap.size < pageSize) break;
    }
    total.entries += here.entries;
    total.moved += here.moved;
    total.cleared += here.cleared;
    total.done += here.done;
    log(`orgs/${org.id}: ${here.entries} entries; ${here.moved} ${apply ? 'moved' : 'to move'}, ${here.cleared} with nothing to move, ${here.done} already done`);
  }
  return total;
}
