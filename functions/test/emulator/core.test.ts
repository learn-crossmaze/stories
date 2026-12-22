import { randomUUID } from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { MAX_AFTER_ATTEMPTS, retryAfterSteps } from '../../src/core/afterSteps.js';
import { recordAudit } from '../../src/core/audit.js';
import { command, inputHash, legacyInputHash, query } from '../../src/core/callable.js';
import { syncStaleClaims } from '../../src/core/claims.js';
import { auth, db } from '../../src/core/firebase.js';
import { noticeId, notify, notifyNew, type Notice } from '../../src/core/notify.js';
import type { Actor } from '../../src/core/rbac.js';
import { RetryLater } from '../../src/core/retry.js';
import { id } from '../../src/core/schemas.js';
import { sweep } from '../../src/core/sweep.js';
import { clearSwitchboardCache } from '../../src/messaging/whatsapp.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { address, call, contact, createUser, failure, resetEmulators, type TestUser } from './helpers.js';

let sa: TestUser;

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
});

describe('command pipeline', () => {
  it('re-runs a failed step after the commit when the same request is retried, then never again', async () => {
    let afterRuns = 0;
    let failNext = true;
    const touch = command(
      'test-touch',
      z.strictObject({ n: z.number() }),
      async ({ input }, tx) => {
        tx.set(db.doc('tests/touch'), { n: input.n });
        return { n: input.n };
      },
      async () => {
        afterRuns += 1;
        if (failNext) {
          failNext = false;
          throw new Error('token service unavailable');
        }
      },
      { open: 'A test action for the step after the commit; it checks no access.' },
    );
    const requestId = randomUUID();
    expect(await failure(call(touch, sa, { n: 1 }, requestId))).toBe('AFTER_PENDING');
    expect((await db.doc('tests/touch').get()).get('n')).toBe(1); // the change itself committed
    const idem = db.doc(`idempotency/test-touch:${sa.uid}:${requestId}`);
    expect((await idem.get()).get('afterPending')).toBe(true);

    expect(await call(touch, sa, { n: 1 }, requestId)).toEqual({ n: 1 });
    expect(afterRuns).toBe(2);
    expect((await idem.get()).get('afterPending')).toBe(false);
    await call(touch, sa, { n: 1 }, requestId);
    expect(afterRuns).toBe(2);
  });

  it('the maintenance job finishes a step the call could not, waiting longer each time, and gives up in the end', async () => {
    let fail = true;
    const seen: unknown[] = [];
    const step = command(
      'test-sweep',
      z.strictObject({ n: z.number() }),
      async ({ input }, tx) => {
        tx.set(db.doc('tests/sweep'), { n: input.n });
        return { n: input.n };
      },
      async (result, ctx) => {
        seen.push({ result, ctx });
        if (fail) throw new Error('token service unavailable');
      },
      { open: 'A test action for the step after the commit; it checks no access.' },
    );
    const minutes = (n: number) => Date.now() + n * 60_000;
    const requestId = randomUUID();
    expect(await failure(call(step, sa, { n: 2 }, requestId))).toBe('AFTER_PENDING');
    const idem = db.doc(`idempotency/test-sweep:${sa.uid}:${requestId}`);
    expect((await idem.get()).data()).toMatchObject({ afterPending: true, afterAttempts: 0, requestId, afterOrgId: null });
    // Left alone for a few minutes: the call and the web's own retries come first.
    expect(await retryAfterSteps()).toEqual({ finished: 0, retrying: 0, gaveUp: 0 });
    expect(await retryAfterSteps(minutes(6))).toEqual({ finished: 0, retrying: 1, gaveUp: 0 });
    const waiting = async () => Math.round(((await idem.get()).get('afterDueAt').toMillis() - Date.now()) / 60_000);
    expect((await idem.get()).data()).toMatchObject({ afterPending: true, afterAttempts: 1, afterError: 'token service unavailable' });
    expect(await waiting()).toBe(15);
    expect(await retryAfterSteps(minutes(10))).toEqual({ finished: 0, retrying: 0, gaveUp: 0 }); // not due again yet
    fail = false;
    expect(await retryAfterSteps(minutes(16))).toEqual({ finished: 1, retrying: 0, gaveUp: 0 });
    // It ran with the stored result and the caller, request and organization; the input is not kept.
    expect(seen.at(-1)).toEqual({ result: { n: 2 }, ctx: { uid: sa.uid, requestId, orgId: null } });
    const done = (await idem.get()).data()!;
    expect(done).toMatchObject({ afterPending: false, afterAttempts: 2 });
    expect([done.afterDueAt, done.afterError]).toEqual([undefined, undefined]);
    await call(step, sa, { n: 2 }, requestId); // a retry of the call: nothing left to run
    expect(seen).toHaveLength(3);

    // A step that keeps failing is tried six times by the sweep, then given up on, at error level.
    fail = true;
    const errors = vi.spyOn(logger, 'error');
    const other = randomUUID();
    await failure(call(step, sa, { n: 3 }, other));
    const ref = db.doc(`idempotency/test-sweep:${sa.uid}:${other}`);
    const waits: number[] = [];
    for (let i = 1; i < MAX_AFTER_ATTEMPTS; i++) {
      expect(await retryAfterSteps(minutes(5 * 60))).toEqual({ finished: 0, retrying: 1, gaveUp: 0 });
      waits.push(Math.round(((await ref.get()).get('afterDueAt').toMillis() - Date.now()) / 60_000));
    }
    expect(waits).toEqual([15, 30, 60, 120, 240]);
    expect(await retryAfterSteps(minutes(5 * 60))).toEqual({ finished: 0, retrying: 0, gaveUp: 1 });
    const gaveUp = (await ref.get()).data()!;
    expect(gaveUp).toMatchObject({ afterPending: true, afterAttempts: MAX_AFTER_ATTEMPTS, afterError: 'token service unavailable', afterGaveUpAt: expect.anything() });
    expect(gaveUp.afterDueAt).toBeUndefined();
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('gave up'), expect.objectContaining({ fn: 'test-sweep', requestId: other, afterStep: 'GAVE_UP' }));
    expect(await retryAfterSteps(minutes(48 * 60))).toEqual({ finished: 0, retrying: 0, gaveUp: 0 });
    vi.restoreAllMocks();
  });

  it('a step that asks to be tried later lets the call succeed and is left to the sweep', async () => {
    let later = true;
    const step = command(
      'test-later',
      z.strictObject({ orgId: id }),
      async ({ input }) => ({ orgId: input.orgId }),
      async (_r, { orgId }) => {
        if (later) throw new RetryLater(`Razorpay did not answer for ${orgId}`);
      },
      { open: 'A test action for the step after the commit; it checks no access.' },
    );
    const requestId = randomUUID();
    expect(await call(step, sa, { orgId: 'orgLater' }, requestId)).toEqual({ orgId: 'orgLater' });
    const idem = db.doc(`idempotency/test-later:${sa.uid}:${requestId}`);
    expect((await idem.get()).data()).toMatchObject({ afterPending: true, afterOrgId: 'orgLater', afterError: 'Razorpay did not answer for orgLater' });
    later = false;
    expect(await retryAfterSteps(Date.now() + 6 * 60_000)).toEqual({ finished: 1, retrying: 0, gaveUp: 0 });
    expect((await idem.get()).get('afterPending')).toBe(false);
  });

  it('gives up at once on a step whose action no longer exists', async () => {
    const ref = db.doc(`idempotency/test-retired:${sa.uid}:${randomUUID()}`);
    await ref.set({ fn: 'test-retired', uid: sa.uid, result: null, afterPending: true, afterAttempts: 0, requestId: 'r1', afterOrgId: null, afterDueAt: new Date(Date.now() - 1000) });
    expect(await retryAfterSteps()).toEqual({ finished: 0, retrying: 0, gaveUp: 1 });
    expect((await ref.get()).data()).toMatchObject({ afterAttempts: 1, afterError: 'test-retired has no step after the commit any more.', afterGaveUpAt: expect.anything() });
  });

  it('takes up steps the release before the sweep left pending, finding their organization in the audit log', async () => {
    const seen: unknown[] = [];
    const open = { open: 'A test action for the step after the commit; it checks no access.' };
    command(
      'test-old',
      z.strictObject({ orgId: id }),
      async ({ input }) => ({ orgId: input.orgId }),
      async (result, ctx) => void seen.push({ result, ctx }),
      open,
    );
    command(
      'test-oldPlain',
      z.strictObject({ n: z.number() }),
      async ({ input }) => ({ n: input.n }),
      async (result, ctx) => void seen.push({ result, ctx }),
      open,
    );
    await Promise.all(['orgOld', 'orgOther'].map((o) => db.doc(`orgs/${o}`).set({ name: o })));
    await Promise.all(['req-old', 'req-recent'].map((requestId) => db.collection('orgs/orgOld/auditLogs').add({ requestId, action: 'test.old' })));
    // What those records kept: the action, the caller and the result.
    const old = (fn: string, requestId: string, result: unknown, minutesAgo = 60) =>
      db.doc(`idempotency/${fn}:${sa.uid}:${requestId}`).set({ fn, uid: sa.uid, inputHash: 'h', result, afterPending: true, createdAt: new Date(Date.now() - minutesAgo * 60_000) });
    await old('test-old', 'req-old', { orgId: 'orgOld' });
    await old('test-oldPlain', 'req-plain', { n: 1 });
    await old('test-old', 'req-lost', { orgId: 'orgGone' }); // no audit entry: its organization can't be told
    await old('test-old', 'req-recent', { orgId: 'orgOld' }, 1); // still within the call's own grace
    const errors = vi.spyOn(logger, 'error');

    expect(await retryAfterSteps()).toEqual({ finished: 2, retrying: 0, gaveUp: 0 });
    expect(seen).toEqual(
      expect.arrayContaining([
        { result: { orgId: 'orgOld' }, ctx: { uid: sa.uid, requestId: 'req-old', orgId: 'orgOld' } },
        { result: { n: 1 }, ctx: { uid: sa.uid, requestId: 'req-plain', orgId: null } },
      ]),
    );
    expect(seen).toHaveLength(2);
    const record = async (fn: string, requestId: string) => (await db.doc(`idempotency/${fn}:${sa.uid}:${requestId}`).get()).data()!;
    expect(await record('test-old', 'req-old')).toMatchObject({ afterPending: false, requestId: 'req-old', afterOrgId: 'orgOld', afterAttempts: 1 });
    expect(await record('test-old', 'req-lost')).toMatchObject({ afterPending: true, requestId: 'req-lost', afterGaveUpAt: expect.anything(), afterError: expect.stringMatching(/organization/) });
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('gave up'), expect.objectContaining({ fn: 'test-old', requestId: 'req-lost', afterStep: 'GAVE_UP' }));
    expect(await record('test-old', 'req-recent')).toMatchObject({ afterPending: true, requestId: 'req-recent', afterOrgId: 'orgOld', afterAttempts: 0 });

    // Taken up once: later runs see them as any other record (the one given up stays given up).
    expect(await retryAfterSteps(Date.now() + 5 * 60_000)).toEqual({ finished: 1, retrying: 0, gaveUp: 0 });
    expect(seen.at(-1)).toEqual({ result: { orgId: 'orgOld' }, ctx: { uid: sa.uid, requestId: 'req-recent', orgId: 'orgOld' } });
    expect(await retryAfterSteps(Date.now() + 60 * 60_000)).toEqual({ finished: 0, retrying: 0, gaveUp: 0 });
    expect(seen).toHaveLength(3);
    vi.restoreAllMocks();
  });

  it('refuses an invalid input naming every field that is wrong, each with a plain message', async () => {
    const refused = (await call(orgs.create, sa, { name: 'X', type: 'PETS', colour: 'red' }).catch((e: unknown) => e)) as { code: string; message: string; details: unknown };
    expect(refused.code).toBe('invalid-argument');
    expect(refused.details).toEqual({
      reason: 'INVALID_INPUT',
      issues: [
        { path: 'name', label: 'Name', message: 'Enter at least 2 characters.' },
        { path: 'type', label: 'Type', message: 'Choose one of the options.' },
        { path: '', label: '', message: 'Not expected here: colour.' },
      ],
    });
    expect(refused.message).toBe('Please correct 3 fields. Name: Enter at least 2 characters. Type: Choose one of the options. Not expected here: colour.');
    // A command's requestId is checked with the rest.
    const noId = (await call(orgs.create, sa, { name: 'Good Org', type: 'CORPORATE' }, 'not-a-uuid').catch((e: unknown) => e)) as { details: unknown };
    expect(noId.details).toEqual({ reason: 'INVALID_INPUT', issues: [{ path: 'requestId', label: 'Request', message: 'This value is not accepted.' }] });
  });

  it('reports Firestore contention as a retryable BUSY error', async () => {
    const busy = command('test-busy', z.strictObject({}), async () => {
      throw Object.assign(new Error('10 ABORTED: too much contention'), { code: 10 });
    });
    expect(await failure(call(busy, sa, {}))).toBe('BUSY');
  });
});

