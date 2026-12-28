// Purchase orders (docs/PURCHASING.md §3–§5): raised at a branch for a vendor with lines of books (a title in the
// catalogue, or a new ISBN looked up) and other items, each with its quantity, price, discount and GST; numbered for
// the organization (core/numbering.ts); sent for approval and decided by their total (approved as sent up to the
// self-approval amount, unless a line has no price yet; the branch's approvers up to its limit, those for all branches
// above it; never by the person who raised it); then sent to the vendor (send.ts), received (receiving.ts and Receive books), billed (bills.ts) and
// closed. Every change is audited in its own transaction.
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { controlRef, gstRatesOf } from '../core/control.js';
import { errors } from '../core/errors.js';
import { everyBranch } from '../core/everyBranch.js';
import { db } from '../core/firebase.js';
import { holdersAt, holdersInOrg, LINKS, type Notice, notifyNew } from '../core/notify.js';
import { DEFAULT_PATTERNS, reserveCodes } from '../core/numbering.js';
import { type Actor, ALL_BRANCHES, coversBranch } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { PURCHASE_ORDER_STATUSES, purchaseOrderMachine, type PurchaseOrderStatus, RECEIVING, SENDABLE } from '../machines/purchasing.js';
import {
  anyUnpriced,
  type ApprovalLevel,
  billView,
  day,
  isbn13Valid,
  LINE_KINDS,
  type LineInput,
  levelFor,
  MAX_LINES,
  MAX_QUANTITY,
  orderLines,
  ordersCol,
  type OrderLine,
  orderView,
  paise,
  type PurchaseOrder,
  personOf,
  readActiveBranch,
  rupees,
  settingsOf,
  settingsRef,
  stillToCome,
  todayIST,
  totalsOf,
  type Vendor,
  vendorOnOrder,
  vendorsCol,
} from './model.js';

const link = (orderId: string) => `${LINKS.purchaseOrders}/${orderId}`;

// ------------------------------------------------------------------ telling people

/** Who a change tells after its commit: the approvers of an order sent for approval, or the person who raised it. */
export interface Told {
  orderId: string;
  number: string;
  branchId: string;
  totalMinor: number;
  tell: { kind: 'purchase.submitted'; level: ApprovalLevel; note: string } | { kind: 'purchase.approved' | 'purchase.sentBack'; uid: string; note: string } | null;
}

async function afterChange(r: Told, ctx: AfterContext<{ orgId: string }>) {
  if (!r.tell) return;
  const base = { orgId: ctx.orgId, link: link(r.orderId), key: ctx.requestId, branchId: r.branchId };
  let list: { uid: string; notice: Notice }[];
  if (r.tell.kind === 'purchase.submitted') {
    // Within the branch's limit the branch's own approvers are asked; those for all branches only when it has nobody
    // else who can, or above the limit.
    const forAll = (await holdersInOrg(ctx.orgId, 'purchasing.approve')).filter((uid) => uid !== ctx.uid);
    const atBranch = r.tell.level === 'BRANCH' ? (await holdersAt(ctx.orgId, r.branchId, 'purchasing.approve')).filter((uid) => uid !== ctx.uid && !forAll.includes(uid)) : [];
    const notice: Notice = { ...base, kind: 'purchase.submitted', title: `Purchase order to approve: ${r.number}, ${rupees(r.totalMinor)}`, body: r.tell.note };
    list = (atBranch.length ? atBranch : forAll).map((uid) => ({ uid, notice }));
  } else {
    const what = r.tell.kind === 'purchase.approved' ? 'approved' : 'sent back';
    list = [{ uid: r.tell.uid, notice: { ...base, kind: r.tell.kind, title: `Your purchase order ${r.number} (${rupees(r.totalMinor)}) was ${what}`, body: r.tell.note } }];
  }
  await notifyNew(list, ctx.uid);
}

// ------------------------------------------------------------------ raising and changing

/**
 * Whether the caller may raise orders at a branch: those who manage its purchasing, and those who only raise orders
 * (`purchasing.raise`: librarians and accountants), who change and send only their own.
 */
export async function mayRaise(actor: Actor, orgId: string, branchId: string, tx?: Transaction) {
  if (await actor.can('purchasing.manage', orgId, branchId, tx)) return 'MANAGE' as const;
  if (await actor.can('purchasing.raise', orgId, branchId, tx)) return 'RAISE' as const;
  return null;
}

