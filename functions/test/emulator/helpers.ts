import { randomUUID } from 'node:crypto';

import type { DocumentData, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import type { CallableFunction, CallableRequest } from 'firebase-functions/v2/https';
import { expect } from 'vitest';

import { auth, db } from '../../src/core/firebase.js';
import { counterRef } from '../../src/core/limits.js';
import type { Permission } from '../../src/generated/rbac.js';

const PROJECT = 'demo-storymaze';

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  throw new Error('Emulator tests must run under `firebase emulators:exec --only firestore,auth,storage`.');
}

export async function resetEmulators() {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, {
    method: 'DELETE',
  });
  await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/accounts`, {
    method: 'DELETE',
  });
}

export interface TestUser {
  uid: string;
  email: string;
  verified: boolean;
  /** The sign-in the calls are made from (the ID token's auth_time, seconds); TEST_SIGN_IN unless a test signs in anew. */
  authTime?: number;
  /** Custom claims the calls' token carries (none unless a test gives them: the pipeline reads the documents). */
  claims?: Record<string, unknown>;
}

/**
 * The sign-in every test user's calls are made from (the ID token's auth_time, seconds). Every test user has passed
 * the second sign-in step for it, so roles that ask for the step (Super Admin, Branch Owner) work as they did before
 * it; functions/test/emulator/secondStep.test.ts signs in anew (`signedInAgain`) to test the step itself.
 */
export const TEST_SIGN_IN = 1_800_000_000;

/** Creates an Auth user plus their users/{uid} profile, as first sign-in would (with the second step passed, see TEST_SIGN_IN). */
export async function createUser(email: string, opts: { verified?: boolean; superAdmin?: boolean } = {}): Promise<TestUser> {
  const u = await auth.createUser({ email, password: 'password123', displayName: email.split('@')[0], emailVerified: opts.verified ?? true });
  await db.doc(`users/${u.uid}`).set({
    uid: u.uid,
    email,
    displayName: u.displayName,
    status: 'ACTIVE',
    platformRoles: opts.superAdmin ? ['SUPER_ADMIN'] : [],
    claimsVersion: 0,
    secondStep: { done: [TEST_SIGN_IN] },
  });
  return { uid: u.uid, email, verified: opts.verified ?? true };
}

/** The same person signed in again (a new auth_time): the second sign-in step is asked for afresh. */
export const signedInAgain = (user: TestUser, authTime = (user.authTime ?? TEST_SIGN_IN) + 60): TestUser => ({ ...user, authTime });

/** Invokes a callable in-process as `user` (bypasses HTTP, keeps the full pipeline). */
export function call<R>(fn: CallableFunction<unknown, unknown>, user: TestUser | null, data: Record<string, unknown>, requestId: string | null = randomUUID()): Promise<R> {
  const req = {
    data: requestId ? { ...data, requestId } : data,
    auth: user ? { uid: user.uid, token: { ...user.claims, email: user.email, email_verified: user.verified, auth_time: user.authTime ?? TEST_SIGN_IN } } : undefined,
    rawRequest: {},
    acceptsStreaming: false,
  } as unknown as CallableRequest;
  return fn.run(req) as Promise<R>;
}

/** Resolves to the error's `details.reason` (or code) so tests can assert on it. */
export async function failure(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string }; code?: string };
    return err.details?.reason ?? err.code ?? String(e);
  }
  throw new Error('expected the call to fail');
}

export const address = { line1: '12 MG Road', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001' };
export const contact = { phone: '+91 80 1234 5678' };

/**
 * Uses up an hourly limit (core/limits.ts), as `max` tries would, for this clock hour and the next: a test that
 * crosses the turn of the hour still meets a full counter.
 */
export async function useUp(key: string, max: number) {
  await Promise.all([Date.now(), Date.now() + 3_600_000].map((at) => counterRef(key, at).set({ count: max })));
}

/** How many tries `key` has counted this clock hour. */
export async function tries(key: string): Promise<number> {
  return ((await counterRef(key).get()).get('count') as number | undefined) ?? 0;
}

/** Waits out the last seconds of a clock hour, so the tries a test counts all land in one hour's counter. */
export async function awayFromTheHour(seconds = 20) {
  const left = 3_600_000 - (Date.now() % 3_600_000);
  if (left < seconds * 1000) await new Promise((resolve) => setTimeout(resolve, left + 100));
}

/**
 * Audit entries of an organization with their details (`orgs/{o}/auditDetails`, core/audit.ts) read back onto them as
 * `before` and `after`, for tests that check what an entry recorded. The line itself holds neither.
 */
export async function withDetails(orgId: string, lines: QueryDocumentSnapshot[]): Promise<DocumentData[]> {
  if (!lines.length) return [];
  const details = await db.getAll(...lines.map((l) => db.doc(`orgs/${orgId}/auditDetails/${l.id}`)));
  return lines.map((l, i) => ({ ...l.data(), before: details[i].get('before') ?? null, after: details[i].get('after') ?? null }));
}

/** An organization's audit entries for one action, details included (see `withDetails`). */
export const auditEntries = async (orgId: string, action: string) => withDetails(orgId, (await db.collection(`orgs/${orgId}/auditLogs`).where('action', '==', action).get()).docs);

/**
 * Checks that an action's entries keep what changed apart from the line every audit reader sees: no `before` or
 * `after` on the line, which says it has details, and details at the line's branch for those holding `need`.
 * Resolves to the entries with their details (see `withDetails`).
 */
export async function expectDetailsApart(orgId: string, action: string, need: Permission | null): Promise<DocumentData[]> {
  const lines = (await db.collection(`orgs/${orgId}/auditLogs`).where('action', '==', action).get()).docs;
  expect(lines.length, `no ${action} entry`).toBeGreaterThan(0);
  for (const line of lines) {
    expect(Object.keys(line.data()), action).not.toContain('before');
    expect(Object.keys(line.data()), action).not.toContain('after');
    expect(line.get('hasDetails'), action).toBe(true);
    const details = await db.doc(`orgs/${orgId}/auditDetails/${line.id}`).get();
    expect(details.data(), action).toMatchObject({ branchId: line.get('branchId'), need });
  }
  return withDetails(orgId, lines);
}
