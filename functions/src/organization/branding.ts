// Master control → Branding: the organization's logo, brand colour and short name (core/branding.ts says where they
// show). Owners set them (`config.manage`, which counts only with all branches).
import { randomUUID } from 'node:crypto';

import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { brandColor, brandingOf, brandShortName, LOGO_TYPES, MAX_LOGO_BYTES } from '../core/branding.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { db } from '../core/firebase.js';
import type { Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { bucket, downloadUrl } from '../core/storage.js';
import { deleteFile, stagedCommand, storeNew } from '../hr/staged.js';

const orgRef = (orgId: string) => db.doc(`orgs/${orgId}`);

async function loadOrg(actor: Actor, orgId: string, tx: Transaction) {
  await actor.require('config.manage', orgId, undefined, tx);
  const snap = await tx.get(orgRef(orgId));
  if (!snap.exists) throw errors.notFound('Organisation');
  return snap;
}

/** The short name and brand colour (an empty short name or a null colour: StoryMaze's own). */
export const setBranding = command('orgs-setBranding', z.strictObject({ orgId: id, shortName: brandShortName, color: brandColor.nullable() }), async ({ actor, input, requestId }, tx) => {
  const snap = await loadOrg(actor, input.orgId, tx);
  const { shortName, color } = brandingOf(snap);
  const after = { shortName: input.shortName || null, color: input.color };
  tx.update(snap.ref, { 'branding.shortName': after.shortName, 'branding.color': after.color, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'org.branding',
    entityType: 'org',
    entityId: input.orgId,
    before: { shortName, color },
    after,
  });
  return { orgId: input.orgId, ...after };
});

/**
 * Sets (image: base64 PNG or JPEG) or removes (image: null) the logo. The file is checked by its first bytes and its
 * size, stored once under a fresh name before the transaction (hr/staged.ts) with a public download link, as book
 * covers are: the logo is shown on members' cards and the website's member area, so it is not private. The previous
 * file is deleted once the change has committed.
 */
export const setLogo = stagedCommand(
  'orgs-setLogo',
  z.strictObject({
    orgId: id,
    image: z
      .string()
      .max(Math.ceil((MAX_LOGO_BYTES * 4) / 3) + 4)
      .nullable(),
  }),
  async ({ actor, input }) => {
    // Checked first, also for a removal that stages nothing: a step before the transaction must decide who is asking.
    await db.runTransaction((tx) => loadOrg(actor, input.orgId, tx), { readOnly: true });
    if (input.image === null) return { value: null, discard: async () => {} };
    const bytes = Buffer.from(input.image, 'base64');
    const kind = LOGO_TYPES.find((t) => t.matches(bytes));
    if (!kind) throw errors.invalid('The logo must be a PNG or JPEG image.');
    if (bytes.length > MAX_LOGO_BYTES) throw errors.invalid(`The logo is too large (${MAX_LOGO_BYTES / 1000} KB at most).`);
    const token = randomUUID();
    const file = await storeNew(filePath('logo', { orgId: input.orgId, file: `${randomUUID()}.${kind.ext}` }), bytes, kind.type, {
      cacheControl: 'public, max-age=31536000, immutable',
      metadata: { firebaseStorageDownloadTokens: token },
    });
    return { value: { logoUrl: downloadUrl(file.bucket.name, file.name, token), logoPath: file.name }, discard: () => deleteFile(file) };
  },
  async ({ actor, input, requestId }, tx, logo) => {
    const snap = await loadOrg(actor, input.orgId, tx);
    const before = brandingOf(snap);
    if (!logo && !before.logoPath) return { orgId: input.orgId, logoUrl: null, previousPath: null };
    tx.update(snap.ref, { 'branding.logoUrl': logo?.logoUrl ?? null, 'branding.logoPath': logo?.logoPath ?? null, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: logo ? 'org.logo.set' : 'org.logo.remove',
      entityType: 'org',
      entityId: input.orgId,
      before: { logoUrl: before.logoUrl },
      after: { logoUrl: logo?.logoUrl ?? null },
    });
    return { orgId: input.orgId, logoUrl: logo?.logoUrl ?? null, previousPath: before.logoPath === logo?.logoPath ? null : before.logoPath };
  },
  // Deleting a file already gone is no error, so running this again changes nothing.
  async ({ previousPath }) => {
    if (previousPath) await bucket().file(previousPath).delete({ ignoreNotFound: true });
  },
);
