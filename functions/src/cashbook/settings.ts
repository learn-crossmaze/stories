// Cash at branch settings (Master control → Cash at branch; docs/CASHBOOK.md §5): how long a branch may hold its cash,
// and how much, before it is reminded to hand it over (held.ts), and how often the reminder comes back.
import { type DocumentSnapshot, FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { db } from '../core/firebase.js';
import { id } from '../core/schemas.js';
import { MAX_AMOUNT } from './model.js';

export interface CashSettings {
  /** Days a branch may hold cash before it is reminded to hand it over (0: no limit by days). */
  holdDays: number;
  /** The most cash a drawer may hold before the reminder, in paise (0: no limit by amount). */
  holdLimitMinor: number;
  /** Days between two reminders while a branch holds too much, or too long. */
  remindEveryDays: number;
}

/** As LITMUS has them, and as the owner agreed for StoryMaze: 7 days or ₹25,000, reminded every 3 days. */
export const DEFAULT_CASH_SETTINGS: CashSettings = { holdDays: 7, holdLimitMinor: 2_500_000, remindEveryDays: 3 };

export const cashSettingsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/cash`);

export function cashSettingsOf(snap: DocumentSnapshot | undefined): CashSettings {
  const n = (k: keyof CashSettings) => {
    const v = snap?.exists ? (snap.get(k) as unknown) : undefined;
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : DEFAULT_CASH_SETTINGS[k];
  };
  return { holdDays: n('holdDays'), holdLimitMinor: n('holdLimitMinor'), remindEveryDays: Math.max(1, n('remindEveryDays')) };
}

/** The organization's settings and the standard ones. */
export const get = query('cash-settings', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await actor.require('config.manage', input.orgId);
  return { settings: cashSettingsOf(await cashSettingsRef(input.orgId).get()), defaults: DEFAULT_CASH_SETTINGS };
});

const settingsSchema = z.strictObject({
  orgId: id,
  holdDays: z.number().int().min(0).max(90),
  holdLimitMinor: z.number().int('must be in paise').min(0).max(MAX_AMOUNT),
  remindEveryDays: z.number().int().min(1).max(30),
});

/** Saves the organization's limits; the next morning's reminders follow them. */
export const save = command('cash-saveSettings', settingsSchema, async ({ actor, input, requestId }, tx) => {
  await actor.require('config.manage', input.orgId, undefined, tx);
  const doc = await tx.get(cashSettingsRef(input.orgId));
  const before = cashSettingsOf(doc);
  const after: CashSettings = { holdDays: input.holdDays, holdLimitMinor: input.holdLimitMinor, remindEveryDays: input.remindEveryDays };
  tx.set(cashSettingsRef(input.orgId), { ...after, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, { merge: true });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'config.cash',
    entityType: 'config',
    entityId: 'cash',
    before,
    after,
  });
  return { settings: after };
});
