import { randomUUID } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { MOST_DECKS, MOST_SLIDES, mine, seen, team, type TeamMember } from '../../src/training/progress.js';
import { address, call, contact, createUser, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * The Training hub's progress (docs/HELP.md): each person marks the slides they have seen and reads their own marks
 * back; managers who see their branch's staff read their branch's progress. Who may, another branch, refusals in plain
 * words, replays, the module switch, no audit entry (docs/DECISIONS.md D38) and two tabs at once. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, branchOwner: TestUser, librarian: TestUser, worker: TestUser, northLib: TestUser, hr: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { orgId: org, email: u.email, roles, branchIds });
const switchTo = (states: Record<string, 'ON' | 'OFF' | 'COMING_SOON' | null>, branchId: string | null = null) => call(modules.set, sa, { orgId: org, branchId, states });
/** An action through the one `api` router, which refuses what belongs to a module that is not On. */
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser) => call<R>(fns.api, by, { action, ...data }, null);

type Marks = Record<string, string>;
interface Seen {
  deck: string;
  marked: number;
  slides: Marks;
}
const mark = (u: TestUser, deck: string, slides: [string, string][], requestId?: string) =>
  call<Seen>(seen, u, { orgId: org, deck, slides: slides.map(([id, hash]) => ({ id, hash })) }, requestId);
const mineOf = (u: TestUser) => call<{ decks: Record<string, Marks>; updatedAt: string | null }>(mine, u, { orgId: org }, null);
const teamAt = (u: TestUser, branchId: string | null) => call<{ branchId: string | null; people: TeamMember[] }>(team, u, { orgId: org, branchId }, null);
const progressDoc = (u: TestUser) => db.doc(`orgs/${org}/trainingProgress/${u.uid}`);

async function refusal(p: Promise<unknown>): Promise<{ reason: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string }; code?: string; message: string };
    return { reason: err.details?.reason ?? err.code ?? 'error', message: err.message };
  }
  throw new Error('expected the call to fail');
}

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, branchOwner, librarian, worker, northLib, hr, stranger] = await Promise.all(
    ['owner', 'bo', 'lib', 'worker', 'northlib', 'hr', 'stranger'].map((n) => createUser(`${n}@stories.test`)),
  );
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(branchOwner, ['BRANCH_OWNER'], [cen]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(worker, ['EMPLOYEE'], [cen]);
  await give(northLib, ['LIBRARIAN'], [nth]);
  await give(hr, ['HR_ADMIN'], ['*']);
});

