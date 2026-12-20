// The work behind `npm --prefix functions run migrate:seal-secrets` (sealSecrets.ts, which says how to run it): data
// written before secrets were sealed and the Aadhaar index keyed (core/secrets.ts). It
// - seals the plaintext secrets in each branch's private settings (Razorpay, WhatsApp, delivery), and
// - moves each member's Aadhaar index entry from its old unkeyed id to its keyed id (core/aadhaar.ts), from the
//   number kept in the member's private/aadhaar.
// Kept apart from the command line so the emulator tests can run it.

import { type DocumentReference, type DocumentSnapshot, FieldPath, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

import { aadhaarKey, legacyAadhaarKey } from '../core/aadhaar.js';
import { db } from '../core/firebase.js';
import { isSealed, openSecret, SealedValueError, sealSecret } from '../core/secrets.js';
import { opensSealingCheck, sealingCheckRef } from '../platform/sealingCheck.js';

export interface SealCounts {
  orgs: number;
  /** Branches read (also ones whose own document is gone: their private settings are still there). */
  branches: number;
  /**
   * Values the functions sealed (their sealing check, platform/sealingCheck.ts, and settings saved since the deploy)
   * that this run's key opened, before writing anything. With none, `apply` is refused unless `allowUncheckedKey`.
   */
  keyChecked: number;
  /** Secret values that were plaintext: sealed (in a dry run, to seal). */
  sealed: number;
  /** Secret values already sealed. */
  alreadySealed: number;
  /** Text fields in the private settings that no secret list names: left as they are (reported, so none is missed). */
  unknownFields: string[];
  /** Members with an Aadhaar number on file. */
  members: number;
  /** Index entries written under their keyed id (in a dry run, to write). */
  rekeyed: number;
  /** Old unkeyed index entries removed (in a dry run, to remove). */
  legacyRemoved: number;
  /** Members whose entry already has its keyed id and no old one. */
  indexDone: number;
  /** Members whose number's index entry names another member: left as they are, for someone to look at. */
  conflicts: string[];
  /** Index entries that no member's number on file accounts for: left as they are (they still block that number). */
  strays: number;
}

export interface SealOptions {
  /** Write the changes; without it nothing is written, and the counts say what would be. */
  apply: boolean;
  /**
   * Write even when nothing the functions sealed could be opened to check the key (no sealing check yet: the
   * maintenance job has not run since the deploy). Only for data no function has run on, such as a local emulator.
   */
  allowUncheckedKey?: boolean;
  /** Members read at a time. */
  pageSize?: number;
  log?: (line: string) => void;
}

/** The secret fields of each of a branch's private settings documents (dotted paths), as the settings handlers seal them. */
const SECRET_FIELDS: Record<string, (snap: DocumentSnapshot) => string[]> = {
  // billing/online.ts setGateway
  razorpay: () => ['keySecret', 'webhookSecret'],
  // messaging/settings.ts saveConnection
  whatsapp: () => ['accessToken', 'appSecret', 'verifyToken'],
  // delivery/settings.ts saveSettings: one API key per courier (delivery/model.ts courierKeyField)
  delivery: (snap) => ['webhookToken', ...Object.keys((snap.get('couriers') as Record<string, unknown> | undefined) ?? {}).map((k) => `couriers.${k}.apiKey`)],
};

/** Every text field of a document, as dotted paths (to report ones no list names). */
function textFields(data: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(data).flatMap(([k, v]) => {
    if (typeof v === 'string') return [`${prefix}${k}`];
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) return textFields(v as Record<string, unknown>, `${prefix}${k}.`);
    return [];
  });
}

/**
 * Seals the plaintext secrets of one private settings document, in a transaction: a save that lands meanwhile
 * (which seals what it writes) is read again rather than overwritten with the old values.
 */
