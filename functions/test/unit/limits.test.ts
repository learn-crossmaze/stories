import type { Transaction } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { clientOf, command, query } from '../../src/core/callable.js';
import { counterRef, readLimits, routeLimits } from '../../src/core/limits.js';
import { hasVerifiedEmail } from '../../src/members/limits.js';

const AT = Date.parse('2026-12-17T09:59:59.999Z');

/** A transaction stand-in that serves counts from `stored` and keeps what is written. */
function fakeTx(stored: Record<string, number>) {
  const written: Record<string, unknown> = {};
  const tx = {
    getAll: async (...refs: { path: string }[]) => refs.map((r) => ({ get: (field: string) => (field === 'count' ? stored[r.path] : undefined) })),
    set: (ref: { path: string }, data: unknown) => {
      written[ref.path] = data;
    },
  } as unknown as Transaction;
  return { tx, written };
}

describe('hourly limits (core/limits.ts)', () => {
  it('keeps one counter per key and clock hour (UTC)', () => {
    expect(counterRef('me-join:uid:abc', AT).path).toBe('rateLimits/me-join:uid:abc@2026-12-17T09');
    expect(counterRef('me-join:uid:abc', AT + 1).path).toBe('rateLimits/me-join:uid:abc@2026-12-17T10');
    // A key that can't be a document id as it is (a slash would make a path) is hashed.
    expect(counterRef('site/../x', AT).path).toMatch(/^rateLimits\/[0-9a-f]{64}@2026-12-17T09$/);
  });

  it('counts per caller, and per organization when asked', () => {
    expect(routeLimits('me-pay', { perUser: 20 }, 'u1', 'o1')).toEqual([{ key: 'me-pay:uid:u1', max: 20 }]);
    expect(routeLimits('me-join', { perUser: 10, perOrg: 300 }, 'u1', 'o1')).toEqual([
      { key: 'me-join:uid:u1', max: 10 },
      { key: 'me-join:org:o1', max: 300 },
    ]);
    expect(() => routeLimits('me-join', { perUser: 10, perOrg: 300 }, 'u1', undefined)).toThrow('orgId');
  });

  it('counts a try in every counter while each has room, and names the one it fills', async () => {
    const limits = [
      { key: 'a', max: 3 },
      { key: 'b', max: 10 },
    ];
    const { tx, written } = fakeTx({ 'rateLimits/a@2026-12-17T09': 2 });
    const tally = await readLimits(tx, limits, AT);
    expect(tally.full).toBeNull();
    expect(tally.count()).toEqual([limits[0]]);
    expect(written).toEqual({
      'rateLimits/a@2026-12-17T09': { count: 3, expireAt: expect.anything() },
      'rateLimits/b@2026-12-17T09': { count: 1, expireAt: expect.anything() },
    });
    // Kept until an hour after its own hour ends.
    expect((written['rateLimits/b@2026-12-17T09'] as { expireAt: { toMillis(): number } }).expireAt.toMillis()).toBe(Date.parse('2026-12-17T11:00:00Z'));
  });

  it('refuses once any counter is full, and then counts nothing', async () => {
    const limits = [
      { key: 'a', max: 3 },
      { key: 'b', max: 10 },
    ];
    const { tx, written } = fakeTx({ 'rateLimits/a@2026-12-17T09': 1, 'rateLimits/b@2026-12-17T09': 10 });
    const tally = await readLimits(tx, limits, AT);
    expect(tally.full).toBe(limits[1]);
    expect(() => tally.count()).toThrow('used up');
    expect(written).toEqual({});
  });

  it('counts sign-up tries toward the library-wide cap only for a verified email', () => {
    expect(hasVerifiedEmail({ email: 'asha@stories.test', emailVerified: true })).toBe(true);
    expect(hasVerifiedEmail({ email: 'asha@stories.test', emailVerified: false })).toBe(false);
    expect(hasVerifiedEmail({ email: null, emailVerified: true })).toBe(false);
  });

  it('refuses a limit that could never be counted, when the action is defined', () => {
    const noOrg = z.strictObject({ memberId: z.string() });
    expect(() => command('test-noOrg', noOrg, async () => null, null, { limit: { perUser: 5, perOrg: 50 } })).toThrow('orgId');
    expect(() => query('test-zero', noOrg, async () => null, { limit: { perUser: 0 } })).toThrow('above 0');
    expect(() => query('test-half', noOrg, async () => null, { limit: { perUser: 2.5 } })).toThrow('above 0');
    // Who counts toward an organization-wide limit means nothing without one.
    expect(() => command('test-orgCounts', z.strictObject({ orgId: z.string() }), async () => null, null, { limit: { perUser: 5, orgCounts: () => true } })).toThrow('perOrg');
    expect(() => command('test-org', z.strictObject({ orgId: z.string() }), async () => null, null, { limit: { perUser: 5, perOrg: 50 } })).not.toThrow();
  });
});

// 2026-12-18: an offer's answer keeps where it came from as evidence (docs/HRMS.md §12). The first X-Forwarded-For
// entry is the caller's own word; the right-hand ones are added by Google's servers, so the chain is kept too.
describe('where a request came from (core/callable.ts clientOf)', () => {
  it('keeps the first address, the chain as it arrived (its last six entries) and the browser', () => {
    const headers = { 'x-forwarded-for': '1.2.3.4, 5.6.7.8, 9.9.9.9', 'user-agent': ' Test browser ' };
    expect(clientOf({ headers })).toEqual({ ip: '1.2.3.4', forwardedFor: '1.2.3.4, 5.6.7.8, 9.9.9.9', userAgent: 'Test browser' });
    // A caller who sends a long made-up chain can't push out the entries the platform added on the right.
    const forged = [...Array.from({ length: 20 }, (_, i) => `10.0.0.${i}`), '203.0.113.7'].join(',');
    expect(clientOf({ headers: { 'x-forwarded-for': forged } }).forwardedFor).toBe('10.0.0.15, 10.0.0.16, 10.0.0.17, 10.0.0.18, 10.0.0.19, 203.0.113.7');
  });

  it('falls back to the connection address, and to nothing at all', () => {
    expect(clientOf({ headers: {}, ip: '198.51.100.2' })).toEqual({ ip: '198.51.100.2', forwardedFor: null, userAgent: null });
    expect(clientOf(undefined)).toEqual({ ip: null, forwardedFor: null, userAgent: null });
  });
});
