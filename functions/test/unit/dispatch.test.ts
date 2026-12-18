import type { CallableFunction, CallableRequest } from 'firebase-functions/v2/https';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { errors } from '../../src/core/errors.js';
import { router } from '../../src/core/router.js';
import { lookupIn, type Routes } from '../../src/routes.js';

// What the router does with each call (core/dispatch.ts) when the action's domain loads on first use (routes.ts):
// it fails closed. A lookup that fails, finds nothing or finds an action twice runs no handler, and an action of a
// module that is off is refused before its handler runs. The switches themselves are tested against the emulator
// (test/emulator/modules.test.ts); here they are stood in for.

const switches = vi.hoisted(() => ({
  module: undefined as string | undefined,
  refusal: null as null | Error | (() => Promise<never>),
}));
vi.mock('../../src/core/modules.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/modules.js')>()),
  moduleOfRoute: () => switches.module,
  moduleRefusal: async () => {
    if (typeof switches.refusal === 'function') return switches.refusal();
    return switches.refusal;
  },
}));

/** A handler that only says whether it ran. */
const handler = () => {
  const run = vi.fn(async () => ({ ran: true }));
  return { run, fn: { run } as unknown as CallableFunction<unknown, unknown> };
};

const callAs = (fn: ReturnType<typeof router>, data: Record<string, unknown>, uid: string | null = 'u1') =>
  fn.run({ data, auth: uid ? { uid, token: {} } : undefined, rawRequest: {}, acceptsStreaming: false } as unknown as CallableRequest);

const reasonOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { details?: { reason?: string } }).details?.reason;
  }
  throw new Error('expected the call to be refused');
};

beforeEach(() => {
  switches.module = undefined;
  switches.refusal = null;
});

describe('a domain loaded on first use', () => {
  it('that fails to load refuses the call as INTERNAL and runs nothing', async () => {
    const { run } = handler();
    const fn = router(async () => {
      throw new Error('boom: the domain could not be loaded');
    });
    expect(await reasonOf(callAs(fn, { action: 'books-create' }))).toBe('INTERNAL');
    expect(run).not.toHaveBeenCalled();
  });

  it('that has no such action refuses it as UNKNOWN_ACTION', async () => {
    const fn = router(async () => undefined);
    expect(await reasonOf(callAs(fn, { action: 'books-nope' }))).toBe('UNKNOWN_ACTION');
    expect(await reasonOf(callAs(fn, {}))).toBe('UNKNOWN_ACTION');
  });

  it('runs the action once it has loaded, with the input it was sent', async () => {
    const { run, fn: action } = handler();
    const fn = router(async (name) => {
      await new Promise((r) => setTimeout(r, 5)); // the domain loads
      return name === 'books-create' ? action : undefined;
    });
    expect(await callAs(fn, { action: 'books-create', title: 'Malgudi Days' })).toEqual({ ran: true });
    expect(run).toHaveBeenCalledTimes(1);
    expect((run.mock.calls[0] as unknown as [CallableRequest])[0].data).toEqual({ title: 'Malgudi Days' });
  });

  it('two domains defining one action refuse it, and run neither', async () => {
    const one = handler();
    const two = handler();
    const tables: Record<string, Routes> = { members: { 'me-twice': one.fn }, memberDelivery: { 'me-twice': two.fn, 'me-once': two.fn } };
    const fn = router(lookupIn(['members', 'memberDelivery'], async (t) => tables[t]));
    expect(await reasonOf(callAs(fn, { action: 'me-twice' }))).toBe('INTERNAL');
    expect(one.run).not.toHaveBeenCalled();
    expect(two.run).not.toHaveBeenCalled();
    expect(await callAs(fn, { action: 'me-once' })).toEqual({ ran: true });
  });
});

describe('the module switches, for an action loaded on first use', () => {
  it('refuse an action of a module that is off before its handler runs', async () => {
    const { run, fn: action } = handler();
    switches.module = 'hr';
    switches.refusal = errors.moduleOff('HR is switched off for this branch.');
    const fn = router(async () => action);
    expect(await reasonOf(callAs(fn, { action: 'leave-apply', orgId: 'o1' }))).toBe('MODULE_OFF');
    expect(run).not.toHaveBeenCalled();
  });

  it('refuse as busy when they cannot be read, and run nothing', async () => {
    const { run, fn: action } = handler();
    switches.module = 'hr';
    switches.refusal = async () => {
      throw new Error('the database is unavailable');
    };
    const fn = router(async () => action);
    expect(await reasonOf(callAs(fn, { action: 'leave-apply', orgId: 'o1' }))).toBe('BUSY');
    expect(run).not.toHaveBeenCalled();
  });

  it('ask a caller who is not signed in to sign in, before reading them', async () => {
    const { run, fn: action } = handler();
    switches.module = 'hr';
    const fn = router(async () => action);
    expect(await reasonOf(callAs(fn, { action: 'leave-apply', orgId: 'o1' }, null))).toBe('UNAUTHENTICATED');
    expect(run).not.toHaveBeenCalled();
  });

  it('let an action of a module that is on run', async () => {
    const { run, fn: action } = handler();
    switches.module = 'hr';
    const fn = router(async () => action);
    expect(await callAs(fn, { action: 'leave-apply', orgId: 'o1' })).toEqual({ ran: true });
    expect(run).toHaveBeenCalledTimes(1);
  });
});