/** Refuses whoever may not raise orders at the branch. */
async function requireRaiser(actor: Actor, orgId: string, branchId: string, tx: Transaction) {
  if (!(await mayRaise(actor, orgId, branchId, tx))) throw errors.forbidden();
}

const lineSchema = z
  .strictObject({
    kind: z.enum(LINE_KINDS),
    /** A title in the catalogue. */
    bookId: id.nullable().default(null),
    /** A book's ISBN-13 (one not in the catalogue yet is added when it is received). */
    isbn: z.string().trim().nullable().default(null),
    title: z.string().trim().min(1, 'Say what is ordered.').max(200),
    author: z.string().trim().max(120).default(''),
    quantity: z.number().int('must be a whole number').min(1).max(MAX_QUANTITY),
    /** The price per item; 0 when it isn't known yet (the vendor's bill gives it). */
    unitPriceMinor: paise.default(0),
    discountBp: z.number().int().min(0).max(10_000, 'can be at most 100%').default(0),
    // One of the GST rates offered (Master Control → GST rates, D95): checked against that list in `save`.
    gstBp: z.number().int().min(0).max(10_000).default(0),
  })
  .refine((l) => l.kind === 'OTHER' || l.bookId || (l.isbn && isbn13Valid(l.isbn)), { message: 'Pick the book from the catalogue, or give its ISBN.', path: ['isbn'] });

const saveSchema = z
  .strictObject({
    orgId: id,
    branchId: id,
    /** A draft to change; null for a new order. */
    orderId: id.nullable().default(null),
    vendorId: id,
    orderDate: day,
    expectedOn: day.nullable().default(null),
    notes: z.string().trim().max(1000).default(''),
    lines: z.array(lineSchema).min(1, 'Add at least one line.').max(MAX_LINES, `An order has at most ${MAX_LINES} lines.`),
    /** Sends it for approval as well. */
    submit: z.boolean().default(false),
  })
  .refine((o) => !o.expectedOn || o.expectedOn >= o.orderDate, { message: 'The date it is wanted by can’t be before the order’s date.', path: ['expectedOn'] });

/**
 * The book lines checked against the catalogue: a title picked takes the catalogue's own title and ISBN. A title
 * without an ISBN is refused: Receive books finds what came by its ISBN, so its copies could never be counted on the
 * order. Reads only.
 */
async function checkedLines(tx: Transaction, lines: z.infer<typeof lineSchema>[]): Promise<LineInput[]> {
  const bookIds = [...new Set(lines.flatMap((l) => (l.kind === 'BOOK' && l.bookId ? [l.bookId] : [])))];
  const snaps = bookIds.length ? await tx.getAll(...bookIds.map((b) => db.doc(`books/${b}`))) : [];
  const books = new Map(snaps.map((s) => [s.id, s]));
  const seen = new Set<string>();
  return lines.map((l, i) => {
    if (l.kind === 'OTHER') return { ...l, bookId: null, isbn: null };
    let out: LineInput;
    if (l.bookId) {
      const b = books.get(l.bookId);
      if (!b?.exists || b.get('status') !== 'ACTIVE') throw errors.invalid('This title isn’t in the catalogue any more. Pick it again.', `lines.${i}.bookId`);
      const isbn = (b.get('isbn') as string | undefined) || null;
      if (!isbn)
        throw errors.invalid(`${b.get('title') as string} has no ISBN in the catalogue, so its copies can’t be received against an order. Add its ISBN to the title first.`, `lines.${i}.bookId`);
      const authors = (b.get('authorNames') as string[] | undefined) ?? [];
      out = { ...l, isbn, title: b.get('title') as string, author: authors.join(', ') };
    } else out = { ...l, bookId: null };
    const key = out.bookId ?? `isbn:${out.isbn}`;
    if (seen.has(key)) throw errors.invalid('This book is on the order twice: put the copies on one line.', `lines.${i}.quantity`);
    seen.add(key);
    return out;
  });
}

/** What a line is, whatever its place on the order: the book (by catalogue title or ISBN), or the item's name. */
const lineKey = (l: Pick<LineInput, 'kind' | 'bookId' | 'isbn' | 'title'>) => (l.kind === 'BOOK' ? (l.bookId ?? `isbn:${l.isbn}`) : `other:${l.title.trim().toLowerCase()}`);

