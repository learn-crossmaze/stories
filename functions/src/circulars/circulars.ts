// Publishing policy circulars (docs/BRANCH_OPS.md §3): those who publish them (organization-wide: HR, owners) write a
// circular with an optional PDF, address it to branches, roles and departments, set the day to acknowledge it by,
// publish it, replace it with a new version (everyone acknowledges again), remind those who haven't, and see who has.
import { randomUUID } from 'node:crypto';

import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { discardFile, placeIsFree, readStored, readUpload, savedAs, storedFile, upload } from '../cashbook/files.js';
import { day, doerOf, type Receipt, todayIST } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { filePath } from '../core/files.js';
import { LINKS, notifyNew } from '../core/notify.js';
import { type Actor, ALL_BRANCHES } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { saveFile } from '../core/storage.js';
import { circularMachine, type CircularStatus } from '../machines/branchOps.js';
import { type Ack, acksCol, audienceSchema, type Circular, circularsCol, circularView, inAudience, readersOf, staffOf, versionsCol } from './model.js';

const audit = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
/** Circulars are the organization's: publishing one needs the permission across every branch. */
export const requirePublisher = (actor: Actor, orgId: string, tx?: Transaction) => actor.require('circulars.publish', orgId, ALL_BRANCHES, tx);
export const canPublish = (actor: Actor, orgId: string) => actor.can('circulars.publish', orgId, ALL_BRANCHES);

/** Tells the circular's readers who haven't acknowledged its version (all of them, for a new one), keyed by the request. */
async function tellReaders(orgId: string, circularId: string, kind: 'circular.published' | 'circular.reminder', key: string, actorUid?: string) {
  const snap = await circularsCol(orgId).doc(circularId).get();
  const c = snap.data() as Circular | undefined;
  if (!c || c.status !== 'PUBLISHED') return;
  const [readers, acks] = await Promise.all([readersOf(orgId, c.audience), acksCol(orgId).where('circularId', '==', circularId).where('version', '==', c.version).get()]);
  const done = new Set(acks.docs.map((a) => a.get('uid') as string));
  const title =
    kind === 'circular.reminder' ? `Please acknowledge: ${c.title}` : c.version > 1 ? `Circular updated, please read it again: ${c.title}` : `New circular: ${c.title}`;
  const body = c.ackBy ? `Acknowledge it by ${c.ackBy}.` : 'Read it and acknowledge it.';
  await notifyNew(
    readers.filter((r) => !done.has(r.uid)).map((r) => ({ uid: r.uid, notice: { orgId, kind, title, body, link: `${LINKS.myCirculars}?open=${circularId}`, key } })),
    actorUid,
  );
}

// ------------------------------------------------------------------ writing and publishing

const saveSchema = z.strictObject({
  orgId: id,
  /** null: a new circular. */
  circularId: id.nullable(),
  title: z.string().trim().min(3, 'Give the circular a title.').max(150),
  body: z.string().trim().min(10, 'Write what the circular says.').max(20_000),
  /** A PDF to attach (replacing the one there). */
  pdf: upload.nullable().default(null),
  /** Takes the PDF off without putting another on. */
  dropPdf: z.boolean().default(false),
  audience: audienceSchema,
  ackBy: day.nullable().default(null),
  /** Publish it now (a published circular saved again is replaced by a new version). */
  publish: z.boolean(),
});

interface Saved {
  circularId: string;
  status: CircularStatus;
  version: number;
  /** Published now (first time or as a new version): its readers are told. */
  announced: boolean;
  /** The PDF it no longer uses, removed after the commit. */
  dropped: Pick<Receipt, 'path' | 'bucket'> | null;
}

type Staged = { circularId: string; pdf: Receipt | null };

