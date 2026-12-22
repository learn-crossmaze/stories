// Bills kept with a staff petty cash spend (docs/STAFF_CASH.md §2): up to 10 photos or PDFs (the bill, a payment
// record, a voucher), kept private in Storage under the spend. A file is only ever added; the spend is never changed.
import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import type { Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { discardFile, readStored, type StoredFile, upload } from '../core/uploads.js';
import { stageFile } from './cash.js';
import { doerOf, entriesCol, filesCol, MAX_FILES } from './model.js';

/** Who may add to and open a spend's files: the person who spent it, or management at its branch. */
async function mayAdd(actor: Actor, orgId: string, entry: DocumentSnapshot, tx?: FirebaseFirestore.Transaction) {
  const branchId = entry.get('branchId') as string;
  if (entry.get('holderUid') === actor.uid) await actor.require('staffcash.hold', orgId, branchId, tx);
  else await actor.require('staffcash.manage', orgId, branchId, tx);
}

/** Opening them: the person who spent it, or anyone who sees the branch's staff petty cash. */
async function maySee(actor: Actor, orgId: string, entry: DocumentSnapshot) {
  // Their own spend: anyone still in the organization (whether or not they hold petty cash now).
  if (entry.get('holderUid') === actor.uid) await actor.requireMember(orgId);
  else await actor.require('staffcash.view', orgId, entry.get('branchId') as string);
}

const addSchema = z.strictObject({ orgId: id, staffEntryId: id, file: upload });

/** Adds a bill to a spend, up to 10 in all. Stored before the transaction and removed if it is not added. */
export const addFile = command<typeof addSchema, { staffEntryId: string; fileId: string; fileCount: number }, { fileId: string; file: StoredFile }>(
  'staffcash-addFile',
  addSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const entry = await tx.get(entriesCol(input.orgId).doc(input.staffEntryId));
    if (!entry.exists) throw errors.notFound('Petty cash entry');
    await mayAdd(actor, input.orgId, entry, tx);
    if (entry.get('kind') !== 'SPENT') throw errors.invalid('Bills are kept only with a spend.', 'staffEntryId');
    const count = (entry.get('fileCount') as number | undefined) ?? 0;
    if (count >= MAX_FILES) throw errors.conflict('SPEND_FILES_FULL');
    const staged = prepared!;
    const branchId = entry.get('branchId') as string;
    tx.create(filesCol(input.orgId, entry.id).doc(staged.fileId), { entryId: entry.id, branchId, ...staged.file, addedBy: doerOf(actor), addedAt: FieldValue.serverTimestamp() });
    tx.update(entry.ref, { fileCount: FieldValue.increment(1) });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'staffcash.addFile',
      entityType: 'staffCashEntry',
      entityId: entry.id,
      branchId,
      after: { fileId: staged.fileId, fileName: staged.file.fileName, contentType: staged.file.contentType, size: staged.file.size },
    });
    return { staffEntryId: entry.id, fileId: staged.fileId, fileCount: count + 1 };
  },
  null,
  {
    prepare: async ({ actor, input }) => {
      const entry = await entriesCol(input.orgId).doc(input.staffEntryId).get();
      if (!entry.exists) throw errors.notFound('Petty cash entry');
      await mayAdd(actor, input.orgId, entry);
      return stageFile(input.orgId, entry.id, input.file) as Promise<{ fileId: string; file: StoredFile }>;
    },
    discard: (staged) => discardFile(staged.file),
  },
);

/** A spend's bills, without their contents. */
export const files = query('staffcash-files', z.strictObject({ orgId: id, staffEntryId: id }), async ({ actor, input }) => {
  const entry = await entriesCol(input.orgId).doc(input.staffEntryId).get();
  if (!entry.exists) throw errors.notFound('Petty cash entry');
  await maySee(actor, input.orgId, entry);
  const snap = await filesCol(input.orgId, entry.id).orderBy('addedAt').limit(MAX_FILES).get();
  return {
    files: snap.docs.map((d) => ({
      fileId: d.id,
      fileName: d.get('fileName') as string,
      contentType: d.get('contentType') as string,
      size: d.get('size') as number,
      addedBy: (d.get('addedBy') as { name: string } | undefined)?.name ?? '',
    })),
  };
});

/** One of a spend's bills (base64). */
export const file = query('staffcash-file', z.strictObject({ orgId: id, staffEntryId: id, fileId: id }), async ({ actor, input }) => {
  const [entry, f] = await Promise.all([entriesCol(input.orgId).doc(input.staffEntryId).get(), filesCol(input.orgId, input.staffEntryId).doc(input.fileId).get()]);
  if (!entry.exists) throw errors.notFound('Petty cash entry');
  await maySee(actor, input.orgId, entry);
  if (!f.exists) throw errors.notFound('File');
  actor.assertDecided();
  return readStored(f.data() as StoredFile);
});