/**
 * Raises an order, or changes a draft (or one sent back) by the person who raised it, and with `submit` sends it for
 * approval: who decides it is fixed then, by its total against the organization's thresholds. An order within the
 * self-approval amount is approved as it is sent, unless a line has no price yet (the branch approves it then).
 */
export const save = command(
  'purchasing-save',
  saveSchema,
  async ({ actor, input, requestId }, tx): Promise<Told & { status: PurchaseOrderStatus }> => {
    await requireRaiser(actor, input.orgId, input.branchId, tx);
    const ref = input.orderId ? ordersCol(input.orgId).doc(input.orderId) : ordersCol(input.orgId).doc();
    const [, settingsDoc, vendor, existing, lines, control] = await Promise.all([
      readActiveBranch(tx, input.orgId, input.branchId),
      tx.get(settingsRef(input.orgId)),
      tx.get(vendorsCol(input.orgId).doc(input.vendorId)),
      input.orderId ? tx.get(ref) : Promise.resolve(null),
      checkedLines(tx, input.lines),
      tx.get(controlRef(input.orgId)),
    ]);
    const was = existing?.exists ? (existing.data() as PurchaseOrder) : null;
    if (existing && !was) throw errors.notFound('Purchase order');
    // A rate taken off the list since stays only on a line of this draft that already had it (D95): the same book
    // or item at the same rate. A new line, or another line of the order, takes a rate from the list.
    const listed = new Set(gstRatesOf(control));
    const kept = new Set((was?.lines ?? []).map((l) => `${lineKey(l)}|${l.gstBp}`));
    const badRate = lines.findIndex((l) => !listed.has(l.gstBp) && !kept.has(`${lineKey(l)}|${l.gstBp}`));
    if (badRate >= 0) throw errors.invalid('Choose a GST rate from the list.', `lines.${badRate}.gstBp`);
    if (was) {
      if (was.branchId !== input.branchId) throw errors.invalid('An order stays at the branch it was raised for.', 'branchId');
      if (was.createdBy.uid !== actor.uid) throw errors.forbidden('Only the person who raised this order can change it.');
      if (was.status !== 'DRAFT') throw errors.conflict('NOT_DRAFT', 'This order was already sent for approval. Take it back first to change it.');
    }
    if (!vendor.exists) throw errors.invalid('Choose a vendor from the list.', 'vendorId');
    if ((vendor.data() as Vendor).status !== 'ACTIVE') throw errors.conflict('VENDOR_INACTIVE', undefined, 'vendorId');
    if (input.orderDate > todayIST()) throw errors.invalid("The order's date can't be in the future.", 'orderDate');
    const code = was ? null : await reserveCodes(tx, { kind: 'purchaseOrder', pattern: DEFAULT_PATTERNS.purchaseOrder, values: {}, base: `orgs/${input.orgId}/counters` });

    const settings = settingsOf(settingsDoc);
    const orderLinesNow = orderLines(lines);
    const totals = totalsOf(orderLinesNow);
    // A line without its price needs someone to approve the order (D110): it has no total to approve itself by.
    const level = levelFor(totals.totalMinor, settings, anyUnpriced(orderLinesNow));
    const to: PurchaseOrderStatus = input.submit ? (level === 'NONE' ? 'APPROVED' : 'PENDING') : 'DRAFT';
    const status = was ? (to === was.status ? to : purchaseOrderMachine.assert(was.status, to)) : purchaseOrderMachine.start(to);
    const number = was?.number ?? code!.codes[0];
    code?.commit();

    const now = FieldValue.serverTimestamp();
    const fields = {
      branchId: input.branchId,
      vendor: vendorOnOrder(vendor),
      orderDate: input.orderDate,
      expectedOn: input.expectedOn,
      notes: input.notes,
      lines: orderLinesNow,
      totals,
      status,
      approval: input.submit ? { level, selfApproveMinor: settings.selfApproveMinor, branchLimitMinor: settings.branchLimitMinor } : null,
      submittedAt: input.submit ? now : null,
      // Within the self-approval amount it is approved as it is sent, by the person sending it.
      decidedBy: status === 'APPROVED' ? personOf(actor) : null,
      decidedAt: status === 'APPROVED' ? now : null,
      decisionNote: status === 'APPROVED' ? `Within ${rupees(settings.selfApproveMinor)}: approved as it was sent.` : (was?.decisionNote ?? ''),
      updatedAt: now,
    };
    if (was) tx.update(ref, fields);
    else {
      tx.create(ref, {
        ...fields,
        number,
        createdBy: personOf(actor),
        sent: null,
        pdf: null,
        billedMinor: 0,
        closeReason: '',
        cancelReason: '',
        createdAt: now,
      });
    }
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: input.submit ? 'purchase.submit' : was ? 'purchase.update' : 'purchase.create',
      entityType: 'purchaseOrder',
      entityId: ref.id,
      branchId: input.branchId,
      before: was ? { status: was.status, vendor: was.vendor.name, lines: was.lines.length, totalMinor: was.totals.totalMinor } : null,
      after: {
        number,
        status,
        vendor: fields.vendor.name,
        lines: orderLinesNow.map((l) => `${l.lineId} ${l.title} ×${l.quantity}${l.unitPriceMinor ? ` @ ${rupees(l.unitPriceMinor)}` : ' (price not known yet)'}`),
        totalMinor: totals.totalMinor,
        ...(input.submit ? { level } : {}),
      },
    });
    return {
      orderId: ref.id,
      number,
      branchId: input.branchId,
      totalMinor: totals.totalMinor,
      status,
      tell: status === 'PENDING' ? { kind: 'purchase.submitted', level, note: `${fields.vendor.name}: ${orderLinesNow.length} line${orderLinesNow.length === 1 ? '' : 's'}` } : null,
    };
  },
  afterChange,
);

