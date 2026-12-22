// Moving stock by hand (docs/STOCK.md §2–4): receiving it (against a purchase order when Purchasing is on), using it
// as the branch's own supplies, writing it off with a reason, sending it to another branch, and counting it.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { requireModuleAt } from '../core/modules.js';
import type { Actor } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { RECEIVING } from '../machines/purchasing.js';
import { stockTransferMachine } from '../machines/stock.js';
import { BranchStock } from './ledger.js';
import { countsCol, iso, lines, loadItems, MAX_COUNT_LINES, MAX_LINES, MAX_QTY, qty, type StockItem, transfersCol } from './model.js';

const doer = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
const note = z.string().trim().max(300).default('');

/** Purchase orders stock can be received against: purchasing's own (approved, sent, or partly received; never one received in full). */
const RECEIVABLE = new Set<string>(RECEIVING);

/** Refuses an archived item for a move that brings stock in or sends it on (using up or writing off what is left is fine). */
function requireActive(items: Map<string, StockItem>) {
  for (const i of items.values()) if (i.status !== 'ACTIVE') throw errors.conflict('ITEM_INACTIVE', `${i.name} is archived. Make it active again under Items first.`);
}

/** Refuses a branch that isn't there or is archived. */
async function requireBranch(tx: FirebaseFirestore.Transaction, orgId: string, branchId: string) {
  const b = await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`));
  if (!b.exists) throw errors.notFound('Branch');
  if (b.get('status') === 'ARCHIVED') throw errors.conflict('BRANCH_ARCHIVED');
  return b;
}

/**
 * Stock received at a branch, optionally against a purchase order of that branch (its number is kept on each move;
 * Purchasing must be on there). Books are received on their own screen (inventory/); this is for items.
 */
export const receive = command('stock-receive', z.strictObject({ orgId: id, branchId: id, lines: lines(MAX_LINES), purchaseOrderId: id.optional(), note }), async ({ actor, input, requestId }, tx) => {
  await actor.require('stock.manage', input.orgId, input.branchId, tx);
  await requireBranch(tx, input.orgId, input.branchId);
  let poNumber: string | null = null;
  if (input.purchaseOrderId) {
    await requireModuleAt(input.orgId, 'purchasing', input.branchId, actor);
    const po = await tx.get(db.doc(`orgs/${input.orgId}/purchaseOrders/${input.purchaseOrderId}`));
    if (!po.exists || po.get('branchId') !== input.branchId) throw errors.notFound('Purchase order');
    if (!RECEIVABLE.has(po.get('status') as string)) throw errors.invalid('Stock is received against an approved or sent order.', 'purchaseOrderId');
    poNumber = po.get('number') as string;
  }
  const items = await loadItems(
    tx,
    input.orgId,
    input.lines.map((l) => l.itemId),
  );
  requireActive(items);
  const stock = await BranchStock.read(tx, input.orgId, input.branchId, items);
  const ref = { purchaseOrderId: input.purchaseOrderId ?? null, purchaseOrderNumber: poNumber };
  for (const l of input.lines) stock.apply({ itemId: l.itemId, kind: 'RECEIVED', onHand: l.qty, note: input.note, ref }, actor);
  stock.write(tx);
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'stock.receive',
    entityType: 'stock',
    entityId: input.branchId,
    branchId: input.branchId,
    after: { lines: input.lines.map((l) => ({ sku: items.get(l.itemId)!.sku, qty: l.qty })), purchaseOrderNumber: poNumber },
  });
  return { lines: input.lines.map((l) => ({ itemId: l.itemId, onHand: stock.balance(l.itemId).onHand })) };
});

/**
 * Stock taken out at a branch: used as its own supplies (with a note) or written off as damaged, lost or expired (with
 * a reason, for those who may write stock off). Below what is there only with a reason why (`shortReason`), by those
 * who may write stock off.
 */
export const adjust = command(
  'stock-adjust',
  z
    .strictObject({
      orgId: id,
      branchId: id,
      itemId: id,
      kind: z.enum(['USED', 'WRITTEN_OFF']),
      qty,
      note,
      reason: reason.optional(),
      shortReason: reason.optional(),
    })
    .refine((v) => v.kind !== 'WRITTEN_OFF' || !!v.reason, { message: 'Please give a reason.', path: ['reason'] }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require(input.kind === 'WRITTEN_OFF' ? 'stock.writeOff' : 'stock.manage', input.orgId, input.branchId, tx);
    if (input.shortReason) await actor.require('stock.writeOff', input.orgId, input.branchId, tx);
    const items = await loadItems(tx, input.orgId, [input.itemId]);
    const stock = await BranchStock.read(tx, input.orgId, input.branchId, items);
    const before = stock.balance(input.itemId).onHand;
    stock.apply({ itemId: input.itemId, kind: input.kind, onHand: -input.qty, note: input.reason ?? input.note, shortReason: input.shortReason ?? null }, actor);
    stock.write(tx);
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: input.kind === 'WRITTEN_OFF' ? 'stock.writeOff' : 'stock.use',
      entityType: 'stockItem',
      entityId: input.itemId,
      branchId: input.branchId,
      reason: input.reason ?? input.shortReason ?? null,
      before: { onHand: before },
      after: { onHand: stock.balance(input.itemId).onHand, qty: input.qty, ...(input.shortReason ? { shortReason: input.shortReason } : {}) },
    });
    return { itemId: input.itemId, onHand: stock.balance(input.itemId).onHand };
  },
);

// ------------------------------------------------------------------ transfers between branches

/** Stock sent from one branch to another: out of the sending branch now, into the other when it is received there. */
export const transfer = command(
  'stock-transfer',
  z.strictObject({ orgId: id, fromBranchId: id, toBranchId: id, lines: lines(MAX_LINES), note, shortReason: reason.optional() }).refine((v) => v.fromBranchId !== v.toBranchId, {
    message: 'Choose another branch to send it to.',
    path: ['toBranchId'],
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('stock.manage', input.orgId, input.fromBranchId, tx);
    if (input.shortReason) await actor.require('stock.writeOff', input.orgId, input.fromBranchId, tx);
    const to = await requireBranch(tx, input.orgId, input.toBranchId);
    const items = await loadItems(
      tx,
      input.orgId,
      input.lines.map((l) => l.itemId),
    );
    requireActive(items);
    const stock = await BranchStock.read(tx, input.orgId, input.fromBranchId, items);
    const ref = transfersCol(input.orgId).doc();
    for (const l of input.lines)
      stock.apply({ itemId: l.itemId, kind: 'TRANSFER_OUT', onHand: -l.qty, note: input.note, ref: { stockTransferId: ref.id }, shortReason: input.shortReason ?? null }, actor);
    stock.write(tx);
    const sent = input.lines.map((l) => ({ itemId: l.itemId, sku: items.get(l.itemId)!.sku, name: items.get(l.itemId)!.name, qty: l.qty }));
    tx.create(ref, {
      fromBranchId: input.fromBranchId,
      toBranchId: input.toBranchId,
      toBranchName: (to.get('name') as string) ?? '',
      lines: sent,
      note: input.note,
      status: stockTransferMachine.start('SENT'),
      sentBy: actor.uid,
      sentAt: FieldValue.serverTimestamp(),
      receivedBy: null,
      receivedAt: null,
    });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'stock.transfer',
      entityType: 'stockTransfer',
      entityId: ref.id,
      branchId: input.fromBranchId,
      after: { toBranchId: input.toBranchId, lines: sent.map((l) => ({ sku: l.sku, qty: l.qty })), ...(input.shortReason ? { shortReason: input.shortReason } : {}) },
    });
    return { stockTransferId: ref.id, status: 'SENT' as const };
  },
);

/** Loads a transfer still on its way (anything else: refused). */
async function sentTransfer(tx: FirebaseFirestore.Transaction, orgId: string, transferId: string) {
  const ref = transfersCol(orgId).doc(transferId);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Transfer');
  return { ref, t: snap.data() as { fromBranchId: string; toBranchId: string; status: string; lines: { itemId: string; sku: string; qty: number }[] } };
}

/** A transfer received at the branch it was sent to: the stock goes into that branch. */
export const receiveTransfer = command('stock-receiveTransfer', z.strictObject({ orgId: id, stockTransferId: id }), async ({ actor, input, requestId }, tx) => {
  const { ref, t } = await sentTransfer(tx, input.orgId, input.stockTransferId);
  await actor.require('stock.manage', input.orgId, t.toBranchId, tx);
  if (t.status !== 'SENT') throw errors.conflict('TRANSFER_NOT_SENT');
  const items = await loadItems(
    tx,
    input.orgId,
    t.lines.map((l) => l.itemId),
  );
  const stock = await BranchStock.read(tx, input.orgId, t.toBranchId, items);
  for (const l of t.lines) stock.apply({ itemId: l.itemId, kind: 'TRANSFER_IN', onHand: l.qty, ref: { stockTransferId: ref.id } }, actor);
  stock.write(tx);
  tx.update(ref, { status: stockTransferMachine.assert(t.status, 'RECEIVED', { action: 'stock.transferReceive' }), receivedBy: actor.uid, receivedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'stock.transferReceive',
    entityType: 'stockTransfer',
    entityId: ref.id,
    branchId: t.toBranchId,
    before: { status: 'SENT' },
    after: { status: 'RECEIVED' },
  });
  return { stockTransferId: ref.id, status: 'RECEIVED' as const };
});

/** A transfer taken back before it was received (sent by mistake): the stock goes back to the sending branch. */
export const cancelTransfer = command('stock-cancelTransfer', z.strictObject({ orgId: id, stockTransferId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { ref, t } = await sentTransfer(tx, input.orgId, input.stockTransferId);
  await actor.require('stock.manage', input.orgId, t.fromBranchId, tx);
  if (t.status !== 'SENT') throw errors.conflict('TRANSFER_NOT_SENT');
  const items = await loadItems(
    tx,
    input.orgId,
    t.lines.map((l) => l.itemId),
  );
  const stock = await BranchStock.read(tx, input.orgId, t.fromBranchId, items);
  for (const l of t.lines) stock.apply({ itemId: l.itemId, kind: 'TRANSFER_BACK', onHand: l.qty, note: input.reason, ref: { stockTransferId: ref.id } }, actor);
  stock.write(tx);
  tx.update(ref, {
    status: stockTransferMachine.assert(t.status, 'CANCELLED', { action: 'stock.transferCancel' }),
    cancelledBy: actor.uid,
    cancelledAt: FieldValue.serverTimestamp(),
    cancelReason: input.reason,
  });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'stock.transferCancel',
    entityType: 'stockTransfer',
    entityId: ref.id,
    branchId: t.fromBranchId,
    reason: input.reason,
    before: { status: 'SENT' },
    after: { status: 'CANCELLED' },
  });
  return { stockTransferId: ref.id, status: 'CANCELLED' as const };
});

/** Transfers a branch sent or is to receive, newest first. */
export const transfers = query('stock-transfers', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('stock.view', input.orgId, input.branchId);
  const [out, inn] = await Promise.all([
    transfersCol(input.orgId).where('fromBranchId', '==', input.branchId).orderBy('sentAt', 'desc').limit(50).get(),
    transfersCol(input.orgId).where('toBranchId', '==', input.branchId).orderBy('sentAt', 'desc').limit(50).get(),
  ]);
  const row = (d: FirebaseFirestore.QueryDocumentSnapshot) => ({
    id: d.id,
    fromBranchId: d.get('fromBranchId') as string,
    toBranchId: d.get('toBranchId') as string,
    status: d.get('status') as string,
    lines: d.get('lines') as { itemId: string; sku: string; name: string; qty: number }[],
    note: (d.get('note') as string) ?? '',
    sentAt: iso(d.get('sentAt')),
    receivedAt: iso(d.get('receivedAt')),
    cancelReason: (d.get('cancelReason') as string | undefined) ?? null,
  });
  return { transfers: [...out.docs, ...inn.docs].map(row).sort((a, b) => (b.sentAt ?? '').localeCompare(a.sentAt ?? '')) };
});

// ------------------------------------------------------------------ counts

/**
 * A stock count at a branch: what was counted of each item. Each difference from what the system says becomes a move
 * (COUNT), and the count is kept with what was expected and found. A difference needs a reason; fewer than paid shop
 * orders hold is refused (those orders first).
 */
export const count = command(
  'stock-count',
  z.strictObject({
    orgId: id,
    branchId: id,
    lines: z
      .array(z.strictObject({ itemId: id, counted: z.number().int().min(0).max(MAX_QTY) }))
      .min(1)
      .max(MAX_COUNT_LINES)
      .refine((l) => new Set(l.map((x) => x.itemId)).size === l.length, 'list each item once'),
    reason: reason.optional(),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('stock.manage', input.orgId, input.branchId, tx);
    const items = await loadItems(
      tx,
      input.orgId,
      input.lines.map((l) => l.itemId),
    );
    const stock = await BranchStock.read(tx, input.orgId, input.branchId, items);
    const ref = countsCol(input.orgId).doc();
    const counted = input.lines.map((l) => {
      const b = stock.balance(l.itemId);
      return { itemId: l.itemId, sku: items.get(l.itemId)!.sku, name: items.get(l.itemId)!.name, expected: b.onHand, counted: l.counted, difference: l.counted - b.onHand, held: b.held };
    });
    const differences = counted.filter((c) => c.difference !== 0);
    if (differences.length && !input.reason) throw errors.invalid('Some numbers differ from the stock on record. Say why (a reason).', 'reason');
    const below = counted.find((c) => c.counted < c.held);
    if (below)
      throw errors.conflict(
        'STOCK_COUNT_BELOW_HELD',
        `${below.counted} of ${below.name} were counted, but ${below.held} are held for shop orders (being paid for, or paid and not handed over yet). Wait a few minutes for payments under way to finish, or hand over or cancel those orders, then count again.`,
      );
    for (const c of differences) stock.apply({ itemId: c.itemId, kind: 'COUNT', onHand: c.difference, note: input.reason, ref: { countId: ref.id }, shortReason: input.reason ?? null }, actor);
    stock.write(tx);
    tx.create(ref, {
      branchId: input.branchId,
      lines: counted.map(({ held: _held, ...c }) => c),
      differences: differences.length,
      reason: input.reason ?? '',
      by: actor.uid,
      at: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'stock.count',
      entityType: 'stockCount',
      entityId: ref.id,
      branchId: input.branchId,
      reason: input.reason ?? null,
      after: { items: counted.length, differences: differences.map((c) => ({ sku: c.sku, expected: c.expected, counted: c.counted })) },
    });
    return { countId: ref.id, differences: differences.length };
  },
);

/** A branch's counts, newest first. */
export const counts = query('stock-counts', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('stock.view', input.orgId, input.branchId);
  const snap = await countsCol(input.orgId).where('branchId', '==', input.branchId).orderBy('at', 'desc').limit(50).get();
  return {
    counts: snap.docs.map((d) => ({
      id: d.id,
      at: iso(d.get('at')),
      by: d.get('by') as string,
      reason: (d.get('reason') as string) ?? '',
      differences: d.get('differences') as number,
      lines: d.get('lines') as { itemId: string; sku: string; name: string; expected: number; counted: number; difference: number }[],
    })),
  };
});