// The pipeline reads the caller's membership of `input.orgId` in the transaction's first read (with the
// idempotency record) and hands it to the handler's permission check.
describe('command pipeline: the caller and their membership', () => {
  const ORG = 'orgPipeline';
  let lib: TestUser;
  const membership = () => db.doc(`users/${lib.uid}/memberships/${ORG}`);

  beforeEach(async () => {
    lib = await createUser('lib@stories.test');
    await membership().set({
      orgId: ORG,
      orgName: 'Pipeline Org',
      orgType: 'CORPORATE',
      uid: lib.uid,
      email: lib.email,
      displayName: 'lib',
      roles: ['LIBRARIAN'],
      branchIds: ['b1'],
      status: 'ACTIVE',
    });
  });

  it('checks permission from that read, with no read of its own, and refuses a revoked or missing membership', async () => {
    let checkReads = -1;
    const guarded = command('test-guarded', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }, tx) => {
      const reads = vi.spyOn(tx, 'get');
      try {
        await actor.require('loans.issue', input.orgId, input.branchId, tx);
      } finally {
        checkReads = reads.mock.calls.length;
        reads.mockRestore();
      }
      tx.set(db.doc('tests/guarded'), { by: actor.uid });
      return { ok: true };
    });
    expect(await call(guarded, lib, { orgId: ORG, branchId: 'b1' })).toEqual({ ok: true });
    expect(checkReads).toBe(0);
    expect(await failure(call(guarded, lib, { orgId: ORG, branchId: 'b2' }))).toBe('FORBIDDEN'); // outside their branches
    expect(await failure(call(guarded, lib, { orgId: 'otherOrg', branchId: 'b1' }))).toBe('FORBIDDEN'); // no membership there
    expect(await call(guarded, sa, { orgId: ORG, branchId: 'b1' })).toEqual({ ok: true }); // a Super Admin needs none

    await membership().update({ status: 'REVOKED', roles: [] });
    expect(await failure(call(guarded, lib, { orgId: ORG, branchId: 'b1' }))).toBe('FORBIDDEN');
  });

  it('reads the membership again when the transaction is retried', async () => {
    let attempts = 0;
    let revoke: Promise<unknown> | undefined;
    const contended = command('test-contended', z.strictObject({ orgId: id }), async ({ actor, input }, tx) => {
      attempts += 1;
      await actor.require('loans.issue', input.orgId, undefined, tx);
      // Still allowed in this attempt. The first one revokes the membership (not awaited: the write may have to wait
      // for this transaction to end) and fails the way Firestore reports contention, so the transaction runs again.
      revoke ??= membership().update({ status: 'REVOKED', roles: [] });
      if (attempts < 4) throw Object.assign(new Error('10 ABORTED: too much contention'), { code: 10 });
      return { ok: true };
    });
    expect(await failure(call(contended, lib, { orgId: ORG }))).toBe('FORBIDDEN');
    await revoke;
    expect(attempts).toBeGreaterThanOrEqual(1);
    expect(attempts).toBeLessThan(4);
  });

  it('returns a replay without running again, and still refuses a disabled user, also on a replay', async () => {
    let runs = 0;
    const once = command('test-once', z.strictObject({ orgId: id }), async ({ actor, input }, tx) => {
      await actor.require('loans.issue', input.orgId, undefined, tx);
      runs += 1;
      tx.set(db.doc('tests/once'), { runs });
      return { runs };
    });
    const requestId = randomUUID();
    expect(await call(once, lib, { orgId: ORG }, requestId)).toEqual({ runs: 1 });
    expect(await call(once, lib, { orgId: ORG }, requestId)).toEqual({ runs: 1 });
    // The answer was stored for this request: a replay returns it even after the membership has gone.
    await membership().update({ status: 'REVOKED', roles: [] });
    expect(await call(once, lib, { orgId: ORG }, requestId)).toEqual({ runs: 1 });
    expect(runs).toBe(1);

    await db.doc(`users/${lib.uid}`).update({ status: 'DISABLED' });
    expect(await failure(call(once, lib, { orgId: ORG }, requestId))).toBe('USER_INACTIVE');
    expect(await failure(call(once, lib, { orgId: ORG }))).toBe('USER_INACTIVE');
    expect(runs).toBe(1);
  });

  it('refuses a requestId sent again with other input; records from before the input was kept, or keyed, still replay', async () => {
    let runs = 0;
    const touch = command(
      'test-input',
      z.strictObject({ n: z.number(), note: z.string().default('') }),
      async ({ input }, tx) => {
        runs += 1;
        tx.set(db.doc('tests/input'), { n: input.n });
        return { n: input.n };
      },
      null,
      { open: 'A test action for replays and their input; it checks no access.' },
    );
    const requestId = randomUUID();
    expect(await call(touch, sa, { n: 1 }, requestId)).toEqual({ n: 1 });
    expect(await call(touch, sa, { note: '', n: 1 }, requestId)).toEqual({ n: 1 }); // the same input, keys in another order
    expect(await failure(call(touch, sa, { n: 2 }, requestId))).toBe('REQUEST_ID_REUSED');
    expect(runs).toBe(1);
    const idem = db.doc(`idempotency/test-input:${sa.uid}:${requestId}`);
    // The record keeps a keyed digest of the input, not the plain hash anyone could test guesses against.
    expect((await idem.get()).get('inputHash')).toBe(inputHash({ n: 1, note: '' }));
    expect(inputHash({ n: 1, note: '' })).not.toBe(legacyInputHash({ n: 1, note: '' }));
    // A record from before the digest was keyed still replays the same input, and still refuses another.
    await idem.update({ inputHash: legacyInputHash({ n: 1, note: '' }) });
    expect(await call(touch, sa, { n: 1 }, requestId)).toEqual({ n: 1 });
    expect(await failure(call(touch, sa, { n: 2 }, requestId))).toBe('REQUEST_ID_REUSED');
    await idem.update({ inputHash: FieldValue.delete() });
    expect(await call(touch, sa, { n: 2 }, requestId)).toEqual({ n: 1 });
    expect(runs).toBe(1);
  });

  it('runs the prepare step once: not on a replay, and not for a disabled user', async () => {
    let prepares = 0;
    let discards = 0;
    const staged = command(
      'test-staged',
      z.strictObject({ orgId: id }),
      async ({ actor, input, prepared }, tx) => {
        await actor.require('loans.issue', input.orgId, undefined, tx);
        tx.set(db.doc('tests/staged'), { prepared });
        return { prepared };
      },
      null,
      {
        prepare: async ({ actor, input }) => {
          await actor.require('loans.issue', input.orgId);
          prepares += 1;
          return `staged-${prepares}`;
        },
        discard: async () => {
          discards += 1;
        },
      },
    );
    const requestId = randomUUID();
    expect(await call(staged, lib, { orgId: ORG }, requestId)).toEqual({ prepared: 'staged-1' });
    expect(await call(staged, lib, { orgId: ORG }, requestId)).toEqual({ prepared: 'staged-1' });
    expect({ prepares, discards }).toEqual({ prepares: 1, discards: 0 });

    await db.doc(`users/${lib.uid}`).update({ status: 'DISABLED' });
    expect(await failure(call(staged, lib, { orgId: ORG }))).toBe('USER_INACTIVE');
    expect(await failure(call(staged, lib, { orgId: ORG }, requestId))).toBe('USER_INACTIVE');
    expect(prepares).toBe(1);
  });

  it('asks who is calling first, then checks the input, then the account', async () => {
    const plain = command(
      'test-plain',
      z.strictObject({ n: z.number() }),
      async ({ input }, tx) => {
        tx.set(db.doc('tests/plain'), { n: input.n });
        return { n: input.n };
      },
      null,
      { open: 'A test action for the order of the first checks; it checks no access.' },
    );
    expect(await call(plain, lib, { n: 1 })).toEqual({ n: 1 }); // no organization in the input: nothing more is read
    expect(await failure(call(plain, null, { n: 'x' }))).toBe('UNAUTHENTICATED');
    await db.doc(`users/${lib.uid}`).update({ status: 'DISABLED' });
    expect(await failure(call(plain, lib, { n: 'x' }))).toBe('INVALID_INPUT');
    expect(await failure(call(plain, lib, { n: 1 }))).toBe('USER_INACTIVE');
  });

  it('never builds a document path from an organization id that is not shaped like an id', async () => {
    const loose = command(
      'test-loose',
      z.strictObject({ orgId: z.string() }),
      async ({ input }, tx) => {
        tx.set(db.doc('tests/loose'), { orgId: input.orgId });
        return { ok: true };
      },
      null,
      { open: 'A test action for how an organization id is read; it checks no access.' },
    );
    expect(await call(loose, lib, { orgId: 'a/b' })).toEqual({ ok: true });
    expect(await call(loose, lib, { orgId: '../../users' })).toEqual({ ok: true });
  });

  it('gives a query the same: signed in, valid input, active account, and the membership for its permission check', async () => {
    const may = query('test-may', z.strictObject({ orgId: id }), async ({ actor, input }) => ({ may: await actor.can('loans.issue', input.orgId) }));
    const loose = query('test-looseQuery', z.strictObject({ orgId: z.string() }), async () => ({ ok: true }), { open: 'A test action for how an organization id is read; it checks no access.' });
    expect(await call(may, lib, { orgId: ORG }, null)).toEqual({ may: true });
    expect(await call(may, lib, { orgId: 'otherOrg' }, null)).toEqual({ may: false });
    expect(await call(may, sa, { orgId: ORG }, null)).toEqual({ may: true });
    expect(await call(loose, lib, { orgId: 'a/b' }, null)).toEqual({ ok: true });
    await membership().update({ status: 'REVOKED', roles: [] });
    expect(await call(may, lib, { orgId: ORG }, null)).toEqual({ may: false });

    expect(await failure(call(may, null, { orgId: 7 }, null))).toBe('UNAUTHENTICATED');
    await db.doc(`users/${lib.uid}`).update({ status: 'DISABLED' });
    expect(await failure(call(may, lib, { orgId: 7 }, null))).toBe('INVALID_INPUT');
    expect(await failure(call(may, lib, { orgId: ORG }, null))).toBe('USER_INACTIVE');
  });
});

