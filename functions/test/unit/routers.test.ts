import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it, vi } from 'vitest';

import { actionInfo } from '../../src/core/callable.js';
import { ENFORCE_APP_CHECK, REGION } from '../../src/core/firebase.js';
import { router } from '../../src/core/router.js';
import { SEALING_KEY } from '../../src/core/secrets.js';
import { hasVerifiedEmail } from '../../src/members/limits.js';
import { everyAction, legacyRoutes, loadTable, lookupAction, lookupLegacy, merge, PREFIXES, ROUTERS, type RouterName, TABLE_NAMES } from '../../src/routes.js';

// Every domain loaded, as the maintenance job loads them (routes.ts); `api` loads each on its first call.
const API_ROUTES = await everyAction();
const ROUTES = await legacyRoutes();

/** The options each callable was declared with (the real `onCall` still does the work). */
const onCallOptions = vi.hoisted(() => [] as unknown[]);
vi.mock('firebase-functions/v2/https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase-functions/v2/https')>();
  const onCall = ((opts: never, handler: never) => {
    onCallOptions.push(opts);
    return actual.onCall(opts, handler);
  }) as typeof actual.onCall;
  return { ...actual, onCall };
});

// The web app calls `api`; while the backend is older than the web build it falls back to the older router,
// picked from the action's prefix (apps/web/src/data/api.ts).
function webRouters(): Record<string, string> {
  const src = readFileSync(new URL('../../../apps/web/src/data/api.ts', import.meta.url), 'utf8');
  const table = /const ROUTERS: Record<string, string> = \{([\s\S]*?)\};/.exec(src)?.[1] ?? '';
  return Object.fromEntries([...table.matchAll(/(\w+):\s*'(\w+)'/g)].map((m) => [m[1], m[2]]));
}

