import type { Transaction } from 'firebase-admin/firestore';

import { CORPORATE_ONLY, GRANTABLE, ORG_WIDE, PERMISSIONS, type Permission, ROLES, type Role } from '../generated/rbac.js';
import { db } from './firebase.js';
import { errors } from './errors.js';

export type BranchScope = string[]; // ['*'] = every branch in the org

export interface Membership {
  orgId: string;
  orgName: string;
  orgType: OrgType;
  uid: string;
  email: string | null;
  displayName: string | null;
  /** Ready-made roles (permissions.json). */
  roles: Role[];
  /** Roles of the organization's own (roles/{id}); their permissions are copied into `customPerms` and kept in step. */
  customRoles?: string[];
  customPerms?: Permission[];
  customRoleNames?: string[];
  /** Whether one of its own roles asks for the second sign-in step (a sensitive permission, or marked so; D96). */
  customStep?: boolean;
  branchIds: BranchScope;
  status: 'ACTIVE' | 'REVOKED';
  employeeId?: string | null;
}

export type OrgType = 'CORPORATE' | 'FRANCHISE';

export interface UserProfile {
  uid: string;
  email: string | null;
  displayName: string | null;
  status: 'ACTIVE' | 'DISABLED';
  platformRoles: 'SUPER_ADMIN'[];
  claimsVersion: number;
  /** The second sign-in step (core/secondStep.ts): whether their roles ask for it, and the sign-ins that passed it. */
  secondStep?: SecondStepState;
}

/** What a profile keeps of the second sign-in step (core/secondStep.ts). Written by functions only. */
export interface SecondStepState {
  /** Whether the person's roles ask for the step, worked out for the list of roles in `roles`. */
  needed?: boolean;
  /** The roles that asked for the step when `needed` was worked out (SECOND_STEP_ROLES, joined): another list means work it out again. */
  roles?: string;
  /** The sign-ins (their auth_time, in seconds) that passed the step, oldest first, at most a few. */
  done?: number[];
}

export const ALL_BRANCHES = '*';

export const roleCode = (r: Role) => ROLES[r].code;
export const isOrgWideRole = (r: Role) => ROLES[r]?.scope === 'org';
export const isPlatformRole = (r: Role) => ROLES[r]?.scope === 'platform';

const ORG_WIDE_SET = new Set<string>(ORG_WIDE);

/** Whether the ready-made roles give `perm` (ignoring branch scope; see `permissionsOf`). */
export function rolesGrant(roles: readonly Role[], perm: Permission): boolean {
  const allowed = PERMISSIONS[perm] as readonly string[];
  return roles.some((r) => ROLES[r] && allowed.includes(roleCode(r)));
}

/**
 * Everything a membership allows (docs/RBAC.md §3): its ready-made roles' permissions and its own roles', less the
 * organization-wide ones when the person's access doesn't cover all branches, and head office's (the shared catalogue,
 * the website) outside the corporate organization.
 */
export function permissionsOf(m: Pick<Membership, 'roles' | 'customPerms' | 'branchIds' | 'status'> & { orgType?: OrgType }): Set<Permission> {
  const out = new Set<Permission>();
  if (m.status !== 'ACTIVE') return out;
  const codes = new Set(m.roles.filter((r) => ROLES[r]).map(roleCode) as string[]);
  for (const [perm, list] of Object.entries(PERMISSIONS) as [Permission, readonly string[]][]) {
    if (list.some((c) => codes.has(c))) out.add(perm);
  }
  for (const p of m.customPerms ?? []) if (p in PERMISSIONS) out.add(p);
  if (!m.branchIds.includes(ALL_BRANCHES)) for (const p of ORG_WIDE_SET) out.delete(p as Permission);
  if (m.orgType && m.orgType !== 'CORPORATE') for (const p of CORPORATE_ONLY) out.delete(p);
  return out;
}

/** Whether a membership allows `perm` (anywhere in its branch scope). */
export const holds = (m: Membership, perm: Permission) => permissionsOf(m).has(perm);

export const coversBranch = (scope: BranchScope, branchId: string) => scope.includes(ALL_BRANCHES) || scope.includes(branchId);

