import { logger } from 'firebase-functions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CLIENT_ERROR_KEYS, CLIENT_ERROR_LIMITS } from '../../src/platform/clientErrors.js';
import { handleSitePublic } from '../../src/site/public.js';
import { awayFromTheHour, resetEmulators, tries, useUp } from './helpers.js';

// POST /api/client-error (platform/clientErrors.ts): the staff console and the member app report the failures people
// meet; each becomes one Cloud Error Reporting event, masked and within hourly limits. The answer never says which.
const reply = () => {
  const r = { code: 0, body: undefined as unknown, headers: {} as Record<string, string> };
  const res = {
    status(n: number) {
      r.code = n;
      return res;
    },
    set(k: string, v: string) {
      r.headers[k] = v;
      return res;
    },
    json(b: unknown) {
      r.body = b;
    },
    send(b?: unknown) {
      r.body = b;
    },
  };
  return { r, res };
};
const request = (body: unknown, { ip = '203.0.113.7', method = 'POST' } = {}) =>
  ({ method, path: '/api/client-error', url: '/api/client-error', body, headers: { 'x-forwarded-for': ip, 'user-agent': 'Mozilla/5.0 (Test)' }, ip }) as never;
const send = async (body: unknown, opts?: { ip?: string; method?: string }) => {
  const { r, res } = reply();
  await handleSitePublic(request(body, opts), res as never);
  return r;
};

const report = (over: Record<string, unknown> = {}) => ({
  app: 'staff',
  message: 'TypeError: Cannot read properties of undefined (reading \u2018fullName\u2019) for asha@example.com',
  stack: 'TypeError: Cannot read properties of undefined\n    at MemberCard (https://app.stories.test/assets/Members-Bx7kQ2aZ.js?v=2:1:5321)\n    at render (https://app.stories.test/assets/react-Cq1.js:1:99)',
  route: '/members/:memberId',
  build: '0123456789ab',
  where: 'boundary',
  ...over,
});

let written: Record<string, unknown>[];
beforeEach(async () => {
  await resetEmulators();
  written = [];
  vi.spyOn(logger, 'write').mockImplementation((entry) => void written.push(entry as unknown as Record<string, unknown>));
});
afterEach(() => vi.restoreAllMocks());

describe('browser error reports', () => {
  it('logs each report as an Error Reporting event of its app and build, masked', async () => {
    expect(await send(report())).toMatchObject({ code: 204 });
    expect(await send(JSON.stringify(report({ app: 'member', route: '/account/loans/123456', build: 'fedcba987654', where: 'promise', stack: '' })))).toMatchObject({ code: 204 });

    expect(written).toHaveLength(2);
    const [staff, member] = written;
    expect(staff).toMatchObject({
      severity: 'ERROR',
      '@type': 'type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent',
      serviceContext: { service: 'stories-staff', version: '0123456789ab' },
      context: { httpRequest: { url: '/members/:memberId', userAgent: 'Mozilla/5.0 (Test)' }, reportLocation: { filePath: '/members/:memberId', functionName: 'boundary' } },
      clientError: { app: 'staff', route: '/members/:memberId', build: '0123456789ab', where: 'boundary' },
    });
    const message = String(staff.message);
    expect(message).toContain('for <email>');
    expect(message).toContain('at MemberCard (https://app.stories.test/assets/Members-Bx7kQ2aZ.js:1:5321)');
    expect(message).not.toContain('asha@example.com');
    expect(message).not.toContain('?v=2');
    expect(member).toMatchObject({ serviceContext: { service: 'stories-member', version: 'fedcba987654' }, clientError: { route: '/account/loans/:id', where: 'promise' } });
    // Nothing is kept but the limit counters: not the visitor's address, not the report.
    expect(JSON.stringify(written)).not.toContain('203.0.113.7');
  });

  it('answers the same to what it cannot use, and logs nothing for it', async () => {
    expect(await send('not json')).toMatchObject({ code: 204 });
    expect(await send({ message: 'no app' })).toMatchObject({ code: 204 });
    expect(await send(report({ app: 'admin' }))).toMatchObject({ code: 204 });
    expect(await send(report({ message: '' }))).toMatchObject({ code: 204 });
    expect(written).toHaveLength(0);
    // A newer app's extra fields are dropped, not refused.
    expect(await send(report({ addedLater: true }))).toMatchObject({ code: 204 });
    expect(written).toHaveLength(1);
    expect(JSON.stringify(written[0])).not.toContain('addedLater');
  });

  it('takes reports by POST only', async () => {
    const r = await send(undefined, { method: 'GET' });
    expect(r.code).toBe(405);
    expect(r.headers.Allow).toBe('POST');
    expect(written).toHaveLength(0);
  });

  it('keeps 30 reports an hour from one visitor', async () => {
    await awayFromTheHour();
    for (let n = 0; n < CLIENT_ERROR_LIMITS.perVisitor + 3; n++) expect((await send(report({ message: `Error ${n}` }), { ip: '198.51.100.4' })).code).toBe(204);
    expect(written).toHaveLength(CLIENT_ERROR_LIMITS.perVisitor);
    // Another visitor still gets through.
    await send(report(), { ip: '198.51.100.5' });
    expect(written).toHaveLength(CLIENT_ERROR_LIMITS.perVisitor + 1);
  });

  it('stops logging once everyone together reached the hourly cap, whatever address the caller claims', async () => {
    await awayFromTheHour();
    await send(report(), { ip: '198.51.100.6' });
    expect(await tries(CLIENT_ERROR_KEYS.all)).toBe(1);
    await useUp(CLIENT_ERROR_KEYS.all, CLIENT_ERROR_LIMITS.all);
    for (const ip of ['198.51.100.7', '198.51.100.8', '198.51.100.9']) expect((await send(report(), { ip })).code).toBe(204);
    expect(written).toHaveLength(1);
    expect(await tries(CLIENT_ERROR_KEYS.all)).toBe(CLIENT_ERROR_LIMITS.all);
  });
});
