// Master control → Branding → Tax registration: the name the organization is registered under with the Income-tax
// department, its PAN and its TAN (core/orgTax.ts says who reads them). Owners set them (`config.manage`, which counts
// only with all branches), whatever modules are on: the organization keeps them, not TDS or purchasing.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { orgTaxOf, PAN_RE, TAN_RE } from '../core/orgTax.js';
import { id } from '../core/schemas.js';

const schema = z.strictObject({
  orgId: id,
  legalName: z.string().trim().max(120),
  pan: z.string().trim().toUpperCase().regex(PAN_RE, 'must be a PAN: 5 letters, 4 digits, a letter, like AABCS1234F').or(z.literal('')),
  tan: z.string().trim().toUpperCase().regex(TAN_RE, 'must be a TAN: 4 letters, 5 digits, a letter, like BLRS12345C').or(z.literal('')),
});

/** Sets the organization's registered name, PAN and TAN (each may be left empty). */
export const setTax = command('orgs-setTax', schema, async ({ actor, input, requestId }, tx) => {
  await actor.require('config.manage', input.orgId, undefined, tx);
  const ref = db.doc(`orgs/${input.orgId}`);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Organization');
  const before = orgTaxOf(snap);
  const after = { legalName: input.legalName, pan: input.pan, tan: input.tan };
  tx.update(ref, { tax: after, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
    action: 'org.tax',
    entityType: 'org',
    entityId: input.orgId,
    before,
    after,
  });
  return { orgId: input.orgId, tax: after };
});