async function sealDocument(ref: DocumentReference, apply: boolean, total: SealCounts) {
  const fieldsOf = SECRET_FIELDS[ref.id];
  if (!fieldsOf) return;
  const counted = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const here = { sealed: 0, alreadySealed: 0, unknown: [] as string[] };
    if (!snap.exists) return here;
    const fields = fieldsOf(snap);
    const changes: [string, string][] = [];
    for (const field of fields) {
      const value: unknown = snap.get(field);
      if (typeof value !== 'string' || !value) continue;
      if (isSealed(value)) here.alreadySealed++;
      else changes.push([field, sealSecret(value, ref, field)]);
    }
    here.sealed = changes.length;
    here.unknown = textFields(snap.data() ?? {})
      .filter((f) => !fields.includes(f))
      .map((f) => `${ref.path} ${f}`);
    // update() reads a dotted key as a path into a map (couriers.PORTER.apiKey) and leaves the rest of the document as it is.
    if (apply && changes.length) tx.update(ref, Object.fromEntries(changes));
    return here;
  });
  total.sealed += counted.sealed;
  total.alreadySealed += counted.alreadySealed;
  total.unknownFields.push(...counted.unknown);
}

type IndexPlan = 'done' | 'rekey' | 'conflict';

/**
 * Moves one member's index entry to its keyed id, in a transaction: writes the keyed entry if it is missing and
 * removes the old unkeyed one if it is this member's. An entry that names another member is left for someone to look at.
 */
async function rekeyMember(orgId: string, member: DocumentReference, apply: boolean): Promise<{ plan: IndexPlan; wrote: boolean; removed: boolean }> {
  return db.runTransaction(async (tx) => {
    const privateDoc = await tx.get(member.collection('private').doc('aadhaar'));
    const number = privateDoc.get('number') as string | undefined;
    if (!number) return { plan: 'done', wrote: false, removed: false };
    const keyedRef = db.doc(`orgs/${orgId}/aadhaarIndex/${aadhaarKey(orgId, number)}`);
    const legacyRef = db.doc(`orgs/${orgId}/aadhaarIndex/${legacyAadhaarKey(orgId, number)}`);
    const [keyed, legacy] = await Promise.all([tx.get(keyedRef), tx.get(legacyRef)]);
    const someoneElse = (s: DocumentSnapshot) => s.exists && s.get('memberId') !== member.id;
    if (someoneElse(keyed) || someoneElse(legacy)) return { plan: 'conflict', wrote: false, removed: false };
    const wrote = !keyed.exists;
    const removed = legacy.exists;
    if (!wrote && !removed) return { plan: 'done', wrote, removed };
    if (apply) {
      if (wrote) tx.set(keyedRef, { memberId: member.id });
      if (removed) tx.delete(legacyRef);
    }
    return { plan: 'rekey', wrote, removed };
  });
}

/** The organization's branches, and their private settings documents that hold secrets. */
async function settingsDocs(orgId: string): Promise<{ branches: number; refs: DocumentReference[] }> {
  // Every branch with data, also one whose own document is gone (its private settings are still there).
  const branches = await db.collection(`orgs/${orgId}/branches`).listDocuments();
  return { branches: branches.length, refs: branches.flatMap((b) => Object.keys(SECRET_FIELDS).map((doc) => b.collection('private').doc(doc))) };
}

const NOT_THEIR_KEY = (what: string) =>
  `The key in STORIES_SEALING_KEY does not open ${what}, which the functions sealed: it is not their key. Nothing was written. Copy the key from Secret Manager (docs/DEPLOYMENT.md) and run again.`;

/**
 * Opens everything the functions have sealed (their sealing check, and settings saved since the deploy) with the key
 * this run was given, before anything is written: a run with another key than the functions' would seal secrets and
 * key the index so that the functions can't use them. Returns how many values it checked.
 */
async function checkKey(orgIds: string[]): Promise<number> {
  let checked = 0;
  const check = await sealingCheckRef().get();
  let proven = false;
  try {
    proven = opensSealingCheck(check);
  } catch (e) {
    if (!(e instanceof SealedValueError)) throw e;
    throw new Error(NOT_THEIR_KEY(check.ref.path));
  }
  if (proven) checked++;
  for (const orgId of orgIds) {
    const { refs } = await settingsDocs(orgId);
    for (const snap of refs.length ? await db.getAll(...refs) : []) {
      if (!snap.exists) continue;
      for (const field of SECRET_FIELDS[snap.ref.id](snap)) {
        const value: unknown = snap.get(field);
        if (!isSealed(value)) continue;
        try {
          openSecret(value, snap.ref, field);
        } catch (e) {
          if (!(e instanceof SealedValueError)) throw e;
          // The key opens the functions' own check value, so it is theirs: this one value was changed or copied here.
          if (proven) {
            throw new Error(
              `${snap.ref.path} ${field} does not open with the functions' key: it was changed or copied from elsewhere. Nothing was written. Enter it again on the branch's settings page, then run again.`,
            );
          }
          throw new Error(NOT_THEIR_KEY(`${snap.ref.path} ${field}`));
        }
        checked++;
      }
    }
  }
  return checked;
}

