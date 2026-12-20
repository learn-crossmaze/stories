import { logger } from 'firebase-functions';
import type { CallableRequest } from 'firebase-functions/v2/https';

import { errors } from './errors.js';
import { db } from './firebase.js';
import { moduleOfRoute, moduleRefusal } from './modules.js';
import { timed } from './perf.js';
import type { ActionLookup } from './router.js';

/**
 * What the router (core/router.ts) does on each call, loaded with its first call:
 * - It finds the action (`lookup`, which loads the action's domain the first time); a name that is no action is
 *   refused (UNKNOWN_ACTION), and a domain that fails to load refuses the call as a failure, never runs anything.
 * - An action of a module that isn't On for the organization or branch the call is about (Master control → Modules,
 *   core/modules.ts) is refused with MODULE_OFF before its handler runs (FORBIDDEN for someone outside the
 *   organization, who is not told its switches). The switches are read at most every 30 seconds per instance, so
 *   this costs no read on most calls.
 * - `{ action: 'ping' }` from a signed-in caller wakes the function up before
 *   the first real call (the console sends it on open). It reads the caller's
 *   own profile, so the database connection is open too, and writes nothing.
 *   Open to anyone signed in, like the actions declared `open` (core/callable.ts):
 *   it answers only `{ ok: true }`.
 * - Each call of an action (and `ping`) is measured: its time and the documents it read, one log line, and the day's
 *   figures for Master control → Speed (core/perf.ts). The first load of a domain is logged on its own, not counted
 *   in the action's time.
 */
export async function dispatch(req: CallableRequest, lookup: ActionLookup): Promise<unknown> {
  const { action, ...data } = (req.data ?? {}) as { action?: unknown };
  if (action === 'ping') {
    return timed('ping', async () => {
      if (!req.auth) throw errors.unauthenticated();
      await db.doc(`users/${req.auth.uid}`).get();
      return { ok: true };
    });
  }
  if (typeof action !== 'string') throw errors.unknownAction();
  const loading = Date.now();
  const route = await lookup(action).catch((e: unknown) => {
    // Fail closed: a domain that can't load runs nothing (the deploy's package check loads every domain first).
    logger.error(`${action}: its module could not be loaded`, { error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    throw errors.internal();
  });
  if (!route) throw errors.unknownAction();
  const loadMs = Date.now() - loading;
  if (loadMs > 250) logger.info(`${action}: its module loaded in ${loadMs} ms`, { perf: true, call: action, loadMs });
  return timed(action, async () => {
    const module = moduleOfRoute(route);
    if (module && module !== 'core') {
      // Signed-in callers only: the action would refuse anyone else anyway, and nobody else makes this read.
      if (!req.auth) throw errors.unauthenticated();
      const refused = await moduleRefusal(module, data, req.auth.uid).catch((e: unknown) => {
        // Fail closed: when the switches can't be read, the call is refused as busy (the web retries it).
        logger.warn(`${action}: could not read the module switches`, { module, error: e instanceof Error ? e.message : String(e) });
        throw errors.busy();
      });
      if (refused) {
        logger.info(`${action}: refused, module ${module} is not on`, { module, reason: refused.reason });
        throw refused;
      }
    }
    return route.run({ ...req, data });
  });
}
