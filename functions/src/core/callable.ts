import { createHash } from 'node:crypto';

import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { type CallableRequest, HttpsError, onCall } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { type AfterContext, pendingStep, registerAfterStep, stepDone } from './afterSteps.js';
import { AppError, errors } from './errors.js';
import { db, ENFORCE_APP_CHECK, REGION } from './firebase.js';
import { fieldIssues, plainErrors } from './issues.js';
import { primeNotifySettings } from './notifySettings.js';
import { type Limit, type RouteLimit, routeLimits, take } from './limits.js';
import { Actor, type UserProfile } from './rbac.js';
import { forgetReads } from './readCache.js';
import { RetryLater } from './retry.js';
import { id } from './schemas.js';
import { authTimeOf, requireSecondStep } from './secondStep.js';
import { keyedDigest } from './secrets.js';

const IDEMPOTENCY_TTL_DAYS = 30;

/**
 * A failed step started before a command's transaction and awaited inside it (reading the caller's profile, counting
 * the try against the action's limit), kept apart from the transaction's own errors (see command()).
 */
class EarlyStepFailure extends Error {
  constructor(readonly cause: unknown) {
    super('A step before the transaction failed.');
  }
}
/** gRPC codes Firestore uses for contention and overload: DEADLINE_EXCEEDED, ABORTED, UNAVAILABLE. */
const TRANSIENT = new Set([4, 10, 14]);

export const requestIdSchema = z.uuid();

export interface CallContext<I, P = unknown> {
  actor: Actor;
  input: I;
  requestId?: string;
  /** What the command's `prepare` step returned (network checks done before the transaction). */
  prepared?: P;
  /** Where the call came from, for the few actions that keep it as evidence (an offer accepted online). */
  client?: ClientInfo;
}

/** The caller's address and browser as the request carried them (null when it carried none, as in tests). */
export interface ClientInfo {
  /** The left-most X-Forwarded-For entry: the caller as their side of the request says (it can be made up). */
  ip: string | null;
  /**
   * The X-Forwarded-For chain as it arrived, its last entries kept. Google's front end (and Hosting) add the address
   * they saw on the right of whatever the caller sent, so a record kept as evidence keeps the whole chain: the entries
   * on the right can't be set by the caller, whichever hop turns out to be the trustworthy one.
   */
  forwardedFor: string | null;
  userAgent: string | null;
}

/** How many X-Forwarded-For entries are kept: the right-most ones, which the platform added. */
const FORWARDED_KEPT = 6;

/** The caller's address, the chain of addresses the request came through, and the browser; trimmed to what is worth keeping. */
export function clientOf(raw: { headers?: Record<string, string | string[] | undefined>; ip?: string } | undefined): ClientInfo {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const chain = (first(raw?.headers?.['x-forwarded-for']) ?? '')
    .split(',')
    .map((s) => s.trim().slice(0, 64))
    .filter(Boolean);
  const ip = chain[0] ?? raw?.ip?.trim() ?? '';
  const userAgent = (first(raw?.headers?.['user-agent']) ?? '').trim();
  return {
    ip: ip ? ip.slice(0, 64) : null,
    forwardedFor: chain.length ? chain.slice(-FORWARDED_KEPT).join(', ') : null,
    userAgent: userAgent ? userAgent.slice(0, 300) : null,
  };
}
const clientOfCall = (req: CallableRequest) => clientOf(req.rawRequest as Parameters<typeof clientOf>[0]);

/** What a command's handler gets: a command always has its requestId. */
export type CommandContext<I, P = unknown> = CallContext<I, P> & { requestId: string };

export type { AfterContext } from './afterSteps.js';

