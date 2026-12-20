// Moving stock (docs/STOCK.md §2): every action that changes an item's stock at a branch goes through here, so each
// change writes its balance and a move with what was there after, and the rules hold everywhere: stock never goes
// below zero, nor below what shop orders hold (being paid for, or paid and not handed over), unless whoever moves it
// gives a reason (and may write stock off); low stock is marked once each time it falls to its level, for the stock
// job to tell staff.
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';

import { errors, type RuleReason } from '../core/errors.js';
import type { Actor } from '../core/rbac.js';
import { available, type Balance, balanceRef, levelOf, type MoveKind, movesCol, type StockItem } from './model.js';

interface Held {
  ref: FirebaseFirestore.DocumentReference;
  balance: Balance;
  item: StockItem;
  itemId: string;
  changed: boolean;
}

export interface MoveRef {
  purchaseOrderId?: string | null;
  purchaseOrderNumber?: string | null;
  stockTransferId?: string | null;
  countId?: string | null;
  shopOrderId?: string | null;
  shopOrderNumber?: string | null;
}

export interface Change {
  itemId: string;
  /** The move recorded (null: only what is held changes, which is not a move of stock). */
  kind: MoveKind | null;
  /** The change to what is on the shelf (negative: out). */
  onHand: number;
  /** The change to what shop orders hold (negative: released or sold from the hold). */
  held?: number;
  note?: string;
  ref?: MoveRef;
  /**
   * Why stock may go below zero (or below what is held) this time: a count found less than the system says, a sale
   * of something on the shelf that was never received. Without one such a change is refused.
   */
  shortReason?: string | null;
  /** The refusal when there is too little (default STOCK_SHORT; a shop order says SOLD_OUT). */
  shortRefusal?: RuleReason;
}

/**
 * One branch's balances for the items a change touches: read them all first (`read`), then apply each change
 * (`apply`, which refuses before anything is written), then `write` them in the same transaction.
 */
export class BranchStock {
  private readonly rows = new Map<string, Held>();
  private readonly moves: { data: Record<string, unknown> }[] = [];

  private constructor(
    readonly orgId: string,
    readonly branchId: string,
  ) {}

  /** Reads the balances of these items at the branch (none yet: an empty one). */
  static async read(tx: Transaction, orgId: string, branchId: string, items: Map<string, StockItem>): Promise<BranchStock> {
    const s = new BranchStock(orgId, branchId);
    const ids = [...items.keys()];
    const snaps = ids.length ? await tx.getAll(...ids.map((i) => balanceRef(orgId, branchId, i))) : [];
    snaps.forEach((snap, n) => {
      const item = items.get(ids[n])!;
      const balance: Balance = snap.exists
        ? (snap.data() as Balance)
        : { branchId, itemId: ids[n], sku: item.sku, name: item.name, onHand: 0, held: 0, lowLevel: null, low: false, lowSince: null, alertDue: false };
      s.rows.set(ids[n], { ref: snap.ref, balance: { ...balance }, item, itemId: ids[n], changed: false });
    });
    return s;
  }

  /** An item's balance as it stands after the changes applied so far. */
  balance(itemId: string): Balance {
    const row = this.rows.get(itemId);
    if (!row) throw new Error(`stock: ${itemId} was not read`);
    return row.balance;
  }

  /** Applies a change (refusing it when there is too little and no reason was given); nothing is written yet. */
  apply(c: Change, actor: Pick<Actor, 'uid'> | null): void {
    const row = this.rows.get(c.itemId);
    if (!row) throw new Error(`stock: ${c.itemId} was not read`);
    const b = row.balance;
    const onHand = b.onHand + c.onHand;
    const held = b.held + (c.held ?? 0);
    if (held < 0) throw errors.conflict('NOT_HELD');
    const short = onHand < 0 || onHand - held < 0;
    // Taking stock out (or holding it) is what can make it short; a change that only adds never is refused.
    if (short && (c.onHand < 0 || (c.held ?? 0) > 0) && !c.shortReason) {
      const there = Math.max(0, available(b));
      throw errors.conflict(c.shortRefusal ?? 'STOCK_SHORT', c.shortRefusal ? undefined : `Only ${there} of ${row.item.name} can be taken at this branch.`);
    }
    b.onHand = onHand;
    b.held = held;
    b.sku = row.item.sku;
    b.name = row.item.name;
    const level = levelOf(b, row.item);
    const low = level > 0 && available(b) <= level;
    if (low && !b.low) {
      b.low = true;
      b.lowSince = Timestamp.now();
      b.alertDue = true;
    } else if (!low) {
      b.low = false;
      b.lowSince = null;
      b.alertDue = false;
    }
    row.changed = true;
    if (c.kind) {
      this.moves.push({
        data: {
          branchId: this.branchId,
          itemId: c.itemId,
          sku: row.item.sku,
          name: row.item.name,
          kind: c.kind,
          qty: c.onHand,
          onHandAfter: onHand,
          note: c.note ?? '',
          shortReason: short ? (c.shortReason ?? null) : null,
          ref: c.ref ?? {},
          by: actor?.uid ?? 'system',
        },
      });
    }
  }

  /** Sets the branch's own low-stock level for an item (null: the item's), judging low again. */
  setLevel(itemId: string, lowLevel: number | null): void {
    const row = this.rows.get(itemId)!;
    row.balance.lowLevel = lowLevel;
    this.apply({ itemId, kind: null, onHand: 0 }, null);
  }

  /** Writes every changed balance and the moves (writes only). */
  write(tx: Transaction): void {
    for (const row of this.rows.values()) {
      if (row.changed) tx.set(row.ref, { ...row.balance, updatedAt: FieldValue.serverTimestamp() });
    }
    for (const m of this.moves) tx.create(movesCol(this.orgId).doc(), { ...m.data, at: FieldValue.serverTimestamp() });
  }
}
