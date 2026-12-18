import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import { enablePerf, pendingTallies, timed } from '../../src/core/perf.js';
import { cachedDoc, enableReadCache } from '../../src/core/readCache.js';
import * as fns from '../../src/index.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import { address, call, contact, createUser, resetEmulators, type TestUser } from './helpers.js';

// The instance's few seconds' memory of an organization's and a branch's own documents (core/readCache.ts): what
// another instance changes shows within READ_CACHE_MS; what a command on this instance changes shows at once.

let sa: TestUser;
let org: string, central: string;

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Cached Org', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  enableReadCache(true);
});
afterEach(() => {
  enableReadCache(false);
  enablePerf(false);
});

const nameNow = async () => (await cachedDoc(db.doc(`orgs/${org}/branches/${central}`))).get('name') as string;

describe('the read cache', () => {
  it('reads a document once for a few seconds; a command of this instance on the organization forgets it', async () => {
    expect(await nameNow()).toBe('Central');
    // Another instance renames it: this one shows its copy for a few seconds more.
    await db.doc(`orgs/${org}/branches/${central}`).update({ name: 'Renamed Elsewhere' });
    expect(await nameNow()).toBe('Central');
    // A command here about the organization: its change shows at once.
    await call(fns.api, sa, { action: 'branches-update', orgId: org, branchId: central, name: 'Central Library' });
    expect(await nameNow()).toBe('Central Library');
  });

  it('costs no read while it remembers, which the speed figures show', async () => {
    enablePerf(true);
    await timed('test-cached', nameNow);
    await timed('test-cached', nameNow);
    expect(pendingTallies().find((t) => t.name === 'test-cached')).toMatchObject({ n: 2, reads: 1, maxReads: 1 });
  });

  it('is off unless switched on: the tests and emulators read every time', async () => {
    enableReadCache(false);
    expect(await nameNow()).toBe('Central');
    await db.doc(`orgs/${org}/branches/${central}`).update({ name: 'Renamed Elsewhere' });
    expect(await nameNow()).toBe('Renamed Elsewhere');
  });
});