describe('training-seen and training-mine: a person\'s own progress', () => {
  it('anyone on staff marks the slides they saw and reads them back; a new hash replaces the old', async () => {
    expect(await mineOf(worker)).toEqual({ decks: {}, updatedAt: null });
    const first = await mark(worker, 'desk', [
      ['intro', 'aaa1'],
      ['task:issue-books-to-a-member:1', 'bbb2'],
    ]);
    expect(first).toEqual({ deck: 'desk', marked: 2, slides: { intro: 'aaa1', 'task:issue-books-to-a-member:1': 'bbb2' } });
    const createdAt = (await progressDoc(worker).get()).get('createdAt') as Timestamp;
    expect(createdAt).toBeInstanceOf(Timestamp);
    await mark(worker, 'help-training', [['intro', 'ccc3']]);
    // The guide changed: the slide seen again takes its new hash, the others stay.
    expect((await mark(worker, 'desk', [['intro', 'ddd4']])).marked).toBe(1);
    const back = await mineOf(worker);
    expect(back.decks).toEqual({ desk: { intro: 'ddd4', 'task:issue-books-to-a-member:1': 'bbb2' }, 'help-training': { intro: 'ccc3' } });
    expect(back.updatedAt).not.toBeNull();
    // Only their own: another person's progress is apart.
    expect((await mineOf(librarian)).decks).toEqual({});
    // Each mark rewrites the whole document; when it was first written stays.
    const stored = (await progressDoc(worker).get()).data()!;
    expect(stored).toMatchObject({ uid: worker.uid, orgId: org });
    expect((stored.createdAt as Timestamp).isEqual(createdAt)).toBe(true);
  });

  it('someone outside the organization may do neither', async () => {
    expect(await failure(mineOf(stranger))).toBe('FORBIDDEN');
    expect(await failure(mark(stranger, 'desk', [['intro', 'aaa1']]))).toBe('FORBIDDEN');
    expect((await progressDoc(stranger).get()).exists).toBe(false);
  });

  it('refuses in plain words what is not a deck or a slide, and more decks than it keeps', async () => {
    const badDeck = await refusal(mark(worker, '../desk', [['intro', 'aaa1']]));
    expect(badDeck.reason).toBe('INVALID_INPUT');
    expect(badDeck.message).toBe('Deck: Must be a deck of the Training hub.');
    const badSlide = await refusal(mark(worker, 'desk', [['Intro Slide', 'aaa1']]));
    expect(badSlide.message).toMatch(/Must be a slide of the deck\./);
    expect((await refusal(call(seen, worker, { orgId: org, deck: 'desk', slides: [] }))).reason).toBe('INVALID_INPUT');

    await progressDoc(worker).set({ uid: worker.uid, orgId: org, decks: Object.fromEntries(Array.from({ length: MOST_DECKS }, (_, i) => [`deck-${i}`, { intro: 'a' }])) });
    const tooMany = await refusal(mark(worker, 'one-more', [['intro', 'aaa1']]));
    expect(tooMany.reason).toBe('INVALID_INPUT');
    expect(tooMany.message).toBe(`Training progress is kept for at most ${MOST_DECKS} decks.`);
    // A deck already kept still takes marks.
    expect((await mark(worker, 'deck-3', [['intro', 'b']])).marked).toBe(1);
  });

  it('a call that changes nothing writes nothing, and a replay answers the same without writing again', async () => {
    const requestId = randomUUID();
    const first = await mark(librarian, 'desk', [['intro', 'aaa1']], requestId);
    const written = (await progressDoc(librarian).get()).updateTime!.toMillis();
    expect(await mark(librarian, 'desk', [['intro', 'aaa1']], requestId)).toEqual(first);
    expect((await mark(librarian, 'desk', [['intro', 'aaa1']])).marked).toBe(0);
    expect((await progressDoc(librarian).get()).updateTime!.toMillis()).toBe(written);
    // The same request id with other slides is another request: refused.
    expect(await failure(mark(librarian, 'desk', [['tips:1', 'zzz9']], requestId))).toBe('REQUEST_ID_REUSED');
  });

  it('a deck that would keep too many slides starts again from what was just seen', async () => {
    const old = Object.fromEntries(Array.from({ length: MOST_SLIDES }, (_, i) => [`task:old-heading-${i}:1`, 'a']));
    await progressDoc(worker).set({ uid: worker.uid, orgId: org, decks: { desk: old, leave: { intro: 'k' } } });
    const after = await mark(worker, 'desk', [['intro', 'new1']]);
    expect(after.slides).toEqual({ intro: 'new1' });
    expect((await mineOf(worker)).decks).toEqual({ desk: { intro: 'new1' }, leave: { intro: 'k' } });
  });

  it('two tabs marking slides of one deck at once keep both', async () => {
    await Promise.all([
      mark(worker, 'desk', [['intro', 'aaa1']]),
      mark(worker, 'desk', [['task:take-books-back:1', 'bbb2']]),
      mark(worker, 'leave', [['intro', 'ccc3']]),
    ]);
    expect((await mineOf(worker)).decks).toEqual({ desk: { intro: 'aaa1', 'task:take-books-back:1': 'bbb2' }, leave: { intro: 'ccc3' } });
  });

  it('is not audited: it is a person\'s own record of what they read (docs/DECISIONS.md D38)', async () => {
    await mark(worker, 'desk', [['intro', 'aaa1']]);
    await teamAt(branchOwner, cen);
    const lines = (await db.collection(`orgs/${org}/auditLogs`).get()).docs.map((d) => String(d.get('action')));
    expect(lines.filter((a) => a.startsWith('training'))).toEqual([]);
  });

  it('follows the Training hub switch: refused while it is Off for the organization', async () => {
    await switchTo({ training: 'OFF' });
    const off = await refusal(api('training-seen', { orgId: org, deck: 'desk', slides: [{ id: 'intro', hash: 'aaa1' }], requestId: randomUUID() }, worker));
    expect(off.reason).toBe('MODULE_OFF');
    expect(off.message).toBe('Training hub is switched off for this organization.');
    expect((await refusal(api('training-mine', { orgId: org }, worker))).reason).toBe('MODULE_OFF');
    await switchTo({ training: 'ON' });
    expect(await api('training-mine', { orgId: org }, worker)).toEqual({ decks: {}, updatedAt: null });
  });
});

