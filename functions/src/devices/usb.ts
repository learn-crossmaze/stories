/**
 * USB and Bluetooth scanners (docs/DEVICES.md §3). A scanner of this kind types what it reads into the computer it is
 * plugged into, as a keyboard would, so StoryMaze can never see it: this is a list kept by hand, per branch (its name,
 * USB or Bluetooth, the desk it is at, its asset in the register), and what the "Test a scanner" screen showed it reads.
 * Member cards, staff cards and book labels are QR codes, so a scanner that reads barcodes only (a 1-D laser scanner)
 * is marked so, to be replaced by a 2-D imager.
 */
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { assetsCol } from '../core/assetHolders.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import type { Actor } from '../core/rbac.js';
import { id, name, reason } from '../core/schemas.js';
import { staffOf } from '../core/staff.js';
import { usbScannerMachine, type UsbScannerStatus } from '../machines/devices.js';
import { activeBranch, BRANCH_DEVICES_MAX, CONNECTIONS, TEST_RESULTS, usbScannersCol, usbView } from './model.js';

const ctx = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
const text = (max: number) => z.string().trim().max(max).default('');

/**
 * Lists a scanner at a branch, or changes one (`usbScannerId`): its name, USB or Bluetooth, the desk it is at, its make
 * and model, and the scanner in the asset register it is (one of the branch's assets of the Scanner category, not
 * disposed of).
 */
export const save = command(
  'usbScanners-save',
  z.strictObject({
    orgId: id,
    branchId: id,
    usbScannerId: id.nullable().default(null),
    name,
    connection: z.enum(CONNECTIONS),
    desk: text(80),
    model: text(80),
    assetId: id.nullable().default(null),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('devices.manage', input.orgId, input.branchId, tx);
    const [existing, asset] = await Promise.all([
      input.usbScannerId ? tx.get(usbScannersCol(input.orgId).doc(input.usbScannerId)) : null,
      input.assetId ? tx.get(assetsCol(input.orgId).doc(input.assetId)) : null,
    ]);
    if (existing && (!existing.exists || existing.get('status') !== 'IN_USE')) throw errors.notFound('Scanner');
    // A scanner is changed where it is listed: moving one is removing it here and listing it there.
    if (existing && existing.get('branchId') !== input.branchId) throw errors.notFound('Scanner');
    await activeBranch(tx, input.orgId, input.branchId);
    if (asset && (!asset.exists || asset.get('branchId') !== input.branchId || asset.get('category') !== 'SCANNER' || asset.get('status') === 'DISPOSED')) {
      throw errors.invalid("Choose one of this branch's scanners in the asset register that is still in use.", 'assetId');
    }
    const linked = asset ? { assetId: asset.id, tag: asset.get('tag') as string, name: asset.get('name') as string } : null;
    const fields = { name: input.name, connection: input.connection, desk: input.desk, model: input.model, asset: linked };
    const ref = existing ? existing.ref : usbScannersCol(input.orgId).doc();
    if (existing) tx.update(ref, { ...fields, updatedAt: FieldValue.serverTimestamp() });
    else {
      tx.create(ref, {
        orgId: input.orgId,
        branchId: input.branchId,
        ...fields,
        status: usbScannerMachine.start('IN_USE'),
        lastTest: null,
        createdBy: staffOf(actor),
        createdAt: FieldValue.serverTimestamp(),
      });
    }
    recordAudit(tx, ctx(actor, requestId), input.orgId, {
      action: existing ? 'scanner.update' : 'scanner.create',
      entityType: 'usbScanner',
      entityId: ref.id,
      branchId: input.branchId,
      ...(existing
        ? { before: { name: existing.get('name'), connection: existing.get('connection'), desk: existing.get('desk'), asset: (existing.get('asset') as { tag: string } | null)?.tag ?? null } }
        : {}),
      after: { name: input.name, connection: input.connection, desk: input.desk, asset: linked?.tag ?? null },
    });
    return { usbScannerId: ref.id };
  },
);

/** A scanner listed at a branch the caller keeps devices at, in use; read in the transaction. */
async function managedScanner(tx: FirebaseFirestore.Transaction, actor: Actor, orgId: string, scannerId: string) {
  const snap = await tx.get(usbScannersCol(orgId).doc(scannerId));
  if (!snap.exists) throw errors.notFound('Scanner');
  await actor.require('devices.manage', orgId, snap.get('branchId') as string, tx);
  if (snap.get('status') !== 'IN_USE') throw errors.notFound('Scanner');
  return snap;
}

/** Takes a scanner off the list (gone, broken, moved to another branch), with the reason. Its asset stays in the register. */
export const remove = command('usbScanners-remove', z.strictObject({ orgId: id, usbScannerId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const snap = await managedScanner(tx, actor, input.orgId, input.usbScannerId);
  const from = snap.get('status') as UsbScannerStatus;
  tx.update(snap.ref, {
    status: usbScannerMachine.assert(from, 'REMOVED'),
    removedAt: FieldValue.serverTimestamp(),
    removedBy: staffOf(actor),
    removeReason: input.reason,
  });
  recordAudit(tx, ctx(actor, requestId), input.orgId, {
    action: 'scanner.remove',
    entityType: 'usbScanner',
    entityId: snap.id,
    branchId: snap.get('branchId') as string,
    before: { status: from },
    after: { status: 'REMOVED' },
    reason: input.reason,
  });
  return { usbScannerId: snap.id, status: 'REMOVED' };
});

/** Notes what a test on the "Test a scanner" screen showed: it reads QR codes, or barcodes only. */
export const recordTest = command('usbScanners-recordTest', z.strictObject({ orgId: id, usbScannerId: id, result: z.enum(TEST_RESULTS) }), async ({ actor, input, requestId }, tx) => {
  const snap = await managedScanner(tx, actor, input.orgId, input.usbScannerId);
  const lastTest = { result: input.result, at: new Date().toISOString(), by: staffOf(actor) };
  tx.update(snap.ref, { lastTest, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, ctx(actor, requestId), input.orgId, {
    action: 'scanner.tested',
    entityType: 'usbScanner',
    entityId: snap.id,
    branchId: snap.get('branchId') as string,
    after: { result: input.result },
  });
  return { usbScannerId: snap.id, lastTest };
});

/** A branch's scanners in use, by desk and name. */
export const list = query('usbScanners-list', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('devices.manage', input.orgId, input.branchId);
  const snap = await usbScannersCol(input.orgId).where('branchId', '==', input.branchId).where('status', '==', 'IN_USE').limit(BRANCH_DEVICES_MAX).get();
  const scanners = snap.docs.map(usbView).sort((a, b) => a.desk.localeCompare(b.desk) || a.name.localeCompare(b.name));
  return { scanners };
});

/** The branch's scanners in the asset register, not disposed of, to link one (tag and name only). */
export const assetChoices = query('usbScanners-assets', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('devices.manage', input.orgId, input.branchId);
  const snap = await assetsCol(input.orgId).where('branchId', '==', input.branchId).where('category', '==', 'SCANNER').limit(BRANCH_DEVICES_MAX).get();
  const assets = snap.docs
    .filter((d) => d.get('status') !== 'DISPOSED')
    .map((d) => ({ assetId: d.id, tag: d.get('tag') as string, name: d.get('name') as string }))
    .sort((a, b) => a.tag.localeCompare(b.tag));
  return { assets };
});