export interface Access {
  /**
   * Why this action answers any signed-in caller without a permission or ownership check: what makes that safe (it is
   * scoped to the caller, or shows only what everyone may see). Every other action must decide who may call it, or the
   * pipeline refuses it (`requireDecision`). Leave unset unless the action is meant to be open.
   */
  open?: string;
  /**
   * How often a caller may make this call per clock hour, and optionally everyone together within the input's
   * organization (core/limits.ts; the organization-wide one counts only some callers, see `RouteLimit.perOrg`).
   * Every try counts, refused ones too, before the handler runs; once a limit is used up the call is refused
   * (`resource-exhausted`/`RATE_LIMITED`) and nothing is written, but a retry of a command that already went through
   * still gets its answer.
   */
  limit?: RouteLimit;
  /**
   * Why this action answers someone whose roles ask for the second sign-in step before this sign-in has passed it
   * (core/secondStep.ts). Every other action refuses them (SECOND_STEP_REQUIRED). Only the step's own actions
   * (platform/secondStep.ts) set it: asking for the code, entering it, and where they stand.
   */
  beforeSecondStep?: string;
}

/** What the pipeline knows of an action, for the checks that walk every route (test/emulator/routesClosed.test.ts). */
export interface ActionInfo {
  name: string;
  kind: 'query' | 'command';
  /** The input it validates (a command's `requestId` is added on top). */
  input: z.ZodType;
  /** Set for an action declared open (see `Access.open`). */
  open?: string;
  /** Set for an action with hourly limits (see `Access.limit`). */
  limit?: RouteLimit;
  /** Set for an action that answers before the second sign-in step (see `Access.beforeSecondStep`). */
  beforeSecondStep?: string;
}

const ACTIONS = new WeakMap<object, ActionInfo>();

/** How a routed callable was defined (undefined: not made by `query` or `command`). */
export const actionInfo = (fn: object): ActionInfo | undefined => ACTIONS.get(fn);

function describeAction<F extends object>(fn: F, info: ActionInfo, access: Access): F {
  // An empty reason would read as "not open" and fail every call: refuse it when the module loads instead.
  if (access.open !== undefined && !access.open.trim()) throw new Error(`${info.name}: an open action must say why it is open.`);
  if (access.beforeSecondStep !== undefined && !access.beforeSecondStep.trim()) throw new Error(`${info.name}: an action before the second sign-in step must say why.`);
  // Likewise a limit that could never be counted: a broken one would refuse every call, or none.
  const { limit } = access;
  if (limit) {
    const counts = (n: number | undefined) => n === undefined || (Number.isInteger(n) && n > 0);
    if (!counts(limit.perUser) || !counts(limit.perOrg)) throw new Error(`${info.name}: a limit must be a whole number of tries above 0.`);
    if (limit.perOrg !== undefined && !(info.input instanceof z.ZodObject && 'orgId' in info.input.shape)) {
      throw new Error(`${info.name}: an organization-wide limit needs an orgId in the input.`);
    }
    if (limit.orgCounts && limit.perOrg === undefined) throw new Error(`${info.name}: orgCounts says who counts toward perOrg, which is not set.`);
  }
  ACTIONS.set(fn, {
    ...info,
    ...(access.open !== undefined ? { open: access.open } : {}),
    ...(limit ? { limit } : {}),
    ...(access.beforeSecondStep !== undefined ? { beforeSecondStep: access.beforeSecondStep } : {}),
  });
  return fn;
}

/**
 * Counts this try against the action's hourly limits (none: nothing to do). Resolves to the limit that was already
 * used up, in which case nothing was counted and the call must be refused, or null.
 *
 * A limit per caller is counted at once, while the caller loads. An organization-wide one waits for the caller
 * (`admitted`, their profile load): it is counted only for an active account that `RouteLimit.orgCounts` counts, as
 * anyone else could use up a cap the whole organization shares at no cost. That wait costs such an action one round
 * trip; a caller it refuses (a disabled account) is counted nowhere.
 */
async function takeTry(name: string, limit: RouteLimit | undefined, uid: string, orgId: string | undefined, admitted: Promise<Actor>): Promise<Limit | null> {
  if (!limit) return null;
  let counted = limit;
  if (limit.perOrg !== undefined) {
    const actor = await admitted;
    if (limit.orgCounts && !limit.orgCounts(actor)) counted = { perUser: limit.perUser };
  }
  return take(routeLimits(name, counted, uid, orgId));
}

/**
 * Fail closed: a handler that finished without deciding who may call it (no permission or ownership check, see
 * `Actor.decided`) is refused. For a command this runs inside the transaction, before anything is written, so nothing
 * it did commits. For a query it can only withhold the answer: what the handler already wrote or asked another
 * service to do stays done, which is why such a query calls `actor.assertDecided()` itself before that step. Either
 * way it is a bug in the action, never the caller's doing: `fail` logs it as an error with the action's name, and the
 * caller sees only "something went wrong".
 */