describe('training-team: a branch\'s progress for its managers', () => {
  it('a Branch Owner sees their branch\'s staff and what each has seen, not themselves and not another branch\'s', async () => {
    await mark(librarian, 'desk', [['intro', 'aaa1']]);
    const { people } = await teamAt(branchOwner, cen);
    expect(people.map((p) => p.uid).sort()).toEqual([librarian.uid, worker.uid].sort());
    const lib = people.find((p) => p.uid === librarian.uid)!;
    expect(lib).toMatchObject({ name: expect.any(String), roles: ['LIBRARIAN'], allBranches: false, decks: { desk: { intro: 'aaa1' } } });
    expect(lib.perms).toContain('loans.issue');
    expect(lib.updatedAt).not.toBeNull();
    expect(people.find((p) => p.uid === worker.uid)).toMatchObject({ roles: ['EMPLOYEE'], decks: {}, updatedAt: null });
    // Head-office staff (every branch) are not listed at a branch.
    expect(people.some((p) => p.uid === hr.uid || p.uid === owner.uid)).toBe(false);
  });

  it('another branch, a role without staff.view, and someone outside are refused', async () => {
    expect(await failure(teamAt(branchOwner, nth))).toBe('FORBIDDEN');
    expect(await failure(teamAt(librarian, cen))).toBe('FORBIDDEN');
    expect(await failure(teamAt(worker, cen))).toBe('FORBIDDEN');
    expect(await failure(teamAt(stranger, cen))).toBe('FORBIDDEN');
  });

  it('head office (branchId null) needs staff.view across every branch, and lists those with every branch', async () => {
    expect(await failure(teamAt(branchOwner, null))).toBe('FORBIDDEN');
    const { people } = await teamAt(hr, null);
    expect(people.map((p) => p.uid)).toEqual([owner.uid]);
    expect(people[0]).toMatchObject({ allBranches: true, roles: ['BRANCH_OWNER'] });
    // Every branch's staff, for someone who sees every branch.
    expect((await teamAt(owner, nth)).people.map((p) => p.uid)).toEqual([northLib.uid]);
    expect((await teamAt(sa, cen)).people.map((p) => p.uid).sort()).toEqual([branchOwner.uid, librarian.uid, worker.uid].sort());
  });

  it('follows the switch at the branch asked about', async () => {
    await switchTo({ training: 'OFF' }, nth);
    const off = await refusal(api('training-team', { orgId: org, branchId: nth }, owner));
    expect(off.reason).toBe('MODULE_OFF');
    expect(off.message).toBe('Training hub is switched off at this branch.');
    expect(((await api<{ people: TeamMember[] }>('training-team', { orgId: org, branchId: cen }, owner)).people).length).toBe(3);
  });
});