/** Saves a draft, publishes it, or replaces a published circular with a new version (everyone acknowledges again). */
export const save = command<typeof saveSchema, Saved, Staged>(
  'circulars-save',
  saveSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    await requirePublisher(actor, input.orgId, tx);
    const ref = circularsCol(input.orgId).doc(prepared!.circularId);
    const [before, branches, departments] = await Promise.all([
      input.circularId ? tx.get(ref) : Promise.resolve(null),
      input.audience.branchIds.length ? tx.getAll(...input.audience.branchIds.map((b) => db.doc(`orgs/${input.orgId}/branches/${b}`))) : Promise.resolve([]),
      input.audience.departmentIds.length ? tx.getAll(...input.audience.departmentIds.map((d) => db.doc(`orgs/${input.orgId}/departments/${d}`))) : Promise.resolve([]),
    ]);
    if (before && !before.exists) throw errors.notFound('Circular');
    if (branches.some((b) => !b.exists)) throw errors.invalid('Choose branches of this organization.', 'audience.branchIds');
    if (departments.some((d) => !d.exists)) throw errors.invalid('Choose departments of this organization.', 'audience.departmentIds');
    if (input.publish && input.ackBy && input.ackBy < todayIST()) throw errors.invalid("The acknowledge-by date can't be in the past.", 'ackBy');
    const old = before?.data() as Circular | undefined;
    if (old?.status === 'WITHDRAWN') throw errors.conflict('NOT_OPEN', 'This circular was withdrawn. Write a new one.');
    if (old?.status === 'PUBLISHED' && !input.publish) throw errors.invalid("A published circular can't go back to a draft. Withdraw it, or publish the change as a new version.", 'publish');
    let status: CircularStatus;
    let version: number;
    if (!old) {
      status = circularMachine.start(input.publish ? 'PUBLISHED' : 'DRAFT');
      version = input.publish ? 1 : 0;
    } else if (old.status === 'DRAFT') {
      status = input.publish ? circularMachine.assert(old.status, 'PUBLISHED') : old.status;
      version = input.publish ? 1 : 0;
    } else {
      // Replaced: stays published, as a new version nobody has acknowledged yet.
      status = old.status;
      version = old.version + 1;
    }
    const pdf = prepared!.pdf ?? (input.dropPdf ? null : (old?.pdf ?? null));
    const dropped = old?.pdf && old.pdf.path !== pdf?.path ? { path: old.pdf.path, bucket: old.pdf.bucket } : null;
    const by = doerOf(actor);
    const data = {
      title: input.title,
      body: input.body,
      pdf,
      audience: { branchIds: [...new Set(input.audience.branchIds)], roles: [...new Set(input.audience.roles)], departmentIds: [...new Set(input.audience.departmentIds)] },
      ackBy: input.ackBy,
      status,
      version,
      updatedBy: by,
      updatedAt: FieldValue.serverTimestamp(),
      ...(input.publish ? { publishedAt: FieldValue.serverTimestamp(), publishedBy: by } : {}),
    };
    if (old) tx.update(ref, data);
    else tx.create(ref, { publishedAt: null, publishedBy: null, ...data, withdrawn: null, createdBy: by, createdAt: FieldValue.serverTimestamp() });
    if (input.publish) {
      tx.create(versionsCol(input.orgId, ref.id).doc(String(version)), {
        version,
        title: input.title,
        body: input.body,
        pdfName: pdf?.fileName ?? null,
        audience: data.audience,
        ackBy: input.ackBy,
        publishedBy: by,
        publishedAt: FieldValue.serverTimestamp(),
      });
    }
    recordAudit(tx, audit(actor, requestId), input.orgId, {
      action: !input.publish ? 'circular.save' : old?.status === 'PUBLISHED' ? 'circular.replace' : 'circular.publish',
      entityType: 'circular',
      entityId: ref.id,
      before: old ? { status: old.status, version: old.version, title: old.title } : null,
      after: { status, version, title: input.title, audience: data.audience, ackBy: input.ackBy, pdf: pdf?.fileName ?? null },
    });
    return { circularId: ref.id, status, version, announced: input.publish, dropped };
  },
  async (r, ctx: AfterContext<{ orgId: string }>) => {
    await discardFile(r.dropped);
    if (r.announced) await tellReaders(ctx.orgId, r.circularId, 'circular.published', ctx.requestId, ctx.uid);
  },
  {
    prepare: async ({ actor, input }) => {
      await requirePublisher(actor, input.orgId);
      const circularId = input.circularId ?? circularsCol(input.orgId).doc().id;
      if (!input.pdf) return { circularId, pdf: null };
      const read = readUpload(input.pdf);
      if (read.type !== 'application/pdf') throw errors.invalid('Attach a PDF.', 'pdf');
      const path = filePath('circularPdf', { orgId: input.orgId, circularId, file: `circular-${randomUUID()}.pdf` });
      await placeIsFree(path);
      const saved = await saveFile(path, read.bytes, savedAs(read));
      return { circularId, pdf: storedFile(saved, input.pdf, read) };
    },
    discard: (staged) => discardFile(staged.pdf),
  },
);

