// Showing one password from the vault (docs/VAULT.md, D82): the one place a value sealed with core/secrets.ts is
// returned to a browser. A query, never a command: a command's result is kept for its replays (core/callable.ts),
// and a value must be kept nowhere but sealed in its own document.
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { UserProfile } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { isSealed, openSecret, SealedValueError } from '../core/secrets.js';
import { stepDone, stepNeededFor } from '../core/secondStep.js';
import { staffOf } from '../core/staff.js';
import { accessTo, loadEntry, secretRef, SHOWS_PER_HOUR, showsCol, VALUE_FIELD } from './model.js';

/**
 * One entry's password, to someone it is shared with at its branch (by role or by name) or who keeps the vault there,
 * once this sign-in has passed the second step where their roles ask for it (checked here again on the profile as it
 * is now, not only by the pipeline). Refused while the entry is archived, and while the vault is Off where it is
 * (core/modules.ts). Each showing is recorded (who, which, when) and audited without details, in the same
 * transaction; at most SHOWS_PER_HOUR an hour per person. Never logged: a value that will not open is logged by its
 * place alone.
 */
export const show = query(
  'vault-show',
  z.strictObject({ orgId: id, vaultEntryId: id }),
  async ({ actor, input }) => {
    const value = await db.runTransaction(async (tx) => {
      const { ref, entry } = await loadEntry(tx, input.orgId, input.vaultEntryId);
      const sealedAt = secretRef(input.orgId, input.vaultEntryId);
      const [access, profileSnap, secret] = await Promise.all([
        accessTo(actor, input.orgId, entry, tx),
        tx.get(db.doc(`users/${actor.uid}`)),
        tx.get(sealedAt),
      ]);
      if (!access.manage && !access.named) throw errors.forbidden('This password isn’t shared with you. Ask the branch owner.');
      if (entry.status !== 'ACTIVE') throw errors.conflict('VAULT_ARCHIVED');
      const profile = profileSnap.exists ? (profileSnap.data() as UserProfile) : null;
      if ((await stepNeededFor(actor.uid, profile, tx)) && !stepDone(profile, actor.authTime)) throw errors.secondStepRequired();
      const stored: unknown = secret.get(VALUE_FIELD);
      // Opened before anything is written: a value that does not open is refused with nothing recorded.
      let plain: string;
      try {
        if (!isSealed(stored)) throw new SealedValueError(`The value of ${VALUE_FIELD} in ${sealedAt.path} is missing or not sealed.`);
        plain = openSecret(stored, sealedAt, VALUE_FIELD);
      } catch (e) {
        if (!(e instanceof SealedValueError)) throw e;
        // The message names the place and field only (core/secrets.ts), never the value.
        logger.error(`vault-show: ${e.message}`, { path: sealedAt.path });
        throw errors.conflict('VAULT_UNREADABLE');
      }
      actor.assertDecided();
      const by = staffOf(actor);
      tx.create(showsCol(input.orgId).doc(), { entryId: input.vaultEntryId, entryName: entry.name, branchId: entry.branchId, uid: actor.uid, by, at: FieldValue.serverTimestamp() });
      tx.update(ref, { shown: FieldValue.increment(1), lastShownBy: by, lastShownAt: FieldValue.serverTimestamp() });
      // No before or after: the audit keeps who looked at which entry and when, nothing of what they saw.
      recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email }, input.orgId, {
        action: 'vault.show', entityType: 'vaultEntry', entityId: input.vaultEntryId, branchId: entry.branchId,
      });
      return plain;
    });
    return { value };
  },
  { limit: { perUser: SHOWS_PER_HOUR } },
);
