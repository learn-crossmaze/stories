import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as memberDelete from '../../src/members/delete.js';
import * as members from '../../src/members/members.js';
import * as notes from '../../src/members/notes.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Notes on a member's record (docs/LIBRARY.md, docs/DECISIONS.md D42): staff who may see the member add them, dated and
 * signed; the author alone may change or remove one for 15 minutes, then it stands and a correction puts it right.
 * Synthetic data only.
 */

let sa: TestUser, librarian: TestUser, colleague: TestUser, northLibrarian: TestUser, worker: TestUser;
let org: string, central: string, north: string, memberId: string;

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
const add = (by: TestUser, text: string, extra: Record<string, unknown> = {}, requestId?: string) => call<{ noteId: string }>(notes.add, by, { orgId: org, memberId, text, ...extra }, requestId);
const edit = (by: TestUser, noteId: string, text: string, requestId?: string) => call<{ noteId: string }>(notes.edit, by, { orgId: org, memberId, noteId, text }, requestId);
const remove = (by: TestUser, noteId: string, requestId?: string) => call<{ noteId: string }>(notes.remove, by, { orgId: org, memberId, noteId }, requestId);
const note = (noteId: string) => db.doc(`orgs/${org}/members/${memberId}/notes/${noteId}`).get();
/** Moves a note's time back, as if it was written `minutes` ago. */
const age = (noteId: string, minutes: number) => db.doc(`orgs/${org}/members/${memberId}/notes/${noteId}`).update({ at: Timestamp.fromMillis(Date.now() - minutes * 60_000) });

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [librarian, colleague, northLibrarian, worker] = await Promise.all(['lib', 'col', 'nlib', 'emp'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(librarian, ['LIBRARIAN'], [central]);
  await give(colleague, ['LIBRARIAN'], [central]);
  await give(northLibrarian, ['LIBRARIAN'], [north]);
  await give(worker, ['EMPLOYEE'], [central]);
  memberId = (await call<{ memberId: string }>(members.register, sa, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '9876500011' })).memberId;
});