function requireDecision(actor: Actor, open: string | undefined) {
  if (!open) actor.assertDecided();
}

export interface CommandOptions<I, P> extends Access {
  /**
   * Work that must not run inside the transaction, which re-runs on contention
   * and stays open while it waits: calls to other services, slow lookups. Runs
   * once before the transaction (skipped when the request is a replay) and
   * must do its own permission check before touching anything private (the
   * pipeline refuses a prepare step that decided nothing, and undoes what it
   * made); the handler receives the result as `ctx.prepared` and re-checks in
   * the transaction.
   */
  prepare?: (ctx: CallContext<I>) => Promise<P>;
  /**
   * Undoes what `prepare` created (e.g. deletes a staged file) when this call's
   * transaction does not commit: the handler refused, the transaction failed,
   * or a concurrent call with the same requestId committed first. Never runs
   * once the change committed, even if `after` then fails.
   */
  discard?: (prepared: P) => Promise<void>;
  /**
   * The part of the input that makes a request the same request (default: all of it). A replay whose key differs
   * from the stored one is refused (`REQUEST_ID_REUSED`). Narrow it only where a dialog keeps one requestId on
   * purpose while some details may still be corrected (see subscriptions-create).
   */
  replayKey?: (input: I) => unknown;
}

/**
 * The caller, from their profile. With `orgId` (a validated id, see `orgIdOf`) their membership of that
 * organization is read in the same round trip, for permission checks made outside a transaction.
 *
 * Someone whose roles ask for the second sign-in step is refused (SECOND_STEP_REQUIRED) until this sign-in has passed
 * it, by every action but the step's own (`Access.beforeSecondStep`; core/secondStep.ts). Decided from the profile
 * just read, so it costs nothing more.
 */
async function loadActor(req: CallableRequest, orgId?: string, access: Access = {}): Promise<Actor> {
  if (!req.auth) throw errors.unauthenticated();
  const userRef = db.doc(`users/${req.auth.uid}`);
  const [snap, membership] = orgId ? await db.getAll(userRef, membershipRef(req.auth.uid, orgId)) : [await userRef.get()];
  const profile = snap.exists ? (snap.data() as UserProfile & { claimsStale?: boolean }) : null;
  if (profile && profile.status !== 'ACTIVE') throw errors.inactiveUser();
  if (!access.beforeSecondStep) await requireSecondStep(req.auth.uid, profile, req.auth.token);
  const actor = new Actor(
    req.auth.uid,
    (req.auth.token.email as string | undefined) ?? null,
    req.auth.token.email_verified === true,
    profile,
    authTimeOf(req.auth.token),
  );
  if (orgId && membership) actor.seed(orgId, membership);
  return actor;
}

const membershipRef = (uid: string, orgId: string) => db.doc(`users/${uid}/memberships/${orgId}`);

/**
 * The organization a call is about, when its (already validated) input names one. Checked against the id
 * pattern as well, so a document path is never built from anything else (an action may type `orgId` more loosely).
 */
function orgIdOf(input: unknown): string | undefined {
  const parsed = id.safeParse(orgOf(input));
  return parsed.success ? parsed.data : undefined;
}

/**
 * The validated input, or INVALID_INPUT naming every field that is wrong and what is wrong with it, in plain words
 * (core/issues.ts), so a form can show each problem at its field.
 */
function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data, { error: plainErrors });
  if (!result.success) throw errors.invalidFields(fieldIssues(result.error.issues));
  return result.data;
}

/** What every log line about a call carries, so one failure can be traced end to end. */
interface LogContext {
  fn: string;
  uid?: string;
  orgId?: unknown;
  requestId?: string;
  phase?: 'prepare' | 'handler' | 'after';
}

/** The `after` step of a command, run after its commit (see `command`). */
type After<S extends z.ZodObject, R> = (result: R, ctx: AfterContext<z.infer<S>>) => Promise<void>;