/** Withdraws a circular (or drops a draft), with a reason: nobody is asked to acknowledge it any more. */
export const withdraw = command('circulars-withdraw', z.strictObject({ orgId: id, circularId: id, reason }), async ({ actor, input, requestId }, tx) => {
  await requirePublisher(actor, input.orgId, tx);
  const snap = await tx.get(circularsCol(input.orgId).doc(input.circularId));
  if (!snap.exists) throw errors.notFound('Circular');
  const c = snap.data() as Circular;
  if (c.status === 'WITHDRAWN') throw errors.conflict('NOT_OPEN', 'This circular was already withdrawn.');
  const status = circularMachine.assert(c.status, 'WITHDRAWN');
  tx.update(snap.ref, { status, withdrawn: { by: doerOf(actor), at: FieldValue.serverTimestamp(), reason: input.reason }, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: 'circular.withdraw',
    entityType: 'circular',
    entityId: snap.id,
    reason: input.reason,
    before: { status: c.status, version: c.version },
    after: { status },
  });
  return { circularId: snap.id, status };
});

/** Reminds those a published circular is for who haven't acknowledged its version yet. */
export const remind = command(
  'circulars-remind',
  z.strictObject({ orgId: id, circularId: id }),
  async ({ actor, input, requestId }, tx) => {
    await requirePublisher(actor, input.orgId, tx);
    const snap = await tx.get(circularsCol(input.orgId).doc(input.circularId));
    if (!snap.exists) throw errors.notFound('Circular');
    const c = snap.data() as Circular;
    if (c.status !== 'PUBLISHED') throw errors.conflict('NOT_OPEN', 'Only a published circular is acknowledged.');
    recordAudit(tx, audit(actor, requestId), input.orgId, { action: 'circular.remind', entityType: 'circular', entityId: snap.id, after: { version: c.version } });
    return { circularId: snap.id, version: c.version };
  },
  (r, ctx) => tellReaders(ctx.orgId, r.circularId, 'circular.reminder', ctx.requestId, ctx.uid),
);

// ------------------------------------------------------------------ reading

/** The organization's circulars, newest first, each published one with how many of its readers have acknowledged it. */
export const list = query('circulars-list', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await requirePublisher(actor, input.orgId);
  const [snap, staff] = await Promise.all([circularsCol(input.orgId).orderBy('updatedAt', 'desc').limit(200).get(), staffOf(input.orgId)]);
  const today = todayIST();
  const rows = await Promise.all(
    snap.docs.map(async (d) => {
      const c = d.data() as Circular;
      const view = circularView(d);
      const { body: _body, ...rest } = view;
      if (c.status !== 'PUBLISHED') return { ...rest, readers: null, acknowledged: null, overdue: false };
      const readers = staff.filter((s) => inAudience(s.m, s.departmentId, c.audience)).map((s) => s.reader.uid);
      const acks = await acksCol(input.orgId).where('circularId', '==', d.id).where('version', '==', c.version).select('uid').get();
      const done = new Set(acks.docs.map((a) => a.get('uid') as string));
      const acknowledged = readers.filter((u) => done.has(u)).length;
      return { ...rest, readers: readers.length, acknowledged, overdue: !!c.ackBy && c.ackBy < today && acknowledged < readers.length };
    }),
  );
  return { circulars: rows };
});