describe('notes on a member', () => {
  it('staff who may see the member add a dated, signed note; others may not', async () => {
    const requestId = randomUUID();
    const { noteId } = await add(librarian, '  Prefers large print.  ', {}, requestId);
    // A replay answers the same and adds nothing more.
    expect(await add(librarian, '  Prefers large print.  ', {}, requestId)).toEqual({ noteId });
    const saved = await note(noteId);
    expect(saved.data()).toMatchObject({ text: 'Prefers large print.', authorUid: librarian.uid, authorEmail: 'lib@stories.test', branchId: central, corrects: null, editedAt: null });
    expect(saved.get('at')).toBeInstanceOf(Timestamp);
    expect((await db.collection(`orgs/${org}/members/${memberId}/notes`).get()).size).toBe(1);

    // Another branch's librarian, and someone with no member access, may not.
    expect(await failure(add(northLibrarian, 'Not mine to write'))).toBe('FORBIDDEN');
    expect(await failure(add(worker, 'Not mine to write'))).toBe('FORBIDDEN');
    expect(await failure(add(librarian, ' x '))).toBe('INVALID_INPUT');
    expect(await failure(call(notes.add, librarian, { orgId: org, memberId: 'nobody', text: 'Hello there' }))).toBe('NOT_FOUND');

    const [entry] = await expectDetailsApart(org, 'member.note.add', 'members.view');
    expect(entry).toMatchObject({ actorUid: librarian.uid, entityType: 'member', entityId: memberId, memberId, branchId: central, after: { noteId, text: 'Prefers large print.' } });
  });

  it('the author changes or removes their note in the first 15 minutes; after that, a correction', async () => {
    const { noteId } = await add(librarian, 'Owes ₹40 for a torn cover.');
    // Someone else may not change it, even at once, and is told how to put it right.
    await expect(edit(colleague, noteId, 'Owes nothing')).rejects.toThrow('Only the person who wrote a note can change it. Add a correction instead.');
    expect(await failure(remove(colleague, noteId))).toBe('FORBIDDEN');

    const requestId = randomUUID();
    await edit(librarian, noteId, 'Owes ₹50 for a torn cover.', requestId);
    await edit(librarian, noteId, 'Owes ₹50 for a torn cover.', requestId);
    expect((await note(noteId)).get('text')).toBe('Owes ₹50 for a torn cover.');
    expect((await note(noteId)).get('editedAt')).toBeInstanceOf(Timestamp);
    const [edited] = await expectDetailsApart(org, 'member.note.edit', 'members.view');
    expect(edited).toMatchObject({ before: { noteId, text: 'Owes ₹40 for a torn cover.' }, after: { noteId, text: 'Owes ₹50 for a torn cover.' } });

    // Sixteen minutes on, the note stands.
    await age(noteId, 16);
    await expect(edit(librarian, noteId, 'Owes ₹60')).rejects.toThrow('A note can be changed only in the first 15 minutes after it is written. Add a correction instead.');
    expect(await failure(remove(librarian, noteId))).toBe('NOTE_LOCKED');

    // Anyone who may see the member corrects it; the correction names the note it corrects.
    const { noteId: fix } = await add(colleague, 'Paid the ₹50 today.', { corrects: noteId });
    expect((await note(fix)).get('corrects')).toMatchObject({ noteId, authorName: expect.any(String) });
    expect(await failure(add(colleague, 'Corrects nothing', { corrects: 'nope' }))).toBe('NOT_FOUND');
    const [corrected] = await expectDetailsApart(org, 'member.note.correct', 'members.view');
    expect(corrected).toMatchObject({ actorUid: colleague.uid, after: { noteId: fix, corrects: noteId } });
  });

  it('a note corrected while still new stays; one not corrected is removed, and the audit keeps what it said', async () => {
    const { noteId: corrected } = await add(librarian, 'Lives at 12 MG Road.');
    await add(colleague, 'Moved to 4 Park Street.', { corrects: corrected });
    expect(await failure(remove(librarian, corrected))).toBe('NOTE_LOCKED');

    const { noteId } = await add(librarian, 'Wrong member, sorry.');
    const requestId = randomUUID();
    expect(await remove(librarian, noteId, requestId)).toEqual({ noteId });
    expect(await remove(librarian, noteId, requestId)).toEqual({ noteId });
    expect((await note(noteId)).exists).toBe(false);
    expect(await failure(remove(librarian, noteId))).toBe('NOT_FOUND');
    const [removed] = await expectDetailsApart(org, 'member.note.remove', 'members.view');
    expect(removed).toMatchObject({ actorUid: librarian.uid, before: { noteId, text: 'Wrong member, sorry.' } });
  });

  it('two people writing at once each add their own note', async () => {
    const [a, b] = await Promise.all([add(librarian, 'Asked for the new Ruskin Bond.'), add(colleague, 'Called to renew next week.')]);
    expect(a.noteId).not.toBe(b.noteId);
    const all = await db.collection(`orgs/${org}/members/${memberId}/notes`).orderBy('at', 'desc').get();
    expect(all.docs.map((d) => d.get('authorUid')).sort()).toEqual([librarian.uid, colleague.uid].sort());
  });

  it('deleting a member added by mistake takes their notes with them', async () => {
    await add(librarian, 'Registered twice, see the other record.');
    const plan = await call<{ removes: { key: string; count: number }[] }>(memberDelete.deletePlan, sa, { orgId: org, memberId }, null);
    expect(plan.removes).toContainEqual(expect.objectContaining({ key: 'notes', count: 1 }));
    const code = (await db.doc(`orgs/${org}/members/${memberId}`).get()).get('code') as string;
    await call(memberDelete.deleteMember, sa, { orgId: org, memberId, confirm: code, reason: 'Registered twice by mistake' });
    expect((await db.collection(`orgs/${org}/members/${memberId}/notes`).get()).size).toBe(0);
  });
});