/** Reads an order (reads only). */
export async function readOrder(tx: Transaction, orgId: string, orderId: string) {
  const snap = await tx.get(ordersCol(orgId).doc(orderId));
  if (!snap.exists) throw errors.notFound('Purchase order');
  return { snap, o: snap.data() as PurchaseOrder };
}

/** The person who raised an order takes it back before it is decided (to change it, or because it isn't needed). */
export const withdraw = command('purchasing-withdraw', z.strictObject({ orgId: id, orderId: id }), async ({ actor, input, requestId }, tx) => {
  const { snap, o } = await readOrder(tx, input.orgId, input.orderId);
  await requireRaiser(actor, input.orgId, o.branchId, tx);
  if (o.createdBy.uid !== actor.uid) throw errors.forbidden('Only the person who raised this order can take it back.');
  if (o.status !== 'PENDING') throw errors.conflict('ALREADY_DECIDED', 'This order is no longer waiting for approval.');
  const status = purchaseOrderMachine.assert(o.status, 'DRAFT', { action: 'purchase.withdraw' });
  tx.update(snap.ref, { status, approval: null, submittedAt: null, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'purchase.withdraw',
    entityType: 'purchaseOrder',
    entityId: snap.id,
    branchId: o.branchId,
    before: { status: o.status },
    after: { status },
  });
  return { orderId: snap.id, status };
});

// ------------------------------------------------------------------ deciding

/** Whether the caller may decide an order sent for approval: its level's right, at its branch or for all branches. */
const mayDecide = (actor: Actor, orgId: string, o: Pick<PurchaseOrder, 'branchId' | 'approval'>, tx?: Transaction) =>
  actor.can('purchasing.approve', orgId, o.approval?.level === 'ORG' ? ALL_BRANCHES : o.branchId, tx);

/** Refuses whoever may not decide this order now, in plain words: above the branch's limit, decided, their own. */
async function requireDecider(actor: Actor, orgId: string, o: PurchaseOrder, tx: Transaction) {
  if (!(await mayDecide(actor, orgId, o, tx))) {
    if (o.approval?.level === 'ORG' && (await actor.can('purchasing.approve', orgId, o.branchId, tx)))
      throw errors.conflict('ABOVE_LIMIT', "This order's total is above the branch's approval limit, so someone who approves for all branches decides it.");
    throw errors.forbidden();
  }
  if (o.status !== 'PENDING') throw errors.conflict('ALREADY_DECIDED', 'This order was already decided, or was taken back.');
  // Nobody decides their own, Super Admins included.
  if (o.createdBy.uid === actor.uid) throw errors.conflict('OWN_ORDER');
}