/** One circular with its versions, for those who publish them. */
export const get = query('circulars-get', z.strictObject({ orgId: id, circularId: id }), async ({ actor, input }) => {
  await requirePublisher(actor, input.orgId);
  const snap = await circularsCol(input.orgId).doc(input.circularId).get();
  if (!snap.exists) throw errors.notFound('Circular');
  const versions = await versionsCol(input.orgId, snap.id).orderBy('version', 'desc').get();
  return {
    circular: circularView(snap),
    versions: versions.docs.map((v) => ({
      version: v.get('version') as number,
      title: v.get('title') as string,
      pdfName: (v.get('pdfName') as string | null) ?? null,
      ackBy: (v.get('ackBy') as string | null) ?? null,
      publishedBy: (v.get('publishedBy') as { name: string } | null)?.name ?? null,
      publishedAt: (v.get('publishedAt') as FirebaseFirestore.Timestamp | null)?.toDate().toISOString() ?? null,
    })),
  };
});

/** Who a circular is for and who has acknowledged its version (and when), for those who publish them. */
export const report = query('circulars-report', z.strictObject({ orgId: id, circularId: id }), async ({ actor, input }) => {
  await requirePublisher(actor, input.orgId);
  const snap = await circularsCol(input.orgId).doc(input.circularId).get();
  if (!snap.exists) throw errors.notFound('Circular');
  const c = snap.data() as Circular;
  const [readers, acks, branches] = await Promise.all([
    readersOf(input.orgId, c.audience),
    acksCol(input.orgId).where('circularId', '==', snap.id).get(),
    db.collection(`orgs/${input.orgId}/branches`).select('name').get(),
  ]);
  const names = new Map(branches.docs.map((b) => [b.id, (b.get('name') as string | undefined) ?? b.id]));
  const byUid = new Map(acks.docs.map((a) => [a.get('uid') as string, a.data() as Ack]));
  const rows = readers
    .map((r) => {
      const a = byUid.get(r.uid);
      return {
        uid: r.uid,
        name: r.name,
        employeeId: r.employeeId,
        branches: r.branchIds.includes(ALL_BRANCHES) ? 'ALL' : r.branchIds.map((b) => names.get(b) ?? b).join(', '),
        acknowledgedAt: a && a.version === c.version ? a.acknowledgedAt.toDate().toISOString() : null,
        /** Acknowledged an earlier version only. */
        earlierVersion: a && a.version !== c.version ? a.version : null,
      };
    })
    .sort((a, b) => Number(!!a.acknowledgedAt) - Number(!!b.acknowledgedAt) || a.name.localeCompare(b.name));
  return {
    circular: { ...circularView(snap), body: undefined },
    rows,
    totals: { readers: rows.length, acknowledged: rows.filter((r) => r.acknowledgedAt).length },
  };
});

/** The circular's PDF (base64): for those who publish circulars, and those a published one is addressed to. */
export const pdf = query('circulars-pdf', z.strictObject({ orgId: id, circularId: id }), async ({ actor, input }) => {
  const snap = await circularsCol(input.orgId).doc(input.circularId).get();
  if (!snap.exists) throw errors.notFound('Circular');
  const c = snap.data() as Circular;
  if (!(await canPublish(actor, input.orgId))) {
    const m = await actor.membership(input.orgId);
    actor.recordDecision();
    const employee = m ? await db.collection(`orgs/${input.orgId}/employees`).where('uid', '==', actor.uid).limit(1).get() : null;
    const departmentId = (employee?.docs[0]?.get('departmentId') as string | null | undefined) ?? null;
    if (!m || c.status !== 'PUBLISHED' || !inAudience(m, departmentId, c.audience)) throw errors.notFound('Circular');
  }
  if (!c.pdf) throw errors.notFound('PDF');
  actor.assertDecided();
  return readStored(c.pdf);
});
