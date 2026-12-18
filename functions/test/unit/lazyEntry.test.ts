import type { CallableRequest } from 'firebase-functions/v2/https';
import { describe, expect, it, vi } from 'vitest';

// The deployed functions load their code on first use (functions/src/index.ts). Code that fails to load must fail the
// call, never leave it waiting or run anything else: `api` refuses the action (INTERNAL), an HTTP function answers 500,
// a job's run fails. Here the website's pages and the HR domain fail to load.
vi.mock('../../src/site/pages.js', () => {
  throw new Error('boom: the website pages could not be loaded');
});
vi.mock('../../src/hr/index.js', () => {
  throw new Error('boom: HR could not be loaded');
});

const fns = await import('../../src/index.js');

/** Enough of an HTTP response for the handlers and firebase-functions' error answer. */
function response() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headersSent: false,
    ended: false,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    set: () => res,
    send(body?: unknown) {
      res.body = body;
      return res.end();
    },
    end() {
      res.headersSent = true;
      res.ended = true;
      return res;
    },
  };
  return res;
}

/** Fails the test instead of waiting for ever. */
const within = <T>(p: Promise<T>, ms = 5000) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms))]);

describe('a function whose code fails to load', () => {
  it('an HTTP function answers 500 at once', async () => {
    const res = response();
    const req = { method: 'GET', headers: {}, path: '/blog/hello', url: '/blog/hello', query: {} };
    await within(Promise.resolve(fns.sitePages(req as never, res as never)));
    expect(res).toMatchObject({ ended: true, statusCode: 500 });
  });

  it('`api` refuses the action as INTERNAL, and the actions of other domains still run their checks', async () => {
    const call = (data: Record<string, unknown>) =>
      fns.api.run({ data, auth: { uid: 'u1', token: {} }, rawRequest: {}, acceptsStreaming: false } as unknown as CallableRequest);
    await expect(within(call({ action: 'leave-apply' }))).rejects.toMatchObject({ details: { reason: 'INTERNAL' } });
    // Another domain loads: its own pipeline refuses the empty input in plain words.
    await expect(within(call({ action: 'authors-create' }))).rejects.toMatchObject({ details: { reason: 'INVALID_INPUT' } });
  });

  it('a scheduled job’s run fails', async () => {
    // (Vitest wraps the module's own error in its own words.)
    await expect(within(Promise.resolve(fns.scheduled.accrueLeave.run({ scheduleTime: new Date().toISOString() } as never)))).rejects.toBeInstanceOf(Error);
  });
});