/** Approves an order waiting for approval. */
export const approve = command(
  'purchasing-approve',
  z.strictObject({ orgId: id, orderId: id, note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, o } = await readOrder(tx, input.orgId, input.orderId);
    await requireDecider(actor, input.orgId, o, tx);
    const status = purchaseOrderMachine.assert(o.status, 'APPROVED');
    tx.update(snap.ref, { status, decidedBy: personOf(actor), decidedAt: FieldValue.serverTimestamp(), decisionNote: input.note, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'purchase.approve',
      entityType: 'purchaseOrder',
      entityId: snap.id,
      branchId: o.branchId,
      before: { status: o.status },
      after: { status, totalMinor: o.totals.totalMinor, level: o.approval?.level ?? null, note: input.note || null },
    });
    return {
      orderId: snap.id,
      number: o.number,
      branchId: o.branchId,
      totalMinor: o.totals.totalMinor,
      tell: { kind: 'purchase.approved', uid: o.createdBy.uid, note: input.note || `${o.vendor.name}: ready to send to the vendor.` },
    };
  },
  afterChange,
);

/** Sends an order back to the person who raised it, with a reason: they may change it and send it again. */
export const sendBack = command(
  'purchasing-sendBack',
  z.strictObject({ orgId: id, orderId: id, reason }),
  async ({ actor, input, requestId }, tx): Promise<Told> => {
    const { snap, o } = await readOrder(tx, input.orgId, input.orderId);
    await requireDecider(actor, input.orgId, o, tx);
    const status = purchaseOrderMachine.assert(o.status, 'DRAFT', { action: 'purchase.sendBack' });
    tx.update(snap.ref, {
      status,
      approval: null,
      submittedAt: null,
      decidedBy: personOf(actor),
      decidedAt: FieldValue.serverTimestamp(),
      decisionNote: input.reason,
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'purchase.sendBack',
      entityType: 'purchaseOrder',
      entityId: snap.id,
      branchId: o.branchId,
      reason: input.reason,
      before: { status: o.status },
      after: { status },
    });
    return { orderId: snap.id, number: o.number, branchId: o.branchId, totalMinor: o.totals.totalMinor, tell: { kind: 'purchase.sentBack', uid: o.createdBy.uid, note: input.reason } };
  },
  afterChange,
);

// ------------------------------------------------------------------ cancelling and closing

/** Whether anything came or was billed against an order: it is cancelled before that, and closed after it. */
const touched = (o: Pick<PurchaseOrder, 'lines' | 'billedMinor'>) => o.lines.some((l) => l.receivedQty > 0 || l.billedQty > 0) || (o.billedMinor ?? 0) > 0;

