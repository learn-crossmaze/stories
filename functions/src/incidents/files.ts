// Photos and files kept with an incident (docs/INCIDENTS.md): each its own record beside the incident, its file private
// in Storage at a place in the file register (core/files.ts), read back only through `incidents-file`, which checks
// who is asking and records the opening.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit, recordAuditNow } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { id, reason } from '../core/schemas.js';
import { staffOf } from '../core/staff.js';
import { saveFile } from '../core/storage.js';
import { discardFile, placeIsFree, readStored, readUpload, savedAs, type StoredFile, storedFile, uploadOf } from '../core/uploads.js';
import { filesCol, type IncidentFile, loadIncident, MAX_FILES, MAX_INCIDENT_FILE_BYTES, requireOpen, requireSee, rightsOver } from './model.js';

const doer = (actor: { uid: string; email: string | null }, requestId?: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

const addSchema = z.strictObject({ orgId: id, incidentId: id, file: uploadOf(MAX_INCIDENT_FILE_BYTES) });

interface Staged {
  fileId: string;
  file: StoredFile;
}

/**
 * Adds a photo or file (JPEG, PNG or PDF) to an open incident, by anyone who sees it. Stored before the transaction
 * and removed if the change does not commit.
 */
export const addFile = command<typeof addSchema, { incidentId: string; fileId: string }, Staged>(
  'incidents-addFile',
  addSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const { ref, incident } = await loadIncident(tx, input.orgId, input.incidentId);
    const r = await rightsOver(actor, input.orgId, incident, tx);
    requireSee(r);
    requireOpen(incident);
    if (incident.fileCount >= MAX_FILES) throw errors.conflict('INCIDENT_TOO_MANY', `An incident keeps ${MAX_FILES} files at most.`);
    const staged = prepared!;
    const record: IncidentFile = { incidentId: input.incidentId, branchId: incident.branchId, ...staged.file, addedBy: staffOf(actor) };
    tx.create(filesCol(input.orgId).doc(staged.fileId), { ...record, addedAt: FieldValue.serverTimestamp() });
    tx.update(ref, { fileCount: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: incident.restricted ? 'incident.restricted.addFile' : 'incident.addFile',
      entityType: 'incident',
      entityId: input.incidentId,
      branchId: incident.branchId,
      // The file's id, type and size, never its name (a name can say who is in the photo: D83).
      before: null,
      after: { fileId: staged.fileId, contentType: staged.file.contentType, size: staged.file.size },
    });
    return { incidentId: input.incidentId, fileId: staged.fileId };
  },
  undefined,
  {
    prepare: async ({ actor, input }) => {
      const { incident } = await loadIncident(null, input.orgId, input.incidentId);
      requireSee(await rightsOver(actor, input.orgId, incident));
      requireOpen(incident);
      const read = readUpload(input.file, MAX_INCIDENT_FILE_BYTES);
      const fileId = filesCol(input.orgId).doc().id;
      const path = filePath('incidentFile', { orgId: input.orgId, incidentId: input.incidentId, file: `${fileId}.${read.ext}` });
      await placeIsFree(path);
      const saved = await saveFile(path, read.bytes, savedAs(read));
      return { fileId, file: storedFile(saved, input.file, read) };
    },
    discard: (staged) => discardFile(staged.file),
  },
);

/** Takes a file off an open incident, with a reason: by whoever added it, or those handling the incident. */
export const removeFile = command(
  'incidents-removeFile',
  z.strictObject({ orgId: id, incidentId: id, fileId: id, reason }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, incident } = await loadIncident(tx, input.orgId, input.incidentId);
    const fileRef = filesCol(input.orgId).doc(input.fileId);
    const fileSnap = await tx.get(fileRef);
    const r = await rightsOver(actor, input.orgId, incident, tx);
    requireSee(r);
    const f = fileSnap.exists ? (fileSnap.data() as IncidentFile) : null;
    if (!f || f.incidentId !== input.incidentId) throw errors.notFound('File');
    if (!r.manage && !r.handler && f.addedBy.uid !== actor.uid) throw errors.forbidden('Only whoever added this file, or those handling the incident, can remove it.');
    requireOpen(incident);
    tx.delete(fileRef);
    tx.update(ref, { fileCount: FieldValue.increment(-1), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: incident.restricted ? 'incident.restricted.removeFile' : 'incident.removeFile',
      entityType: 'incident',
      entityId: input.incidentId,
      branchId: incident.branchId,
      reason: input.reason,
      before: { fileId: input.fileId, contentType: f.contentType, size: f.size },
      after: null,
    });
    return { incidentId: input.incidentId, removed: { path: f.path, bucket: f.bucket } };
  },
  // The file goes once the record has: a retry finds nothing to delete.
  (r) => discardFile(r.removed),
);

/** One of an incident's files (base64), for someone who sees the incident; each opening is audited. */
export const file = query('incidents-file', z.strictObject({ orgId: id, incidentId: id, fileId: id }), async ({ actor, input }) => {
  const [{ incident }, snap] = await Promise.all([loadIncident(null, input.orgId, input.incidentId), filesCol(input.orgId).doc(input.fileId).get()]);
  requireSee(await rightsOver(actor, input.orgId, incident));
  const f = snap.exists ? (snap.data() as IncidentFile) : null;
  if (!f || f.incidentId !== input.incidentId) throw errors.notFound('File');
  actor.assertDecided();
  await recordAuditNow(doer(actor), input.orgId, {
    action: incident.restricted ? 'incident.restricted.viewFile' : 'incident.viewFile',
    entityType: 'incident',
    entityId: input.incidentId,
    branchId: incident.branchId,
  });
  return readStored(f);
});
