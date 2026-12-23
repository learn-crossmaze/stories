import type { Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { PERMISSION_CODES, ROLES } from '../generated/rbac.js';
import { errors } from './errors.js';
import { auth, db } from './firebase.js';
import { ALL_BRANCHES, type Membership, permissionsOf, type UserProfile } from './rbac.js';
import { KEEP_SIGN_INS, rolesAskForStep, STEP_ROLES_KEY, stepNeeded } from './secondStep.js';
import { sweep } from './sweep.js';

/** Compact token claims (docs/RBAC.md §4). Short codes keep us under the 1000-byte limit. */
export interface StoriesClaims {
  v: number;
  sa: boolean;
  /** Per organization: ready-made role codes (`r`, for display), branch scope (`b`), and every permission held
   * there as 2-character codes run together (`p`, what rules and the app check; docs/RBAC.md §4). */
  o: Record<string, { r: string[]; b: string[]; p: string }>;
  /**
   * Only for someone whose roles ask for the second sign-in step (core/secondStep.ts): `s2` says so, `s2at` lists the
   * sign-ins (auth_time, seconds) that passed it. The rules refuse such a person's reads from a token whose own
   * auth_time is not in `s2at` (docs/RBAC.md §4.2).
   */
  s2?: true;
  s2at?: number[];
}

type ClaimsProfile = Pick<UserProfile, 'platformRoles' | 'status' | 'secondStep'>;

export function buildClaims(version: number, profile: ClaimsProfile | null, memberships: Membership[]): StoriesClaims {
  const active = profile?.status !== 'DISABLED';
  const o: StoriesClaims['o'] = {};
  if (active) {
    for (const m of memberships) {
      if (m.status !== 'ACTIVE' || (m.roles.length === 0 && !m.customRoles?.length)) continue;
      const p = [...permissionsOf(m)]
        .map((x) => PERMISSION_CODES[x])
        .sort()
        .join('');
      o[m.orgId] = { r: m.roles.filter((r) => ROLES[r]).map((r) => ROLES[r].code), b: [...m.branchIds], p };
    }
  }
  const claims: StoriesClaims = { v: version, sa: active && (profile?.platformRoles ?? []).includes('SUPER_ADMIN'), o };
  if (active && stepNeeded(profile, memberships)) {
    claims.s2 = true;
    claims.s2at = (profile?.secondStep?.done ?? []).slice(-KEEP_SIGN_INS);
  }
  return claims;
}

/**
 * Whether `after` takes away anything `before` gave: Super Admin, an organization, a permission, or a branch
 * (a move to all branches takes none away).
 */
export function lostAccess(before: Partial<StoriesClaims> | null | undefined, after: StoriesClaims): boolean {
  if (!before) return false;
  if (before.sa && !after.sa) return true;
  const codes = (p: string | undefined) => (p ?? '').match(/../g) ?? [];
  for (const [orgId, was] of Object.entries(before.o ?? {})) {
    const now = after.o[orgId];
    if (!now) return true;
    const kept = new Set(codes(now.p));
    if (codes(was.p).some((c) => !kept.has(c))) return true;
    if (!now.b.includes(ALL_BRANCHES) && (was.b ?? []).some((b) => !now.b.includes(b))) return true;
  }
  return false;
}

const MAX_CLAIMS_BYTES = 1000;
const fits = (claims: StoriesClaims) => Buffer.byteLength(JSON.stringify(claims)) <= MAX_CLAIMS_BYTES;

/**
 * Call in the same transaction that changes a user's roles. The flag stays set
 * until `syncClaims` has really updated the user's token, so a failed or
 * interrupted sync is finished by `syncStaleClaims` (scheduled) instead of
 * leaving, say, a revoked person with access in their token.
 *
 * `granted`: the ready-made roles the change gives; `customAsks`: whether the roles of the organization's own it gives
 * ask for the step (D96). When either asks for the second sign-in step, the profile says so from this commit on
 * (core/secondStep.ts), so the person's next action asks for it without waiting for the sync.
 */
export function markClaimsStale(tx: Transaction, uid: string, granted: readonly string[] = [], customAsks = false) {
  tx.set(db.doc(`users/${uid}`), { claimsStale: true, ...(rolesAskForStep(granted) || customAsks ? { secondStep: { needed: true, roles: STEP_ROLES_KEY } } : {}) }, { merge: true });
}

/**
 * Refuses a role change whose token would exceed Firebase's 1000-byte claims
 * limit (checked before the commit, so roles never exist that can't reach the
 * token). Reads only: call it before the transaction's writes.
 */
export async function assertClaimsFit(tx: Transaction, uid: string, profile: Pick<UserProfile, 'platformRoles' | 'status'> | null, change: Membership) {
  const memberships = (await tx.get(db.collection(`users/${uid}/memberships`))).docs.map((d) => d.data() as Membership).filter((m) => m.orgId !== change.orgId);
  // As large as the token can get: every sign-in the second step keeps, each a long number.
  const largest = profile && { ...profile, secondStep: { done: Array.from({ length: KEEP_SIGN_INS }, () => Number.MAX_SAFE_INTEGER) } };
  if (!fits(buildClaims(Number.MAX_SAFE_INTEGER, largest, [...memberships, change]))) {
    throw errors.conflict('TOO_MANY_ROLES', 'This person has roles in too many organisations or branches to add more. Use "all branches" or remove an old role first.');
  }
}

/**
 * Recomputes a user's custom claims from the authoritative documents, bumps
 * users/{uid}.claimsVersion (the web app watches it and refreshes its token),
 * and repeats if another sync raced ahead. Clears `claimsStale` only once the
 * token holds the latest version. Safe to call any number of times.
 *
 * When the new claims take access away, the user's refresh tokens are revoked
 * first: a client that ignores claimsVersion can't keep minting tokens, and
 * the ID token it holds lapses within the hour (docs/RBAC.md §4). Revoking
 * before the claims change means a sync cut off in between revokes again on
 * the retry, instead of finding nothing left to take away.
 */
export async function syncClaims(uid: string): Promise<StoriesClaims> {
  const userRef = db.doc(`users/${uid}`);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { claims, version } = await db.runTransaction(async (tx) => {
      const [userSnap, memberships] = await Promise.all([tx.get(userRef), tx.get(db.collection(`users/${uid}/memberships`))]);
      const profile = userSnap.exists ? (userSnap.data() as UserProfile) : null;
      const version = (profile?.claimsVersion ?? 0) + 1;
      const held = memberships.docs.map((d) => d.data() as Membership);
      const claims = buildClaims(version, profile, held);
      if (!fits(claims)) throw new Error(`claims for ${uid} exceed ${MAX_CLAIMS_BYTES} bytes`);
      // The profile's answer to "does the second sign-in step apply?" (core/secondStep.ts), from the same reads as the
      // claims, so the action pipeline and the rules decide alike.
      tx.set(userRef, { claimsVersion: version, secondStep: { needed: stepNeeded(profile, held), roles: STEP_ROLES_KEY } }, { merge: true });
      return { claims, version };
    });
    const current = (await auth.getUser(uid)).customClaims as Partial<StoriesClaims> | undefined;
    if (lostAccess(current, claims)) {
      await auth.revokeRefreshTokens(uid);
      logger.info('claims: access reduced, refresh tokens revoked', { uid });
    }
    await auth.setCustomUserClaims(uid, claims);
    // If a concurrent sync committed a newer version after ours, its claims may
    // have been overwritten by ours; loop to re-apply the latest state.
    const settled = await db.runTransaction(async (tx) => {
      const snap = await tx.get(userRef);
      if (snap.get('claimsVersion') !== version) return false;
      if (snap.get('claimsStale')) tx.update(userRef, { claimsStale: false });
      return true;
    });
    if (settled) return claims;
  }
  throw new Error(`claims sync for ${uid} did not settle`);
}

/** Finishes role changes whose token update failed or was interrupted (run by the maintenance job). */
export function syncStaleClaims() {
  return sweep(
    'syncStaleClaims',
    db.collection('users').where('claimsStale', '==', true),
    async (doc) => {
      await syncClaims(doc.id);
      logger.info(`claims re-synced for ${doc.id}`);
    },
    { concurrency: 4, budgetMs: 120_000 },
  );
}