/** JSON with object keys sorted, so the same input always gives the same text. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/**
 * What a command's idempotency record keeps of its (validated) input: enough to tell a replay from a reused requestId.
 * A keyed digest (core/secrets.ts): inputs carry Aadhaar and bank account numbers and pasted API keys, and a plain
 * hash of them, kept 30 days, could be tested against guesses by anyone who reads the record.
 */
export const inputHash = (input: unknown) => keyedDigest(stableJson(input), 'idempotency');

/**
 * The plain SHA-256 records kept before the digest was keyed. A replay matching it is still accepted, so requests in
 * flight across that deploy don't fail; remove this once those records have expired (IDEMPOTENCY_TTL_DAYS after it).
 */
export const legacyInputHash = (input: unknown) => createHash('sha256').update(stableJson(input)).digest('hex');

const orgOf = (data: unknown) => (data && typeof data === 'object' ? (data as { orgId?: unknown }).orgId : undefined);
const describe = (e: unknown) => (e instanceof Error ? { message: e.message, stack: e.stack } : { message: String(e) });

/**
 * Turns any failure into what the caller may see, always with a reason from the closed list (core/errors.ts).
 * Refusals (`AppError`) pass through (logged at info level with their reason, for "who hits which rule");
 * Firestore contention/overload becomes a retryable `aborted`/`BUSY` (the web retries it with the same requestId);
 * anything else is logged with full context and hidden behind `INTERNAL`'s generic message.
 */
function fail(e: unknown, log: LogContext): never {
  if (e instanceof AppError) {
    const { reason } = e;
    if (reason === 'NO_ACCESS_CHECK') {
      // A handler that decided nothing (requireDecision, Actor.assertDecided): a bug in this action, not a refusal.
      logger.error(`${log.fn}: refused, the handler made no permission or ownership check (fail closed)`, { ...log, security: true });
    } else {
      logger.info(`${log.fn}: ${e.code}`, { ...log, code: e.code, reason });
    }
    throw e;
  }
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'number' && TRANSIENT.has(code)) {
    logger.warn(`${log.fn}: transient Firestore error`, { ...log, grpcCode: code, ...describe(e) });
    throw errors.busy();
  }
  // An HttpsError made without a reason (by a library, say) is no answer the web can rely on: it is hidden like any other.
  logger.error(`${log.fn} failed`, { ...log, ...describe(e), ...(e instanceof HttpsError && { code: e.code }) });
  throw errors.internal();
}

/**
 * Read-only or naturally idempotent callable: signed in → validate → load the
 * caller (and, when the input names an organization, their membership of it in
 * the same round trip; with a `limit`, the try is counted meanwhile, or once
 * the caller loaded for an organization-wide one, and the call is refused if
 * the limit was used up) → handler → the handler must have
 * decided who may call it (`requireDecision`), or its answer is withheld. That
 * comes after the handler, so it undoes nothing: a query that writes or changes
 * something elsewhere calls `actor.assertDecided()` before the first such step.
 */
export function query<S extends z.ZodType, R>(
  name: string,
  schema: S,
  handler: (ctx: CallContext<z.infer<S>>) => Promise<R>,
  access: Access = {},
) {
  const fn = onCall({ region: REGION, enforceAppCheck: ENFORCE_APP_CHECK }, async (req) => {
    const log: LogContext = { fn: name, uid: req.auth?.uid, orgId: orgOf(req.data) };
    try {
      if (!req.auth) throw errors.unauthenticated();
      const input = parse(schema, req.data);
      const orgId = orgIdOf(input);
      // The try is counted while the caller loads (an organization-wide limit: once they have), before the handler runs.
      const loading = loadActor(req, orgId, access);
      const [actor, full] = await Promise.all([loading, takeTry(name, access.limit, req.auth.uid, orgId, loading)]);
      if (full) throw errors.rateLimited();
      const result = await handler({ actor, input, client: clientOfCall(req) });
      requireDecision(actor, access.open);
      return result;
    } catch (e) {
      fail(e, log);
    }
  });
  return describeAction(fn, { name, kind: 'query', input: schema }, access);
}