/**
 * The calling user, resolved from the *authoritative* Firestore documents
 * (not from token claims, which can lag a revocation by up to an hour).
 */
export class Actor {
  private memberships = new Map<string, Membership | null>();
  /** The membership the command pipeline read through the transaction attempt now running (see `prime`). */
  private primed: { tx: Transaction; orgId: string; membership: Membership | null } | null = null;
  /** Whether this call has decided who may do it (see `decided`). */
  private decision = false;

  constructor(
    readonly uid: string,
    readonly email: string | null,
    readonly emailVerified: boolean,
    readonly profile: UserProfile | null,
    /** When this sign-in happened (the ID token's auth_time, in seconds; unchanged when the token is refreshed). */
    readonly authTime: number | null = null,
  ) {}

  get isSuperAdmin() {
    return this.profile?.status === 'ACTIVE' && (this.profile.platformRoles ?? []).includes('SUPER_ADMIN');
  }

  /**
   * Whether the handler made a permission or ownership decision: a check below that tests a right (`can`, `require`,
   * `canCatalog`, `requireCatalog`, `requireMember`, `requireSuperAdmin`, or `has` on what `permissions` returned),
   * whatever it answered, a yes from `asSuperAdmin`, or `recordDecision`. Loading rights is not deciding: `membership`
   * and `permissions` by themselves record nothing, so a handler that loads them and forgets to test them still fails
   * closed. The pipeline (core/callable.ts) refuses a call whose handler finished without a decision.
   */
  get decided(): boolean {
    return this.decision;
  }

  /**
   * Throws NO_ACCESS_CHECK unless the call has decided who may make it. The pipeline checks only once the handler has
   * returned, which keeps a command's writes from committing but cannot undo what a query already did: a query that
   * writes, or asks another service to change something, calls this before its first such step, so one that lost
   * its check changes nothing.
   */
  assertDecided(): void {
    if (!this.decision) throw errors.noAccessCheck();
  }

  /**
   * Records a decision made without the checks on this class: the caller owns the record (their own membership,
   * their own employee file), or a right worked out from their memberships directly was tested (the website's, in
   * site/admin.ts). Call it where that test is made, not where the record or the rights are loaded.
   */
  recordDecision(): void {
    this.decision = true;
  }

  /** Forgets the decisions made so far: each attempt of a command's transaction must decide afresh (core/callable.ts). */
  resetDecisions(): void {
    this.decision = false;
  }

  /**
   * Whether the caller is a Super Admin, where that is what lets the call through (they may do everything): a yes is
   * recorded as the call's permission decision, a no records nothing and the handler must still check. `isSuperAdmin`
   * only reads, for wording and exceptions after a check.
   */
  asSuperAdmin(): boolean {
    if (this.isSuperAdmin) this.decision = true;
    return this.isSuperAdmin;
  }

  /** Throws unless the caller is a Super Admin (platform-level actions such as creating an organization). */
  requireSuperAdmin(): void {
    this.decision = true;
    if (!this.isSuperAdmin) throw errors.forbidden();
  }

  /**
   * Hands over the membership document the command pipeline (core/callable.ts) has just read through `tx`, in the
   * transaction's first read, so the handler's permission check needs no read of its own. The pipeline calls this on
   * every attempt of the transaction with that attempt's own read (a retry reuses the same `tx` object, so nothing
   * may be remembered from one attempt to the next) and clears it when the transaction ends.
   */
  prime(tx: Transaction, orgId: string, snap: FirebaseFirestore.DocumentSnapshot): void {
    this.primed = { tx, orgId, membership: active(snap) };
  }

  clearPrime(): void {
    this.primed = null;
  }

  /** A membership document read at the start of a query, for permission checks outside a transaction. */
  seed(orgId: string, snap: FirebaseFirestore.DocumentSnapshot): void {
    this.memberships.set(orgId, active(snap));
  }

