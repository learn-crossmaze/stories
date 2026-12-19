import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { mapsFor } from '../core/maps.js';
import { holds, type Membership } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { inspectSecret, sealSecret } from '../core/secrets.js';
import { COURIER_KEYS, COURIERS, type CourierKey } from './couriers.js';
import { courierKeyField, DEFAULT_SETTINGS, type DeliverySettings, newWebhookToken, privateRef, settingsOf, settingsSchema } from './model.js';

// Settings → Delivery, per branch (docs/DELIVERY.md §1): fee, PIN codes, time
// slots, the branch's map location, and the ways it delivers — its own staff,
// other couriers updated by hand, and courier apps booked by API (Porter).

/** Where couriers send status updates for this branch. */
const webhookPath = (orgId: string, branchId: string, token: string) =>
  `deliveryWebhook?o=${encodeURIComponent(orgId)}&b=${encodeURIComponent(branchId)}&t=${token}`;

/**
 * The branch's delivery settings (no secrets), the couriers Stories supports,
 * and who can deliver (staff at the branch who do or manage deliveries). The webhook URL is shown to those who configure delivery.
 */
export const settings = query('deliveries-settings', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  const configure = await actor.can('delivery.configure', input.orgId, input.branchId);
  if (!configure) await actor.require('delivery.manage', input.orgId, input.branchId);
  const [branch, secret, staff] = await Promise.all([
    db.doc(`orgs/${input.orgId}/branches/${input.branchId}`).get(),
    privateRef(input.orgId, input.branchId).get(),
    db.collectionGroup('memberships').where('orgId', '==', input.orgId).where('status', '==', 'ACTIVE').limit(300).get(),
  ]);
  if (!branch.exists) throw errors.notFound('Branch');
  const riders = staff.docs
    .filter((m) => {
      const branches = (m.get('branchIds') as string[]) ?? [];
      return (branches.includes('*') || branches.includes(input.branchId)) && (holds(m.data() as Membership, 'delivery.execute') || holds(m.data() as Membership, 'delivery.manage'));
    })
    .map((m) => ({
      uid: m.ref.parent.parent!.id,
      name: (m.get('displayName') as string | null) || (m.get('email') as string),
      delivery: holds(m.data() as Membership, 'delivery.execute'),
    }))
    .sort((a, b) => Number(b.delivery) - Number(a.delivery) || a.name.localeCompare(b.name));
  // Opened only for those who configure delivery. A saved value that no longer opens (sealed with another key, or
  // copied from elsewhere) is flagged instead of failing the page: the next save asks for the courier keys again and
  // makes a new webhook URL.
  const token = configure ? inspectSecret(secret, 'webhookToken') : null;
  const unreadable = configure && [token, ...COURIER_KEYS.map((k) => inspectSecret(secret, courierKeyField(k)))].some((s) => s?.unopenable);
  return {
    settings: settingsOf(branch),
    couriers: COURIER_KEYS.map((k) => ({ key: k, label: COURIERS[k].label, kinds: COURIERS[k].kinds })),
    riders,
    webhook: token?.value ? webhookPath(input.orgId, input.branchId, token.value) : null,
    secretsUnreadable: unreadable,
    canConfigure: configure,
    // Whether Google Maps works at this branch (a key saved and on, and the Delivery maps module On): address search,
    // fees by distance and the route order use it; without it they fall back (docs/DELIVERY.md §8).
    maps: (await mapsFor(input.orgId, input.branchId)) !== null,
  };
});

export const saveSettings = command(
  'deliveries-saveSettings',
  z.strictObject({ orgId: id, branchId: id, ...settingsSchema }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('delivery.configure', input.orgId, input.branchId, tx);
    const ref = db.doc(`orgs/${input.orgId}/branches/${input.branchId}`);
    const secretRef = privateRef(input.orgId, input.branchId);
    const [branch, secret] = await Promise.all([tx.get(ref), tx.get(secretRef)]);
    if (!branch.exists || branch.get('status') !== 'ACTIVE') throw errors.notFound('Branch');
    const before = settingsOf(branch);

    const couriers: DeliverySettings['couriers'] = {};
    const keys: Record<string, { apiKey: string }> = {};
    for (const k of COURIER_KEYS) {
      const c = input.couriers[k];
      // Left blank: the saved key is kept. One that no longer opens (another sealing key) is dropped, so a courier
      // switched on asks for it again.
      const saved = c?.apiKey ? null : inspectSecret(secret, courierKeyField(k));
      const apiKey = c?.apiKey || (saved?.value ?? '');
      if (!c && !apiKey) continue;
      if (c?.enabled && !apiKey) {
        throw errors.invalid(`${saved?.unopenable ? `The saved ${COURIERS[k].label} API key can't be read any more. ` : ''}Paste the ${COURIERS[k].label} API key to switch it on.`);
      }
      if (c?.enabled && !input.location) throw errors.invalid(`${COURIERS[k].label} needs the branch’s map location (pickup point).`);
      couriers[k as CourierKey] = { enabled: !!c?.enabled, environment: c?.environment ?? 'LIVE', hasKey: !!apiKey };
      // Sealed on every save, so a key kept from before sealing (plaintext) is sealed now too.
      if (apiKey) keys[k] = { apiKey: sealSecret(apiKey, secretRef, courierKeyField(k)) };
    }
    const anyWay = input.methods.OWN || input.methods.MANUAL || Object.values(couriers).some((c) => c?.enabled);
    if (input.enabled && !anyWay) throw errors.invalid('Switch on at least one way to deliver.');

    const next: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      enabled: input.enabled,
      feeMinor: input.feeMinor,
      pincodes: [...new Set(input.pincodes)].sort(),
      slots: input.slots,
      location: input.location,
      methods: input.methods,
      couriers,
      feeBands: [...input.feeBands].sort((a, b) => a.upToKm - b.upToKm),
      handoverCode: input.handoverCode,
    };
    // Fees by distance are measured from the branch: without its location they could never apply.
    if (next.feeBands.length && !input.location) throw errors.invalid('Fees by distance are measured from the branch: set its map location first.', 'location');
    tx.update(ref, { delivery: { ...next, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid }, updatedAt: FieldValue.serverTimestamp() });
    tx.set(secretRef, {
      couriers: keys,
      // One that no longer opens is replaced: the page then shows the new URL to give the courier.
      webhookToken: sealSecret(inspectSecret(secret, 'webhookToken').value ?? newWebhookToken(), secretRef, 'webhookToken'),
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'branch.delivery', entityType: 'branch', entityId: input.branchId, branchId: input.branchId,
      before: { enabled: before.enabled, feeMinor: before.feeMinor, feeBands: before.feeBands, handoverCode: before.handoverCode, methods: before.methods, couriers: Object.keys(before.couriers) },
      after: {
        enabled: next.enabled, feeMinor: next.feeMinor, feeBands: next.feeBands, handoverCode: next.handoverCode, methods: next.methods, pincodes: next.pincodes.length, slots: next.slots,
        couriers: Object.fromEntries(Object.entries(couriers).map(([k, c]) => [k, { enabled: c!.enabled, environment: c!.environment, keyChanged: !!input.couriers[k as CourierKey]?.apiKey }])),
      },
    });
    return { saved: true };
  },
);
