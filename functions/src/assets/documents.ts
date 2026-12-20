// An asset's documents (docs/BRANCH_OPS.md §4): its invoice, warranty card, AMC contract and others, kept private in
// Storage at a place in the file register and read back only through an action that checks who is asking.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { readStored, upload } from '../cashbook/files.js';
import { doerOf, type Receipt } from '../cashbook/model.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { id } from '../core/schemas.js';
import { type Asset, type AssetDocument, assetsCol, discardDocument, DOCUMENT_KINDS, documentsCol, MAX_DOCUMENTS, requireViewer, stageDocument } from './model.js';
import { readManaged } from './register.js';

const addSchema = z.strictObject({ orgId: id, assetId: id, kind: z.enum(DOCUMENT_KINDS), file: upload });
type Staged = Receipt & { documentId: string };

/** Adds a document to an asset (a PDF or a photo). */
export const add = command<typeof addSchema, { assetId: string; documentId: string }, Staged>(
  'assets-addDocument',
  addSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const { snap, a } = await readManaged(actor, input.orgId, input.assetId, tx);
    if (a.status === 'DISPOSED') throw errors.conflict('NOT_OPEN', 'This asset was disposed of. Its record no longer changes.');
    if ((a.documentCount ?? 0) >= MAX_DOCUMENTS) throw errors.invalid(`An asset keeps at most ${MAX_DOCUMENTS} documents.`, 'file');
    const { documentId, ...file } = prepared!;
    tx.create(documentsCol(input.orgId, snap.id).doc(documentId), { ...file, kind: input.kind, by: doerOf(actor), at: FieldValue.serverTimestamp() });
    tx.update(snap.ref, { documentCount: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'asset.addDocument',
      entityType: 'asset',
      entityId: snap.id,
      branchId: a.branchId,
      after: { documentId, kind: input.kind, fileName: file.fileName },
    });
    return { assetId: snap.id, documentId };
  },
  undefined,
  {
    prepare: async ({ actor, input }) => {
      const snap = await assetsCol(input.orgId).doc(input.assetId).get();
      if (!snap.exists) throw errors.notFound('Asset');
      await actor.require('assets.manage', input.orgId, snap.get('branchId') as string);
      return stageDocument(input.orgId, input.assetId, input.file);
    },
    discard: (staged) => discardDocument(staged),
  },
);

/** Removes a document added by mistake; its file goes after the commit. */
export const remove = command(
  'assets-removeDocument',
  z.strictObject({ orgId: id, assetId: id, documentId: id }),
  async ({ actor, input, requestId }, tx) => {
    const { snap, a } = await readManaged(actor, input.orgId, input.assetId, tx);
    const doc = await tx.get(documentsCol(input.orgId, snap.id).doc(input.documentId));
    if (!doc.exists) throw errors.notFound('Document');
    if (a.status === 'DISPOSED') throw errors.conflict('NOT_OPEN', 'This asset was disposed of. Its record no longer changes.');
    const d = doc.data() as AssetDocument;
    tx.delete(doc.ref);
    tx.update(snap.ref, { documentCount: FieldValue.increment(-1), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'asset.removeDocument',
      entityType: 'asset',
      entityId: snap.id,
      branchId: a.branchId,
      before: { documentId: doc.id, kind: d.kind, fileName: d.fileName },
    });
    return { assetId: snap.id, removed: { path: d.path, bucket: d.bucket } };
  },
  (r) => discardDocument(r.removed),
);

/** One document of an asset (base64), for those who see the branch's assets. */
export const file = query('assets-document', z.strictObject({ orgId: id, assetId: id, documentId: id }), async ({ actor, input }) => {
  const snap = await assetsCol(input.orgId).doc(input.assetId).get();
  if (!snap.exists) throw errors.notFound('Asset');
  await requireViewer(actor, input.orgId, (snap.data() as Asset).branchId);
  const doc = await documentsCol(input.orgId, snap.id).doc(input.documentId).get();
  if (!doc.exists) throw errors.notFound('Document');
  actor.assertDecided();
  return readStored(doc.data() as AssetDocument);
});