/** Seals every branch's plaintext secrets and re-keys every organization's Aadhaar index. Safe to run again. */
export async function sealStoredSecrets({ apply, allowUncheckedKey = false, pageSize = 100, log = () => {} }: SealOptions): Promise<SealCounts> {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 300) throw new Error('pageSize must be 1 to 300.');
  // Every organization with data, also one whose own document is gone.
  const orgs = await db.collection('orgs').listDocuments();
  const keyChecked = await checkKey(orgs.map((o) => o.id));
  // Not checked is not good enough to write: a key that isn't the functions' would leave every secret it seals
  // unopenable, and every index entry it keys unmatched (duplicate Aadhaar numbers would get through).
  if (apply && !keyChecked && !allowUncheckedKey) {
    throw new Error(
      'Nothing the functions have sealed yet to check the key in STORIES_SEALING_KEY against, so nothing was written. The maintenance job seals a check value within 15 minutes of the deploy: wait, then run again (docs/DEPLOYMENT.md).',
    );
  }
  const total: SealCounts = {
    orgs: 0,
    branches: 0,
    keyChecked,
    sealed: 0,
    alreadySealed: 0,
    unknownFields: [],
    members: 0,
    rekeyed: 0,
    legacyRemoved: 0,
    indexDone: 0,
    conflicts: [],
    strays: 0,
  };
  for (const org of orgs) {
    total.orgs++;
    const before = { sealed: total.sealed, rekeyed: total.rekeyed, legacyRemoved: total.legacyRemoved };
    const { branches, refs } = await settingsDocs(org.id);
    total.branches += branches;
    for (const ref of refs) await sealDocument(ref, apply, total);

    // The index ids every member's number accounts for, keyed and old: what is left over is reported.
    const known = new Set<string>();
    let last: QueryDocumentSnapshot | undefined;
    for (;;) {
      let page = db.collection(`orgs/${org.id}/members`).orderBy(FieldPath.documentId()).select().limit(pageSize);
      if (last) page = page.startAfter(last);
      const snap = await page.get();
      if (snap.empty) break;
      last = snap.docs[snap.docs.length - 1];
      const numbers = await db.getAll(...snap.docs.map((m) => m.ref.collection('private').doc('aadhaar')));
      const withNumber = snap.docs.filter((_, i) => typeof numbers[i].get('number') === 'string');
      for (const n of numbers) {
        const number = n.get('number') as string | undefined;
        if (number) known.add(aadhaarKey(org.id, number)).add(legacyAadhaarKey(org.id, number));
      }
      total.members += withNumber.length;
      // A few transactions at a time: each touches only one member's entries.
      for (let i = 0; i < withNumber.length; i += 20) {
        const results = await Promise.all(withNumber.slice(i, i + 20).map((m) => rekeyMember(org.id, m.ref, apply)));
        results.forEach((r, j) => {
          if (r.plan === 'conflict') total.conflicts.push(`orgs/${org.id}/members/${withNumber[i + j].id}`);
          else if (r.plan === 'done') total.indexDone++;
          if (r.wrote) total.rekeyed++;
          if (r.removed) total.legacyRemoved++;
        });
      }
    }
    const index = await db.collection(`orgs/${org.id}/aadhaarIndex`).select().get();
    total.strays += index.docs.filter((d) => !known.has(d.id)).length;

    const sealed = total.sealed - before.sealed;
    const rekeyed = total.rekeyed - before.rekeyed;
    const removed = total.legacyRemoved - before.legacyRemoved;
    if (sealed || rekeyed || removed)
      log(
        `orgs/${org.id}: ${sealed} secrets ${apply ? 'sealed' : 'to seal'}, ${rekeyed} index entries ${apply ? 'written under the keyed id' : 'to write under the keyed id'}, ${removed} old entries ${apply ? 'removed' : 'to remove'}`,
      );
  }
  return total;
}
