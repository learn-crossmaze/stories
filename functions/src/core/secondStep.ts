import { createHash } from 'node:crypto';

import type { Transaction } from 'firebase-admin/firestore';

import { ROLES, SECOND_STEP_ROLES, SENSITIVE } from '../generated/rbac.js';
import { errors } from './errors.js';
import { db } from './firebase.js';
import type { Membership, UserProfile } from './rbac.js';

/**
 * The second sign-in step (docs/RBAC.md §4.2, docs/DECISIONS.md D34). Holders of a role marked `secondStep` in
 * firebase/rules-src/permissions.json (Super Admin and Branch Owner as standard) enter a 6-digit code emailed to them
 * after each sign-in (platform/secondStep.ts). Until this sign-in has passed it, every action refuses them with
 * SECOND_STEP_REQUIRED (core/callable.ts runs `requireSecondStep` for every action but the step's own), and so do the
 * Security Rules (their token's `s2at` doesn't hold this sign-in, core/claims.ts). While email is not set up the step
 * is skipped, and the skip is recorded for the sign-in as a code would be, so the rules let the sign-in in too.
 *
 * A sign-in is named by its ID token's `auth_time`: the moment of signing in, in seconds, the same in every token
 * refreshed from it and new at every sign-in (password, Google or Zoho alike). The sign-ins that passed are kept on
 * the person's profile (`users/{uid}.secondStep.done`, written by functions only), the last few, so a phone and a
 * computer signed in at the same time both stay in.
 */

/**
 * The roles that ask for the step, as one value: a profile's `needed` worked out for another list is worked out again.
 * Its last part names the rule for roles of an organization's own (`custom-1`: one with a sensitive permission, or
 * marked to ask, asks; D96) and the list of sensitive permissions it reads (a short fingerprint), so profiles worked out
 * before that rule, or before a permission was added to the list, are worked out again too (and the maintenance job
 * marks their holders, platform/secondStep.ts `markForSecondStep`).
 */
export const STEP_ROLES_KEY = `${[...SECOND_STEP_ROLES].sort().join(',')};custom-1:${createHash('sha256')
  .update([...SENSITIVE].sort().join(','))
  .digest('hex')
  .slice(0, 8)}`;

/** How many sign-ins (devices) stay passed at once; signing in on one more asks the oldest again. */
export const KEEP_SIGN_INS = 5;

const STEP_ROLES = new Set<string>(SECOND_STEP_ROLES);
const SENSITIVE_SET = new Set<string>(SENSITIVE);

/** Whether these permissions include a sensitive one (permissions.json `sensitive`). */
export const hasSensitive = (perms: readonly string[]) => perms.some((p) => SENSITIVE_SET.has(p));
const STEP_CODES = new Set<string>(SECOND_STEP_ROLES.map((r) => ROLES[r].code));

/** Whether these ready-made roles (and platform roles) ask for the step. */
export const rolesAskForStep = (roles: readonly string[]) => roles.some((r) => STEP_ROLES.has(r));

/**
 * Whether an active membership asks for the step: a ready-made role that does, or a role of the organization's own
 * that gives a sensitive permission or is marked to ask (`customStep`, kept with its permissions by organization/roles.ts;
 * D96). Before D96 roles of an organization's own never asked, which let a role made of sensitive rights skip the step.
 */
export const membershipAsks = (m: Pick<Membership, 'roles' | 'status' | 'customPerms' | 'customStep'>) =>
  m.status === 'ACTIVE' && (rolesAskForStep(m.roles ?? []) || m.customStep === true || hasSensitive(m.customPerms ?? []));

/**
 * Whether a person with this profile and these memberships must pass the step: a Super Admin (when that role asks for
 * it) or anyone whose active membership asks for it (`membershipAsks`).
 */
export function stepNeeded(profile: Pick<UserProfile, 'platformRoles' | 'status'> | null, memberships: readonly Pick<Membership, 'roles' | 'status' | 'customPerms' | 'customStep'>[]): boolean {
  if (profile?.status === 'DISABLED') return false;
  if (rolesAskForStep(profile?.platformRoles ?? [])) return true;
  return memberships.some(membershipAsks);
}

/** A sign-in's auth_time (seconds) from its ID token; null when the token carries none. */
export function authTimeOf(token: { auth_time?: unknown } | undefined): number | null {
  const at = token?.auth_time;
  return typeof at === 'number' && Number.isSafeInteger(at) && at > 0 ? at : null;
}