// Fail closed (docs/ARCHITECTURE.md §5): a handler that never decided who may call it is refused, and nothing it did
// is kept. The decision is any permission check (whatever it answered) or an ownership check.
describe('command pipeline: a handler that checks nothing', () => {
  const count = async (path: string) => (await db.collection(path).get()).size;
  const written = async () => ({ tests: await count('tests'), idempotency: await count('idempotency'), audit: await count('platformAuditLogs') });

  it('is refused before its transaction commits: nothing it wrote is kept and the step after the commit never runs', async () => {
    let afterRuns = 0;
    const unchecked = command(
      'test-unchecked',
      z.strictObject({ n: z.number() }),
      async ({ actor, input }, tx) => {
        tx.set(db.doc('tests/unchecked'), { n: input.n });
        recordAudit(tx, { actorUid: actor.uid }, null, { action: 'test.unchecked', entityType: 'test', entityId: 'unchecked' });
        return { n: input.n };
      },
      async () => {
        afterRuns += 1;
      },
    );
    const before = await written();
    expect(await failure(call(unchecked, sa, { n: 1 }))).toBe('NO_ACCESS_CHECK'); // a Super Admin too: the action is broken
    expect(await written()).toEqual(before);
    expect(afterRuns).toBe(0);
  });

  it('withholds a query’s answer', async () => {
    const unchecked = query('test-uncheckedQuery', z.strictObject({}), async () => ({ secret: 'everything' }));
    expect(await failure(call(unchecked, sa, {}, null))).toBe('NO_ACCESS_CHECK');
  });

  it('stops a query that writes at its own assertDecided, before the write: the answer alone comes too late', async () => {
    const save =
      (checks: boolean) =>
      async ({ actor }: { actor: Actor }) => {
        if (checks) actor.requireSuperAdmin();
        actor.assertDecided();
        await db.doc(`tests/${checks ? 'checked' : 'unchecked'}Write`).set({ written: true });
        return { ok: true };
      };
    const before = await written();
    expect(await failure(call(query('test-uncheckedWrite', z.strictObject({}), save(false)), sa, {}, null))).toBe('NO_ACCESS_CHECK');
    expect(await written()).toEqual(before);
    expect(await call(query('test-checkedWrite', z.strictObject({}), save(true)), sa, {}, null)).toEqual({ ok: true });
    expect((await db.doc('tests/checkedWrite').get()).exists).toBe(true);
  });

  it('counts any decision: a check that said no, an ownership check, a Super Admin let through', async () => {
    const may = query('test-mayNot', z.strictObject({ orgId: id }), async ({ actor, input }) => ({ may: await actor.can('loans.issue', input.orgId) }));
    expect(await call(may, sa, { orgId: 'someOrg' }, null)).toEqual({ may: true });
    const nobody = await createUser('nobody@stories.test');
    expect(await call(may, nobody, { orgId: 'someOrg' }, null)).toEqual({ may: false });

    const own = command('test-own', z.strictObject({}), async ({ actor }, tx) => {
      actor.recordDecision(); // e.g. members/me.ts requireOwner: the record is the caller's own
      tx.set(db.doc(`tests/${actor.uid}`), { mine: true });
      return { ok: true };
    });
    expect(await call(own, nobody, {})).toEqual({ ok: true });

    const platform = command('test-platform', z.strictObject({}), async ({ actor }) => ({ admin: actor.asSuperAdmin() }));
    expect(await call(platform, sa, {})).toEqual({ admin: true });
    expect(await failure(call(platform, nobody, {}))).toBe('NO_ACCESS_CHECK'); // a "no" from asSuperAdmin decides nothing
  });

  it('decides again on every attempt of the transaction', async () => {
    let attempts = 0;
    const once = command('test-checksOnce', z.strictObject({}), async ({ actor }, tx) => {
      attempts += 1;
      if (attempts === 1) {
        actor.requireSuperAdmin();
        throw Object.assign(new Error('10 ABORTED: too much contention'), { code: 10 });
      }
      tx.set(db.doc('tests/checksOnce'), { attempts });
      return { attempts };
    });
    expect(await failure(call(once, sa, {}))).toBe('NO_ACCESS_CHECK');
    expect(attempts).toBe(2);
    expect((await db.doc('tests/checksOnce').get()).exists).toBe(false);
  });

  it('refuses a prepare step that checks nothing before the transaction, and undoes what it made', async () => {
    let handled = 0;
    let discarded = 0;
    const staged = command(
      'test-uncheckedPrepare',
      z.strictObject({}),
      async ({ actor }) => {
        actor.requireSuperAdmin();
        handled += 1;
        return { ok: true };
      },
      null,
      {
        prepare: async () => 'staged',
        discard: async () => {
          discarded += 1;
        },
      },
    );
    expect(await failure(call(staged, sa, {}))).toBe('NO_ACCESS_CHECK');
    expect({ handled, discarded }).toEqual({ handled: 0, discarded: 1 });
  });

  it('lets an action declared open through, and an open action must say why', async () => {
    const open = query('test-open', z.strictObject({}), async () => ({ ok: true }), { open: 'A test action that anyone signed in may call.' });
    expect(await call(open, sa, {}, null)).toEqual({ ok: true });
    expect(() => query('test-openNoReason', z.strictObject({}), async () => ({ ok: true }), { open: ' ' })).toThrow('must say why');
  });
});

