import { type CallableFunction, type CallableOptions, type CallableRequest, onCall } from 'firebase-functions/v2/https';

import { ENFORCE_APP_CHECK, REGION, SEALING_KEY } from './options.js';

/** How long a browser may reuse the answer to the CORS preflight (seconds). 2 hours is Chrome's cap; without the header it is 5 seconds. */
const PREFLIGHT_MAX_AGE_S = '7200';

/**
 * Finds an action's callable by its name, loading its domain on first use (undefined: no such action here). The
 * composition root makes these (functions/src/routes.ts): the core never imports a domain.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ActionLookup = (action: string) => Promise<CallableFunction<any, any> | undefined>;

/** The router's work on each call (core/dispatch.ts), loaded on the first call, never when the deploy reads index.ts. */
let dispatching: Promise<typeof import('./dispatch.js')> | undefined;
const dispatcher = () => (dispatching ??= import('./dispatch.js'));

/**
 * Groups many callables behind one deployed function. Each Cloud Function is
 * its own Cloud Run service that reserves CPU and goes cold on its own, so
 * every action is served by one function, `api` (functions/src/index.ts).
 *
 * The client sends `{ action: '<name>', ...data }` (e.g. `books-create`); the
 * router finds the action through `lookup` (which loads its domain the first
 * time) and hands the request to its own handler unchanged, so auth,
 * validation, permission checks, the transaction, audit and idempotency all
 * behave exactly as if the action were deployed on its own. What it does
 * itself on each call (the module switches, `ping`, the speed figures) is in
 * core/dispatch.ts.
 *
 * The answer to the browser's CORS preflight may be cached for 2 hours, so a
 * call is one HTTP round trip instead of two.
 *
 * `opts` adds deploy options (e.g. memory); it cannot change the region or
 * switch App Check off. Every router is bound to the sealing key
 * (core/secrets.ts): every command keys its idempotency record with it, and
 * actions open the branch's stored secrets.
 *
 * This file is read when the deploy discovers the functions: it loads nothing but firebase-functions.
 */
export function router(lookup: ActionLookup, opts: Partial<CallableOptions> = {}) {
  const fn = onCall({ ...opts, region: REGION, enforceAppCheck: ENFORCE_APP_CHECK, secrets: [...(opts.secrets ?? []), SEALING_KEY] }, async (req: CallableRequest) =>
    (await dispatcher()).dispatch(req, lookup),
  );
  // onCall has no setting for the preflight's max age, and its CORS step answers OPTIONS itself, so the header
  // is set before handing over. A Proxy keeps everything else of the callable (`run`, `__endpoint`, …) as it is.
  return new Proxy(fn, {
    apply(target, thisArg, args: Parameters<typeof fn>) {
      const [req, res] = args;
      if (req.method === 'OPTIONS') res.setHeader('Access-Control-Max-Age', PREFLIGHT_MAX_AGE_S);
      return Reflect.apply(target, thisArg, args);
    },
  });
}