/**
 * Mutating callable. Pipeline (docs/ARCHITECTURE.md §5):
 * signed in → validate (incl. client requestId) → one Firestore transaction
 * running the handler (permission checks, business rules, writes, audit) → the
 * handler must have decided who may call it (`requireDecision`; checked in the
 * transaction, so a handler that checked nothing writes nothing) → the
 * result is stored under the requestId so a retried call returns it without
 * redoing the work.
 *
 * The start costs one round trip, not three: the caller's profile loads while
 * the transaction's first read fetches the idempotency record together with the
 * caller's membership of `input.orgId` (reads inside a transaction queue behind
 * its first one, so they only save time in the same read). That membership is
 * handed to the actor for this attempt (`Actor.prime`), which is what the
 * handler's `actor.require(perm, input.orgId, branchId, tx)` then uses. An
 * action with a `limit` counts the try in a transaction of its own, alongside
 * that read (an organization-wide limit waits for the profile, see `takeTry`);
 * a new request (not a replay) is refused before the handler when the limit
 * was already used up.
 *
 * `after` runs post-commit side effects (claims sync, notifications, calls to
 * other services). It gets the result and an `AfterContext` (caller,
 * requestId, organization): all it may rely on, since it can run again later
 * from the stored record alone. It must be idempotent: until it succeeds, the
 * stored record stays `afterPending`, a retry with the same requestId runs it
 * again (the web retries automatically on the `AFTER_PENDING` reason), and
 * the maintenance job's after-step sweep finishes what callers gave up on
 * (core/afterSteps.ts). A step that fails in a way the caller need not wait
 * for (another service didn't answer) throws `RetryLater`: the call succeeds
 * and the sweep tries the step again.
 */