describe('claims', () => {
  it('marks role changes stale until the token is updated, and the maintenance job finishes interrupted ones', async () => {
    const org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
    const central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
    const lib = await createUser('lib@stories.test');
    await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib.email, roles: ['LIBRARIAN'], branchIds: [central] });
    expect((await db.doc(`users/${lib.uid}`).get()).get('claimsStale')).toBe(false);
    expect((await auth.getUser(lib.uid)).customClaims?.o?.[org]).toMatchObject({ r: ['LIB'], b: [central], p: expect.stringMatching(/^(?:[0-9a-z][0-9a-z])+$/i) });

    // A revoke whose token update never happened (e.g. the function was cut off after the commit).
    await db.doc(`users/${lib.uid}/memberships/${org}`).update({ status: 'REVOKED', roles: [] });
    await db.doc(`users/${lib.uid}`).update({ claimsStale: true });
    const run = await syncStaleClaims();
    expect(run).toMatchObject({ changed: 1, failed: 0 });
    expect((await auth.getUser(lib.uid)).customClaims?.o).toEqual({});
    expect((await db.doc(`users/${lib.uid}`).get()).get('claimsStale')).toBe(false);
  });
});

describe('sweep', () => {
  it('pages through everything and never lets one bad document stop the rest', async () => {
    await Promise.all(Array.from({ length: 7 }, (_, i) => db.doc(`sweepItems/i${i}`).set({ due: true, n: i })));
    const seen: number[] = [];
    const run = await sweep(
      'test',
      db.collection('sweepItems').where('due', '==', true),
      async (doc) => {
        if (doc.get('n') === 2) throw new Error('bad record');
        seen.push(doc.get('n'));
        return doc.get('n') % 2 === 0;
      },
      { pageSize: 3, concurrency: 2 },
    );
    expect(seen.sort()).toEqual([0, 1, 3, 4, 5, 6]);
    expect(run).toEqual({ processed: 7, changed: 3, failed: 1, complete: true });
  });
});