/** Cancels an order before anything came or was billed against it, with a reason. */
export const cancel = command('purchasing-cancel', z.strictObject({ orgId: id, orderId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { snap, o } = await readOrder(tx, input.orgId, input.orderId);
  await actor.require('purchasing.manage', input.orgId, o.branchId, tx);
  if (o.status === 'CANCELLED') throw errors.conflict('ALREADY_DECIDED', 'This order is already cancelled.');
  if (touched(o)) throw errors.conflict('ORDER_HAS_DELIVERIES');
  const status = purchaseOrderMachine.assert(o.status, 'CANCELLED');
  tx.update(snap.ref, { status, cancelReason: input.reason, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'purchase.cancel',
    entityType: 'purchaseOrder',
    entityId: snap.id,
    branchId: o.branchId,
    reason: input.reason,
    before: { status: o.status },
    after: { status },
  });
  return { orderId: snap.id, status };
});

/**
 * Closes an order: nothing more will come. One with something still to come needs a reason, and what was short stays
 * listed on it (and in the audit entry). An order billed in advance whose delivery won't come is closed from approved or
 * sent; one nothing came or was billed against is cancelled instead (`NOTHING_TO_CLOSE`).
 */
export const close = command('purchasing-close', z.strictObject({ orgId: id, orderId: id, reason: z.string().trim().max(500).default('') }), async ({ actor, input, requestId }, tx) => {
  const { snap, o } = await readOrder(tx, input.orgId, input.orderId);
  await actor.require('purchasing.manage', input.orgId, o.branchId, tx);
  if (o.status === 'CLOSED') throw errors.conflict('NOT_OPEN', 'This order is already closed.');
  if ((o.status === 'APPROVED' || o.status === 'SENT') && !touched(o)) throw errors.conflict('NOTHING_TO_CLOSE');
  const short = o.lines.filter((l) => stillToCome(l) > 0);
  if (short.length && input.reason.length < 3) throw errors.invalid('Say why the rest won’t come.', 'reason');
  const status = purchaseOrderMachine.assert(o.status, 'CLOSED');
  tx.update(snap.ref, { status, closeReason: input.reason, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'purchase.close',
    entityType: 'purchaseOrder',
    entityId: snap.id,
    branchId: o.branchId,
    reason: input.reason || undefined,
    before: { status: o.status },
    after: { status, short: short.map((l) => `${l.lineId} ${l.title}: ${stillToCome(l)} not received`) },
  });
  return { orderId: snap.id, status };
});

// ------------------------------------------------------------------ reading

const LIST_VIEWS = ['OPEN', 'ALL', ...PURCHASE_ORDER_STATUSES] as const;
/** Orders still to be dealt with: being written, waiting, or with something still to come. */
export const OPEN_STATUSES: PurchaseOrderStatus[] = ['DRAFT', 'PENDING', 'APPROVED', 'SENT', 'PARTLY_RECEIVED'];

/**
 * A branch's orders, newest first: the open ones, all, or one status. `branchId` null: every branch's ("All branches",
 * D181), for someone who sees purchasing at every branch, leaving out branches where Purchasing is off.
 */
export const list = query('purchasing-list', z.strictObject({ orgId: id, branchId: id.nullable(), view: z.enum(LIST_VIEWS).default('OPEN') }), async ({ actor, input }) => {
  const shows = input.branchId ? null : await everyBranch(actor, input.orgId, 'purchasing.view', 'purchasing');
  if (input.branchId) await actor.require('purchasing.view', input.orgId, input.branchId);
  let q: FirebaseFirestore.Query = ordersCol(input.orgId);
  if (input.branchId) q = q.where('branchId', '==', input.branchId);
  if (input.view === 'OPEN') q = q.where('status', 'in', OPEN_STATUSES);
  else if (input.view !== 'ALL') q = q.where('status', '==', input.view);
  const snap = await q.orderBy('createdAt', 'desc').limit(200).get();
  return { orders: snap.docs.filter((d) => !shows || shows(d.get('branchId') as string)).map(orderView) };
});

/** The most orders waiting for a decision that one list shows (the oldest first). */
const TO_APPROVE = 300;

/**
 * Orders waiting for the caller's decision, at every branch they approve at (never their own), the oldest first. The
 * query asks only for what the caller may decide, so a backlog at other branches never fills the list before theirs.
 */
export const toApprove = query('purchasing-toApprove', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('purchasing.approve')) throw errors.forbidden();
  const waiting = ordersCol(input.orgId).where('status', '==', 'PENDING');
  let docs: FirebaseFirestore.QueryDocumentSnapshot[];
  if (coversBranch(branchIds, ALL_BRANCHES)) {
    docs = (await waiting.orderBy('submittedAt').limit(TO_APPROVE).get()).docs;
  } else {
    const chunks: string[][] = [];
    for (let i = 0; i < branchIds.length; i += 30) chunks.push(branchIds.slice(i, i + 30));
    const snaps = await Promise.all(chunks.map((c) => waiting.where('approval.level', '==', 'BRANCH').where('branchId', 'in', c).orderBy('submittedAt').limit(TO_APPROVE).get()));
    const at = (d: FirebaseFirestore.QueryDocumentSnapshot) => (d.get('submittedAt') as FirebaseFirestore.Timestamp | null)?.toMillis() ?? 0;
    docs = snaps
      .flatMap((s) => s.docs)
      .sort((a, b) => at(a) - at(b))
      .slice(0, TO_APPROVE);
  }
  return { orders: docs.filter((d) => (d.data() as PurchaseOrder).createdBy.uid !== actor.uid).map(orderView) };
});

