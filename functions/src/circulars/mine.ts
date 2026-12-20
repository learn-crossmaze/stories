// A member of staff's circulars (docs/BRANCH_OPS.md §3): those published for them, shown on sign-in until they
// acknowledge them; acknowledging records who and when, for the version they read.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { doerOf, todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { type Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { type Ack, ackId, acksCol, type Circular, circularsCol, circularView, inAudience } from './model.js';

/** The caller's department (from their employee record), for circulars addressed to departments. */
async function departmentOf(orgId: string, uid: string, tx?: FirebaseFirestore.Transaction) {
  const q = db.collection(`orgs/${orgId}/employees`).where('uid', '==', uid).limit(1);
  const snap = await (tx ? tx.get(q) : q.get());
  const e = snap.docs[0];
  return { employeeId: e?.id ?? null, departmentId: (e?.get('departmentId') as string | null | undefined) ?? null, name: (e?.get('fullName') as string | undefined) ?? null };
}

/** The circulars published for the caller, unacknowledged first; `pending` is what the sign-in prompt shows. */
export const mine = query('circulars-mine', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await actor.requireMember(input.orgId);
  const m = await actor.membership(input.orgId);
  if (!m) return { circulars: [], pending: 0 };
  const [{ departmentId }, published, acks] = await Promise.all([
    departmentOf(input.orgId, actor.uid),
    circularsCol(input.orgId).where('status', '==', 'PUBLISHED').orderBy('publishedAt', 'desc').limit(200).get(),
    acksCol(input.orgId).where('uid', '==', actor.uid).get(),
  ]);
  const acked = new Map(acks.docs.map((a) => [a.get('circularId') as string, a.data() as Ack]));
  const today = todayIST();
  const rows = published.docs
    .filter((d) => inAudience(m, departmentId, (d.data() as Circular).audience))
    .map((d) => {
      const c = d.data() as Circular;
      const a = acked.get(d.id);
      const done = !!a && a.version === c.version;
      return {
        circularId: d.id,
        title: c.title,
        version: c.version,
        ackBy: c.ackBy,
        overdue: !done && !!c.ackBy && c.ackBy < today,
        publishedAt: c.publishedAt?.toDate().toISOString() ?? null,
        acknowledgedAt: done ? a.acknowledgedAt.toDate().toISOString() : null,
        /** Acknowledged before it was replaced: read the new version. */
        replaced: !!a && !done,
      };
    })
    .sort((a, b) => Number(!!a.acknowledgedAt) - Number(!!b.acknowledgedAt));
  return { circulars: rows, pending: rows.filter((r) => !r.acknowledgedAt).length };
});

/** Refuses a circular the caller is not among the readers of (as though it did not exist). */
async function requireReader(actor: Actor, orgId: string, c: Circular | undefined, departmentId: string | null, tx?: FirebaseFirestore.Transaction) {
  await actor.requireMember(orgId, tx);
  const m = await actor.membership(orgId, tx);
  if (!c || c.status === 'DRAFT') throw errors.notFound('Circular');
  if (!m || !inAudience(m, departmentId, c.audience)) throw errors.conflict('NOT_IN_AUDIENCE');
}

/** One circular to read, for those it is addressed to. */
export const read = query('circulars-read', z.strictObject({ orgId: id, circularId: id }), async ({ actor, input }) => {
  const [snap, who] = await Promise.all([circularsCol(input.orgId).doc(input.circularId).get(), departmentOf(input.orgId, actor.uid)]);
  const c = snap.data() as Circular | undefined;
  await requireReader(actor, input.orgId, c, who.departmentId);
  const a = await acksCol(input.orgId).doc(ackId(snap.id, actor.uid)).get();
  const ack = a.data() as Ack | undefined;
  const { audience: _audience, withdrawn, ...view } = circularView(snap);
  return {
    circular: { ...view, withdrawn: withdrawn ? { at: withdrawn.at, reason: withdrawn.reason } : null },
    acknowledgedAt: ack && ack.version === c!.version ? ack.acknowledgedAt.toDate().toISOString() : null,
    earlierVersion: ack && ack.version !== c!.version ? ack.version : null,
  };
});

/** Acknowledges the version of a circular the caller read (a replaced one asks again). */
export const acknowledge = command('circulars-acknowledge', z.strictObject({ orgId: id, circularId: id, version: z.number().int().min(1) }), async ({ actor, input, requestId }, tx) => {
  const ref = acksCol(input.orgId).doc(ackId(input.circularId, actor.uid));
  const [snap, existing, who] = await Promise.all([tx.get(circularsCol(input.orgId).doc(input.circularId)), tx.get(ref), departmentOf(input.orgId, actor.uid, tx)]);
  const c = snap.data() as Circular | undefined;
  await requireReader(actor, input.orgId, c, who.departmentId, tx);
  if (c!.status !== 'PUBLISHED') throw errors.conflict('NOT_OPEN', 'This circular was withdrawn. There is nothing to acknowledge.');
  if (c!.version !== input.version) throw errors.conflict('CIRCULAR_REPLACED');
  const old = existing.data() as Ack | undefined;
  if (old && old.version === c!.version) return { circularId: snap.id, version: c!.version, acknowledgedAt: old.acknowledgedAt.toDate().toISOString() };
  const doer = doerOf(actor);
  tx.set(ref, { circularId: snap.id, uid: actor.uid, name: who.name ?? doer.name, employeeId: who.employeeId, version: c!.version, acknowledgedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'circular.acknowledge',
    entityType: 'circular',
    entityId: snap.id,
    before: old ? { version: old.version } : null,
    after: { version: c!.version },
  });
  return { circularId: snap.id, version: c!.version, acknowledgedAt: new Date().toISOString() };
});