describe('routers', () => {
  it('every action prefix belongs to exactly one router', () => {
    const owner = new Map<string, string>();
    for (const [router, routes] of Object.entries(ROUTES)) {
      for (const action of Object.keys(routes)) {
        const prefix = action.split('-')[0];
        expect(owner.get(prefix) ?? router, `${action} is split across routers`).toBe(router);
        owner.set(prefix, router);
      }
    }
  });

  it('no action takes an input named `action` (the router uses it for the action name)', () => {
    const offenders = readdirSync(new URL('../../src', import.meta.url), { recursive: true })
      .filter((f) => String(f).endsWith('.ts'))
      .filter((f) => /strictObject\(\{[^}]*\baction:\s*z\./.test(readFileSync(new URL(`../../src/${f}`, import.meta.url), 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('the web app falls back to the older router that serves the action', () => {
    const web = webRouters();
    for (const [router, routes] of Object.entries(ROUTES)) {
      for (const action of Object.keys(routes)) expect(web[action.split('-')[0]], action).toBe(router);
    }
  });

  it('`api` serves every action of the older routers, each exactly once, with the same handler', () => {
    const legacy = Object.values(ROUTES).flatMap((routes) => Object.entries(routes));
    expect(Object.keys(API_ROUTES).sort()).toEqual(legacy.map(([action]) => action).sort()); // equal as lists: nothing missing, extra or twice
    for (const [action, fn] of legacy) expect(API_ROUTES[action], action).toBe(fn);
  });

  it('refuses to join tables that define the same action twice', () => {
    const fn = API_ROUTES['books-create'];
    expect(merge({ 'a-one': fn }, { 'b-two': fn })).toEqual({ 'a-one': fn, 'b-two': fn });
    expect(() => merge({ 'a-one': fn }, { 'b-two': fn, 'a-one': fn })).toThrow('a-one');
  });

  it('every action is made by query() or command() under its own name, so the pipeline checks it', () => {
    for (const [action, fn] of Object.entries(API_ROUTES)) expect(actionInfo(fn)?.name, action).toBe(action);
  });

  it('only the actions meant for anyone signed in are open, and each says why (test/emulator/routesClosed.test.ts)', () => {
    const open = Object.entries(API_ROUTES)
      .filter(([, fn]) => actionInfo(fn)?.open)
      .map(([action]) => action);
    expect(open.sort()).toEqual([
      'copies-availability',
      'copies-availabilityMany',
      'me-join',
      'me-joinOptions',
      'me-overview',
      'platform-bootstrapSuperAdmin',
      'signin-sendCode',
      'signin-skip',
      'signin-status',
      'signin-verifyCode',
      'users-ensureProfile',
    ]);
  });

  it('only the second sign-in step’s own actions answer before the step, and each says why (test/emulator/routesClosed.test.ts)', () => {
    // Answering before the step switches a security control off: one more action here is a decision someone reads.
    const before = Object.entries(API_ROUTES).filter(([, fn]) => actionInfo(fn)?.beforeSecondStep);
    expect(before.map(([action]) => action).sort()).toEqual(['signin-sendCode', 'signin-skip', 'signin-status', 'signin-verifyCode']);
    for (const [action, fn] of before) expect(actionInfo(fn)!.beforeSecondStep!.length, action).toBeGreaterThan(20);
  });

  it('every member self-service action, and the second sign-in step’s, has an hourly limit per caller, as docs/API.md lists them', () => {
    const limits = Object.fromEntries(
      Object.entries(API_ROUTES)
        .filter(([, fn]) => actionInfo(fn)?.limit)
        .map(([action, fn]) => [action, actionInfo(fn)!.limit]),
    );
    expect(limits).toEqual({
      'me-overview': { perUser: 240 },
      'me-joinOptions': { perUser: 60 },
      // The library-wide cap counts only callers with a verified email (the only ones sign-up answers about numbers).
      'me-join': { perUser: 10, perOrg: 300, orgCounts: hasVerifiedEmail },
      'me-addChild': { perUser: 10 },
      'me-subscribe': { perUser: 30 },
      'me-upgradeQuote': { perUser: 30 },
      'me-upgrade': { perUser: 30 },
      'me-cancelPending': { perUser: 30 },
      'me-pay': { perUser: 20 },
      'me-checkPayment': { perUser: 60 },
      'me-reserve': { perUser: 30 },
      'me-cancelReservation': { perUser: 30 },
      'me-requestDelivery': { perUser: 20 },
      'me-cancelDelivery': { perUser: 20 },
      'me-feedback': { perUser: 120 },
      'me-feedbackAnswer': { perUser: 20 },
      // 2026-12-18: the member app's refer-a-friend card (enquiries/referrals.ts).
      'me-referral': { perUser: 60 },
      // 2026-12-19: a receipt, tax invoice or credit note as a PDF (members/me.ts).
      'me-receipt': { perUser: 60 },
      'me-invoice': { perUser: 60 },
      // 2026-12-19: Google Maps address search when booking a delivery (delivery/maps.ts), the member's handover code
      // (delivery/handover.ts), and their letters and certificates (memberLetters/letters.ts).
      'me-searchAddress': { perUser: 120 },
      'me-placeAddress': { perUser: 40 },
      'me-handoverCode': { perUser: 60 },
      'me-letters': { perUser: 120 },
      'me-letterPdf': { perUser: 60 },
      // 2026-12-19: the member's event albums and their answer about photos (albums/member.ts), and the members' shop
      // (shop/member.ts): each payment opens a Razorpay link and holds the order's items.
      'me-albums': { perUser: 120 },
      'me-album': { perUser: 120 },
      'me-photoConsent': { perUser: 20 },
      'me-shopItems': { perUser: 120 },
      'me-shopOrders': { perUser: 120 },
      'me-shopOrder': { perUser: 20 },
      'me-shopPay': { perUser: 20 },
      'me-shopCheck': { perUser: 60 },
      'me-shopCancel': { perUser: 20 },
      // The second sign-in step (platform/secondStep.ts): what bounds guessing a code.
      'signin-sendCode': { perUser: 10 },
      'signin-verifyCode': { perUser: 20 },
      'signin-skip': { perUser: 20 },
      // 2026-12-19: a staff member setting their own kiosk PIN (hr/kiosk.ts); the kiosk's own calls have limits of their own (hr/kioskPublic.ts).
      'kiosk-setPin': { perUser: 10 },
      // 2026-12-19: importing from an old system (imports/batches.ts), and invitations by email (organization/invites.ts).
      'imports-create': { perUser: 30 },
      'imports-addRows': { perUser: 1000 },
      'imports-check': { perUser: 60 },
      'imports-run': { perUser: 60 },
      'imports-rollback': { perUser: 30 },
      'imports-cancel': { perUser: 60 },
      // 2026-12-20: a Super Admin stopping an import the job is stuck on.
      'imports-stop': { perUser: 30 },
      'invites-create': { perUser: 60 },
      'invites-createOwner': { perUser: 30 },
      'invites-resend': { perUser: 60 },
      'invites-accept': { perUser: 20 },
      // 2026-12-19: staff address search and the rider's route order reach Google, so each is bounded per caller.
      'deliveries-searchAddress': { perUser: 300 },
      'deliveries-placeAddress': { perUser: 120 },
      'deliveries-planRun': { perUser: 30 },
      // 2026-12-20: showing a password from the vault is bounded per person (docs/VAULT.md, D82). 2026-12-24: opening
      // one takes a code emailed each time, and the codes asked for are bounded too (D161).
      'vault-open': { perUser: 30 },
      'vault-sendCode': { perUser: 20 },
      // 2026-12-22: pairing a scanner phone: far more than a person pairs is someone trying links (docs/DEVICES.md, D141).
      'scanPhones-pair': { perUser: 20 },
    });
    const selfService = Object.keys(API_ROUTES).filter((action) => action.startsWith('me-'));
    expect(Object.keys(limits).sort()).toEqual(
      [
        ...selfService,
        'kiosk-setPin',
        'signin-sendCode',
        'signin-skip',
        'signin-verifyCode',
        ...['create', 'addRows', 'check', 'run', 'rollback', 'cancel', 'stop'].map((a) => `imports-${a}`),
        ...['create', 'createOwner', 'resend', 'accept'].map((a) => `invites-${a}`),
        ...['searchAddress', 'placeAddress', 'planRun'].map((a) => `deliveries-${a}`),
        'vault-open',
        'vault-sendCode',
        'scanPhones-pair',
      ].sort(),
    );
  });

  it("`ping` is the router's own and no action of that name exists", () => {
    for (const routes of [API_ROUTES, ...Object.values(ROUTES)]) expect(Object.hasOwn(routes, 'ping')).toBe(false);
  });

  it('the web app calls the function this backend exports', async () => {
    const src = readFileSync(new URL('../../../apps/web/src/data/api.ts', import.meta.url), 'utf8');
    const name = /const API = '(\w+)';/.exec(src)?.[1];
    expect(name).toBe('api');
    const index = readFileSync(new URL('../../src/index.ts', import.meta.url), 'utf8');
    expect(index).toMatch(new RegExp(`export const ${name} = router\\(lookupAction\\b`));
    for (const legacy of Object.keys(ROUTES)) expect(index).toMatch(new RegExp(`export const ${legacy} = router\\(lookupLegacy\\('${legacy}'\\)\\)`));
  });
});

// `api` loads each domain on its first call, found by the action's prefix (routes.ts), so the deploy's discovery step
// loads none of them (index.ts).
describe('loading each domain on first use', () => {
  it('every action is found through its prefix, as `api` finds it, and is the same callable', async () => {
    for (const [action, fn] of Object.entries(API_ROUTES)) expect(await lookupAction(action), action).toBe(fn);
  });

  it('each older router finds exactly the actions it always served', async () => {
    for (const [router, routes] of Object.entries(ROUTES) as [RouterName, Record<string, unknown>][]) {
      const lookup = lookupLegacy(router);
      for (const [action, fn] of Object.entries(API_ROUTES)) expect(await lookup(action), `${router}: ${action}`).toBe(Object.hasOwn(routes, action) ? fn : undefined);
    }
  });

  it('every prefix leads only to tables that hold actions of it, and every table is reachable', async () => {
    const reached = new Set<string>();
    for (const [prefix, tables] of Object.entries(PREFIXES)) {
      expect(tables.length, prefix).toBeGreaterThan(0);
      for (const t of tables) {
        reached.add(t);
        expect(
          Object.keys(await loadTable(t)).some((a) => a.split('-')[0] === prefix),
          `${prefix} -> ${t}`,
        ).toBe(true);
      }
    }
    expect([...reached].sort()).toEqual([...TABLE_NAMES].sort());
    for (const tables of Object.values(ROUTERS)) for (const t of tables) expect(TABLE_NAMES).toContain(t);
  });

  it('a name that is no action finds nothing, whatever it looks like', async () => {
    for (const name of ['nope', 'toString', '__proto__', 'constructor', 'books-nope', 'books-', '-create', 'hasOwnProperty-x', '']) {
      expect(await lookupAction(name), name).toBeUndefined();
    }
  });
});

// Pins what router() relies on inside firebase-functions: its wrapper must leave the callable deployable and
// callable in-process, and the browser's preflight must come back cacheable.
describe('router()', () => {
  it('stays a deployable callable that tests can run in-process', () => {
    const fn = router(async () => undefined);
    expect(typeof fn).toBe('function');
    expect(fn.__endpoint.callableTrigger).toBeDefined();
    expect(typeof fn.run).toBe('function');
  });

  it('lets the browser cache the CORS preflight for 2 hours', async () => {
    const fn = router(async () => undefined);
    const server = createServer((req, res) => void fn(req as never, res as never));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://app.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' },
      });
      expect(res.status).toBe(204);
      expect(res.headers.get('access-control-max-age')).toBe('7200');
      expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example');
    } finally {
      server.close();
    }
  });

  it('takes extra options such as memory, but cannot be moved to another region, have App Check switched off or lose the sealing key', () => {
    const fn = router(async () => undefined, { region: 'us-central1', enforceAppCheck: !ENFORCE_APP_CHECK, memory: '512MiB', secrets: [] });
    expect(onCallOptions.at(-1)).toEqual({ memory: '512MiB', region: REGION, enforceAppCheck: ENFORCE_APP_CHECK, secrets: [SEALING_KEY] });
    expect(fn.__endpoint.region).toEqual([REGION]);
    expect(fn.__endpoint.availableMemoryMb).toBe(512);
    expect(fn.__endpoint.secretEnvironmentVariables).toEqual([{ key: SEALING_KEY.name }]);
  });
});