/** One order, with its deliveries, its bills and what the caller may do with it now. */
export const get = query('purchasing-get', z.strictObject({ orgId: id, orderId: id }), async ({ actor, input }) => {
  const snap = await ordersCol(input.orgId).doc(input.orderId).get();
  if (!snap.exists) throw errors.notFound('Purchase order');
  const o = snap.data() as PurchaseOrder;
  await actor.require('purchasing.view', input.orgId, o.branchId);
  const sendable = SENDABLE.includes(o.status);
  const [receipts, bills, manage, raiser, payer, approver, vendor] = await Promise.all([
    snap.ref.collection('receipts').orderBy('at', 'desc').limit(100).get(),
    db.collection(`orgs/${input.orgId}/vendorBills`).where('orderId', '==', snap.id).limit(100).get(),
    actor.can('purchasing.manage', input.orgId, o.branchId),
    actor.can('purchasing.raise', input.orgId, o.branchId),
    actor.can('expenses.pay', input.orgId, o.branchId),
    o.status === 'PENDING' ? mayDecide(actor, input.orgId, o) : Promise.resolve(false),
    sendable ? vendorsCol(input.orgId).doc(o.vendor.id).get() : Promise.resolve(null),
  ]);
  const own = o.createdBy.uid === actor.uid;
  const moved = touched(o);
  // Those who only raise orders send their own, once approved.
  const send = (manage || (raiser && own)) && sendable;
  return {
    order: orderView(snap),
    receipts: receipts.docs.map((r) => {
      const d = r.data();
      return {
        receiptId: r.id,
        source: d.source as string,
        lines: d.lines as unknown[],
        excessReason: (d.excessReason as string) ?? '',
        note: (d.note as string) ?? '',
        by: (d.by as { name: string }).name,
        at: (d.at as FirebaseFirestore.Timestamp | null)?.toDate().toISOString() ?? null,
      };
    }),
    bills: bills.docs.map((b) => billView(b)).sort((a, b) => (a.billDate < b.billDate ? 1 : -1)),
    // Where the order goes by email: the vendor's address as it is now (purchasing-send uses the same), for those who send it.
    sendTo: send ? (vendor?.exists ? ((vendor.get('email') as string | undefined) ?? '') : o.vendor.email) : null,
    // The vendor's phone as it is now, for sending on WhatsApp.
    sendPhone: send ? (vendor?.exists ? ((vendor.get('phone') as string | undefined) ?? '') : o.vendor.phone) : null,
    can: {
      edit: own && (manage || raiser) && o.status === 'DRAFT',
      withdraw: own && o.status === 'PENDING',
      decide: !own && approver,
      send,
      receiveItems: manage && RECEIVING.includes(o.status) && o.lines.some((l) => l.kind === 'OTHER'),
      // Those who pay the branch's bills record them too.
      bill: (manage || payer) && ['APPROVED', 'SENT', 'PARTLY_RECEIVED', 'RECEIVED', 'CLOSED'].includes(o.status),
      cancel: manage && purchaseOrderMachine.canMove(o.status, 'CANCELLED') && !moved,
      // Before anything came or was billed, an order is cancelled rather than closed.
      close: manage && purchaseOrderMachine.canMove(o.status, 'CLOSED') && moved,
    },
  };
});

/** What Receive books offers: the branch's orders still open for deliveries, with the books still to come on each. */
export const receivable = query('purchasing-receivable', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('purchasing.view', input.orgId, input.branchId);
  if (!(await actor.can('copies.manage', input.orgId, input.branchId))) throw errors.forbidden();
  const snap = await ordersCol(input.orgId).where('branchId', '==', input.branchId).where('status', 'in', RECEIVING).orderBy('createdAt', 'desc').limit(100).get();
  return {
    orders: snap.docs
      .map((d) => {
        const o = d.data() as PurchaseOrder;
        const books = o.lines.filter((l: OrderLine) => l.kind === 'BOOK');
        return {
          orderId: d.id,
          number: o.number,
          vendor: o.vendor.name,
          orderDate: o.orderDate,
          expectedOn: o.expectedOn,
          status: o.status,
          lines: books.map((l) => ({
            lineId: l.lineId,
            bookId: l.bookId,
            isbn: l.isbn,
            title: l.title,
            author: l.author,
            quantity: l.quantity,
            receivedQty: l.receivedQty,
            toCome: stillToCome(l),
            unitPriceMinor: l.unitPriceMinor,
            discountBp: l.discountBp,
          })),
        };
      })
      // Only orders with books still to come: one whose books are all in (other items still to come) isn't offered.
      .filter((o) => o.lines.some((l) => l.toCome > 0)),
  };
});