  /**
   * Reads through `tx` when given, so permission checks and writes see one
   * consistent snapshot. Nothing read through a transaction is kept beyond the
   * attempt: either the pipeline has just read it in this attempt (`prime`), or
   * it is read here, and a retried transaction reads it again. Reading it
   * decides nothing (see `decided`): test it with `can`, `requireMember`, ….
   */
  async membership(orgId: string, tx?: Transaction): Promise<Membership | null> {
    if (tx && this.primed && this.primed.tx === tx && this.primed.orgId === orgId) return this.primed.membership;
    const ref = db.doc(`users/${this.uid}/memberships/${orgId}`);
    if (tx) return active(await tx.get(ref));
    if (!this.memberships.has(orgId)) this.memberships.set(orgId, active(await ref.get()));
    return this.memberships.get(orgId)!;
  }

  async can(perm: Permission, orgId: string, branchId?: string, tx?: Transaction): Promise<boolean> {
    this.decision = true;
    if (this.isSuperAdmin) return true;
    const m = await this.membership(orgId, tx);
    if (!m || !holds(m, perm)) return false;
    return branchId === undefined || coversBranch(m.branchIds, branchId);
  }

  /**
   * The shared catalogue belongs to head office: a permission counts only if
   * held in a CORPORATE organization (franchises can't edit shared titles).
   * A command passes its `tx`; a read that writes nothing may leave it out
   * (a plain query, read afresh on every call: nothing is cached).
   */
  async canCatalog(perm: Permission, tx?: Transaction): Promise<boolean> {
    this.decision = true;
    if (this.isSuperAdmin) return true;
    const held = db.collection(`users/${this.uid}/memberships`).where('status', '==', 'ACTIVE');
    const snaps = await (tx ? tx.get(held) : held.get());
    return snaps.docs.some((d) => {
      const m = d.data() as Membership;
      return m.orgType === 'CORPORATE' && holds(m, perm);
    });
  }

  /**
   * What this person may do in an organization (every permission for a Super Admin). Loading them decides nothing;
   * each `perms.has(…)` is a test, recorded as the call's decision (see `decided`).
   */
  async permissions(orgId: string, tx?: Transaction): Promise<{ perms: ReadonlySet<Permission>; branchIds: BranchScope }> {
    const tested = () => {
      this.decision = true;
    };
    if (this.isSuperAdmin) return { perms: new TestedPermissions(Object.keys(PERMISSIONS) as Permission[], tested), branchIds: [ALL_BRANCHES] };
    const m = await this.membership(orgId, tx);
    return { perms: new TestedPermissions(m ? permissionsOf(m) : [], tested), branchIds: m?.branchIds ?? [] };
  }

  async requireCatalog(perm: Permission, tx?: Transaction): Promise<void> {
    if (!(await this.canCatalog(perm, tx))) throw errors.forbidden();
  }

  async require(perm: Permission, orgId: string, branchId?: string, tx?: Transaction): Promise<void> {
    if (!(await this.can(perm, orgId, branchId, tx))) throw errors.forbidden();
  }

  /** Throws unless the caller belongs to the organization (an active membership, any role) or is a Super Admin. */
  async requireMember(orgId: string, tx?: Transaction): Promise<void> {
    this.decision = true;
    if (!this.isSuperAdmin && !(await this.membership(orgId, tx))) throw errors.forbidden();
  }
}

/** A permission set whose every `has` is a permission test, recorded as such (see `Actor.permissions`). */
class TestedPermissions extends Set<Permission> {
  constructor(
    perms: Iterable<Permission>,
    private readonly tested: () => void,
  ) {
    super(perms);
  }

  override has(perm: Permission): boolean {
    this.tested();
    return super.has(perm);
  }
}

function active(snap: FirebaseFirestore.DocumentSnapshot): Membership | null {
  const m = snap.exists ? (snap.data() as Membership) : null;
  return m?.status === 'ACTIVE' ? m : null;
}

/** Roles a grantor may assign in an org (union over their roles). */
export function grantableBy(grantorRoles: readonly Role[]): Set<Role> {
  const out = new Set<Role>();
  for (const r of grantorRoles) for (const g of GRANTABLE[r] ?? []) out.add(g);
  return out;
}