export function command<S extends z.ZodObject, R, P = unknown>(
  name: string,
  schema: S,
  handler: (ctx: CommandContext<z.infer<S>, P>, tx: Transaction) => Promise<R>,
  after?: After<S, R> | null,
  options: CommandOptions<z.infer<S>, P> = {},
) {
  const withRequestId = schema.extend({ requestId: requestIdSchema });
  if (after) registerAfterStep(name, after, 'orgId' in schema.shape);
  const fn = onCall({ region: REGION, enforceAppCheck: ENFORCE_APP_CHECK }, async (req) => {
    const started = Date.now();
    const log: LogContext = { fn: name, uid: req.auth?.uid, orgId: orgOf(req.data), phase: 'handler' };
    let actor: Actor | undefined;
    try {
      if (!req.auth) throw errors.unauthenticated();
      const uid = req.auth.uid;
      const { requestId, ...rest } = parse(withRequestId, req.data) as z.infer<S> & { requestId: string };
      const input = rest as z.infer<S>;
      log.requestId = requestId;
      // Not awaited yet: it loads alongside the read below. A refusal (a disabled account) can land before anyone
      // awaits it, so it gets a no-op catch here; everyone who needs the actor still awaits `loading` and is refused.
      // A profile read that fails is wrapped (so is a failed count of the try, below): left as it is, a "try again"
      // database error would make the transaction below retry, each attempt awaiting this same failed step. It is
      // unwrapped again where the error is reported, so it is wrapped once even when the count failed on the profile.
      const early = (e: unknown) => {
        throw e instanceof AppError || e instanceof EarlyStepFailure ? e : new EarlyStepFailure(e);
      };
      const loading = loadActor(req, undefined, options).catch(early);
      loading.catch(() => {});
      const idemRef = db.doc(`idempotency/${name}:${uid}:${requestId}`);
      const replayKey = options.replayKey ? options.replayKey(input) : input;
      const hash = inputHash(replayKey);
      const orgId = orgIdOf(input);
      const memRef = orgId ? membershipRef(uid, orgId) : null;
      // The try is counted (in a transaction of its own, so a refusal by the handler can't undo it) alongside the
      // reads below; what it found is looked at only once this is known not to be a replay.
      const taking = takeTry(name, options.limit, uid, orgId, loading).catch(early);
      taking.catch(() => {});
      // The organization's notification settings, for notices and messages the handler queues in the transaction
      // (core/notifySettings.ts): read alongside, at most once a minute per instance. Never fails.
      const priming = primeNotifySettings(orgId);

      let ctx: CommandContext<z.infer<S>, P> | undefined;
      const discardPrepared = async () => {
        if (!options.discard || ctx?.prepared === undefined) return;
        await options.discard(ctx.prepared).catch((e: unknown) => logger.error(`${name}: could not undo the prepare step`, { ...log, ...describe(e) }));
      };
      if (options.prepare) {
        const [loaded, prior, full] = await Promise.all([loading, idemRef.get(), taking]);
        actor = loaded;
        ctx = { actor, input, requestId, client: clientOfCall(req) };
        if (!prior.exists) {
          if (full) throw errors.rateLimited();
          log.phase = 'prepare';
          ctx.prepared = await options.prepare(ctx);
          // The prepare step reaches other services before the transaction: it too must have checked who is asking.
          // If it did not, what it made is undone and the transaction never starts.
          try {
            requireDecision(actor, options.open);
          } catch (e) {
            await discardPrepared();
            throw e;
          }
          log.phase = 'handler';
        }
      }

      let outcome;
      try {
        outcome = await db
          .runTransaction(async (tx) => {
            // Runs again on every attempt of the transaction, so a retry re-reads the membership like any other read.
            const [[prior, membership], loaded, full] = await Promise.all([tx.getAll(idemRef, ...(memRef ? [memRef] : [])), loading, taking, priming]);
            actor = loaded;
            ctx ??= { actor, input, requestId, client: clientOfCall(req) };
            if (prior.exists) {
              // A replay is the same request again. Records from before inputHash existed have none, and replay as before;
              // records from before it was keyed carry the plain hash (legacyInputHash).
              const stored = prior.get('inputHash') as string | undefined;
              if (stored && stored !== hash && stored !== legacyInputHash(replayKey)) {
                throw errors.requestIdReused();
              }
              // Answered even when the limit is used up: the change was made when it still had room.
              return { result: prior.get('result') as R, replayed: true, afterPending: prior.get('afterPending') === true };
            }
            if (full) throw errors.rateLimited();
            if (orgId && membership) actor.prime(tx, orgId, membership);
            // Every attempt decides afresh: a decision from the prepare step or an earlier attempt does not count.
            actor.resetDecisions();
            const result = await handler(ctx, tx);
            requireDecision(actor, options.open);
            tx.create(idemRef, {
              fn: name,
              uid,
              inputHash: hash,
              result: result ?? null,
              ...(after ? pendingStep(requestId, orgId ?? null) : {}),
              createdAt: FieldValue.serverTimestamp(),
              expireAt: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_DAYS * 86_400_000),
            });
            return { result, replayed: false, afterPending: !!after };
          })
          // That membership belongs to the transaction: nothing after it (`discard`, `after`) may be served from it.
          .finally(() => actor?.clearPrime());
      } catch (e) {
        await discardPrepared();
        throw e;
      }
      const { result, replayed, afterPending } = outcome;
      if (replayed) await discardPrepared();
      // Whoever changed their organization's or a branch's settings sees the change at once on this instance
      // (core/readCache.ts); other instances within a few seconds.
      else if (orgId) forgetReads(`orgs/${orgId}`);

      if (after && afterPending) {
        log.phase = 'after';
        let done = true;
        try {
          await after(result, { uid, requestId, orgId: orgId ?? null } as AfterContext<z.infer<S>>);
        } catch (e) {
          if (!(e instanceof RetryLater)) {
            logger.error(`${name}: step after the commit failed; a retry with the same requestId runs it again`, { ...log, ...describe(e) });
            throw errors.afterPending();
          }
          // Nothing the caller must wait for: the call succeeds, and the record stays pending for the sweep.
          done = false;
          logger.warn(`${name}: step after the commit left for the sweep`, { ...log, ...describe(e) });
          await idemRef.update({ afterError: e.message.slice(0, 500) }).catch(() => undefined);
        }
        if (done) await idemRef.update(stepDone()).catch((e: unknown) => logger.warn(`${name}: could not clear afterPending`, { ...log, ...describe(e) }));
      }
      logger.info(`${name} ok`, { ...log, replayed, ms: Date.now() - started });
      return result;
    } catch (e) {
      fail(e instanceof EarlyStepFailure ? e.cause : e, log);
    }
  });
  return describeAction(fn, { name, kind: 'command', input: schema }, options);
}