describe('notifications', () => {
  it('the same notice (key, recipient and kind) is written once, with one WhatsApp copy, however often it is sent', async () => {
    clearSwitchboardCache();
    await db.doc('orgs/orgN/config/whatsapp').set({ branches: { b1: ['staff_alert'] } });
    const emp = await createUser('emp@stories.test');
    const notice: Notice = { orgId: 'orgN', kind: 'leave.approved', title: 'Your leave was approved', key: 'request-1' };
    const id = noticeId('request-1', emp.uid, 'leave.approved');
    const outbox = async () => (await db.collection('orgs/orgN/whatsappOutbox').get()).docs.map((d) => d.id);

    expect(
      await notifyNew(
        [
          { uid: emp.uid, notice },
          { uid: emp.uid, notice },
          { uid: sa.uid, notice },
        ],
        sa.uid,
      ),
    ).toBe(1);
    expect((await db.doc(`users/${emp.uid}/notifications/${id}`).get()).data()).toMatchObject({ orgId: 'orgN', kind: 'leave.approved', title: 'Your leave was approved', read: false });
    expect(await outbox()).toEqual([`staff_${id}`]);
    await db.doc(`users/${emp.uid}/notifications/${id}`).update({ read: true });
    // Run again (a job or a step after the commit that failed part way): nothing new, nothing marked unread.
    expect(await notifyNew([{ uid: emp.uid, notice }])).toBe(0);
    expect((await db.collection(`users/${emp.uid}/notifications`).get()).size).toBe(1);
    expect((await db.doc(`users/${emp.uid}/notifications/${id}`).get()).get('read')).toBe(true);
    expect(await outbox()).toHaveLength(1);
    // The WhatsApp copy is never written twice: a batch that would send it again fails rather than resend it.
    const again = db.batch();
    notify(again, emp.uid, notice);
    await expect(again.commit()).rejects.toMatchObject({ code: 6 });

    // Another request, or another kind of notice: a notice of its own. In-app only when asked.
    expect(
      await notifyNew([
        { uid: emp.uid, notice: { ...notice, key: 'request-2', whatsapp: false } },
        { uid: emp.uid, notice: { ...notice, kind: 'leave.cancelled' } },
      ]),
    ).toBe(2);
    expect((await db.collection(`users/${emp.uid}/notifications`).get()).size).toBe(3);
    expect(await outbox()).toHaveLength(2);
  });
});
