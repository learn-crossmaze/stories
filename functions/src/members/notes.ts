import { FieldValue, type DocumentSnapshot, type Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { loadMember } from './members.js';

// Notes on a member's record (docs/LIBRARY.md §Notes; docs/DECISIONS.md D42): what staff want the next person at the
// counter to know ("prefers large print", "called about the lost book on 3 Dec"). Kept under the member
// (orgs/{o}/members/{m}/notes), dated and signed by who wrote them, newest first on the member's page. Anyone who may
// see the member may add one. The author may change or remove their own note for EDIT_WINDOW_MS after writing it (a
// slip of the keyboard); after that, or for anyone else, a note stands and is put right by a correction note that
// names it. Every change is audited, with the text, for those who may see members.

/** How long the author may change or remove a note after writing it. */
export const EDIT_WINDOW_MS = 15 * 60_000;

const text = z.string().trim().min(2, 'Write the note.').max(2000);

export const notesCol = (orgId: string, memberId: string) => db.collection(`orgs/${orgId}/members/${memberId}/notes`);

const at = (note: DocumentSnapshot) => (note.get('at') as Timestamp | undefined)?.toMillis() ?? 0;

/** The member, checked: the caller may see them at their home branch. */
async function memberFor(tx: Transaction, actor: Actor, orgId: string, memberId: string) {
  const { snap, member } = await loadMember(tx, orgId, memberId);
  await actor.require('members.view', orgId, member.homeBranchId, tx);
  return { snap, member };
}

/** A note of this member, which its author may still change: theirs, and written less than EDIT_WINDOW_MS ago. */
async function ownRecentNote(tx: Transaction, actor: Actor, orgId: string, memberId: string, noteId: string) {
  const note = await tx.get(notesCol(orgId, memberId).doc(noteId));
  if (!note.exists) throw errors.notFound('Note');
  if (note.get('authorUid') !== actor.uid) throw errors.forbidden('Only the person who wrote a note can change it. Add a correction instead.');
  if (Date.now() - at(note) > EDIT_WINDOW_MS) {
    throw errors.conflict('NOTE_LOCKED', 'A note can be changed only in the first 15 minutes after it is written. Add a correction instead.');
  }
  return note;
}

const author = (actor: Actor) => ({
  authorUid: actor.uid,
  authorName: actor.profile?.displayName ?? actor.email ?? 'Staff',
  authorEmail: actor.email,
});

/** Adds a note to a member's record, or a correction of an earlier note (`corrects`). */
export const add = command(
  'members-addNote',
  z.strictObject({ orgId: id, memberId: id, text, corrects: id.optional() }),
  async ({ actor, input, requestId }, tx) => {
    const { member } = await memberFor(tx, actor, input.orgId, input.memberId);
    const earlier = input.corrects ? await tx.get(notesCol(input.orgId, input.memberId).doc(input.corrects)) : null;
    if (earlier && !earlier.exists) throw errors.notFound('Note');
    const ref = notesCol(input.orgId, input.memberId).doc();
    const note = {
      orgId: input.orgId,
      memberId: input.memberId,
      branchId: member.homeBranchId,
      text: input.text,
      ...author(actor),
      corrects: earlier ? { noteId: earlier.id, at: earlier.get('at') ?? null, authorName: earlier.get('authorName') ?? null } : null,
      editedAt: null,
    };
    tx.create(ref, { ...note, at: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: earlier ? 'member.note.correct' : 'member.note.add',
      entityType: 'member',
      entityId: input.memberId,
      branchId: member.homeBranchId,
      memberId: input.memberId,
      after: { noteId: ref.id, text: input.text, ...(earlier ? { corrects: earlier.id } : {}) },
    });
    return { noteId: ref.id };
  },
);

/** The author changes their own note within EDIT_WINDOW_MS of writing it. */
export const edit = command(
  'members-editNote',
  z.strictObject({ orgId: id, memberId: id, noteId: id, text }),
  async ({ actor, input, requestId }, tx) => {
    const { member } = await memberFor(tx, actor, input.orgId, input.memberId);
    const note = await ownRecentNote(tx, actor, input.orgId, input.memberId, input.noteId);
    if (note.get('text') === input.text) return { noteId: note.id };
    tx.update(note.ref, { text: input.text, editedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'member.note.edit',
      entityType: 'member',
      entityId: input.memberId,
      branchId: member.homeBranchId,
      memberId: input.memberId,
      before: { noteId: note.id, text: note.get('text') },
      after: { noteId: note.id, text: input.text },
    });
    return { noteId: note.id };
  },
);

/** The author removes their own note within EDIT_WINDOW_MS of writing it (the audit keeps what it said). */
export const remove = command(
  'members-removeNote',
  z.strictObject({ orgId: id, memberId: id, noteId: id }),
  async ({ actor, input, requestId }, tx) => {
    const { member } = await memberFor(tx, actor, input.orgId, input.memberId);
    const note = await ownRecentNote(tx, actor, input.orgId, input.memberId, input.noteId);
    // A note corrected meanwhile stays: the correction would point at nothing.
    const corrected = await tx.get(notesCol(input.orgId, input.memberId).where('corrects.noteId', '==', note.id).limit(1));
    if (!corrected.empty) throw errors.conflict('NOTE_LOCKED', 'Someone has added a correction to this note, so it stays. Add a correction instead.');
    tx.delete(note.ref);
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'member.note.remove',
      entityType: 'member',
      entityId: input.memberId,
      branchId: member.homeBranchId,
      memberId: input.memberId,
      before: { noteId: note.id, text: note.get('text') },
    });
    return { noteId: note.id };
  },
);