/** Whether the sign-in made at `authTime` has passed the step, as the profile says. */
export const stepDone = (profile: Pick<UserProfile, 'secondStep'> | null, authTime: number | null) => authTime !== null && (profile?.secondStep?.done ?? []).includes(authTime);

/** The profile's own answer, when it was worked out for today's list of roles. */
const keptAnswer = (profile: Pick<UserProfile, 'secondStep'>) => {
  const kept = profile.secondStep;
  return kept?.roles === STEP_ROLES_KEY && typeof kept.needed === 'boolean' ? kept.needed : null;
};

/**
 * Whether the person must pass the step, from the documents: the profile's own platform roles first (a Super Admin
 * added by hand, whose profile still keeps `needed: false` from their last claims sync, is asked at once), then the
 * profile's `needed` (the claims sync keeps it, and giving a role that asks for the step sets it in the same
 * transaction, see `neededFields`), else worked out from their memberships (an account from before the step, or the
 * list of roles changed since). Reads through `tx` when given.
 */
export async function stepNeededFor(uid: string, profile: UserProfile | null, tx?: Transaction): Promise<boolean> {
  if (!profile) return false;
  if (stepNeeded(profile, [])) return true;
  const kept = keptAnswer(profile);
  if (kept !== null) return kept;
  const q = db.collection(`users/${uid}/memberships`).where('status', '==', 'ACTIVE');
  const memberships = (await (tx ? tx.get(q) : q.get())).docs.map((d) => d.data() as Membership);
  return stepNeeded(profile, memberships);
}

/**
 * What a token's claims say (core/claims.ts): the claims sync marked it (`s2`: worked out from every role, those of an
 * organization's own included), a Super Admin, or a ready-made role that asks for the step in some organization.
 */
function claimsAskForStep(token: Record<string, unknown>): boolean {
  if (token.s2 === true) return true;
  if (STEP_ROLES.has('SUPER_ADMIN') && token.sa === true) return true;
  const orgs = token.o && typeof token.o === 'object' ? Object.values(token.o as Record<string, { r?: unknown }>) : [];
  return orgs.some((o) => Array.isArray(o?.r) && o.r.some((code) => STEP_CODES.has(String(code))));
}

/**
 * Refuses the call (SECOND_STEP_REQUIRED) when the caller's roles ask for the step and this sign-in hasn't passed it.
 * The action pipeline runs it for every action but the step's own (core/callable.ts, `beforeSecondStep`), with the
 * profile it has just read, so it costs no read of its own. The profile's own platform roles always count, as they
 * are what makes the caller a Super Admin to the server (core/rbac.ts), whatever `needed` says. A profile with no
 * answer for today's list of roles is answered from the token's claims, which the claims sync wrote from the same
 * memberships, unless a role change is still waiting for that sync (`claimsStale`), when the memberships are read.
 */
export async function requireSecondStep(uid: string, profile: (UserProfile & { claimsStale?: boolean }) | null, token: Record<string, unknown>): Promise<void> {
  if (!profile || stepDone(profile, authTimeOf(token))) return;
  const needed = stepNeeded(profile, []) || (keptAnswer(profile) ?? (profile.claimsStale ? await stepNeededFor(uid, profile) : claimsAskForStep(token)));
  if (needed) throw errors.secondStepRequired();
}

/**
 * The profile fields (dotted, for `update`) that say the person now needs the step, for the transaction that gives
 * them a role asking for it: from that commit on, every action asks for the step, without waiting for the claims
 * sync. Nothing when the roles don't ask for it (taking a role away waits for the sync, which only asks for less).
 */
export function neededFields(roles: readonly string[], customAsks = false): Record<string, unknown> {
  return rolesAskForStep(roles) || customAsks ? { 'secondStep.needed': true, 'secondStep.roles': STEP_ROLES_KEY } : {};
}

/** The sign-ins a profile keeps as passed once `authTime` has passed too: the newest few, oldest first. */
export function passedSignIns(profile: Pick<UserProfile, 'secondStep'> | null, authTime: number): number[] {
  return [...(profile?.secondStep?.done ?? []).filter((at) => at !== authTime), authTime].slice(-KEEP_SIGN_INS);
}
