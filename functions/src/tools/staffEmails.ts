// The work behind `npm --prefix functions run migrate:staff-emails` (moveStaffEmails.ts, which says how to run it):
// staff who sign in with name@<from> move to name@<to> (D92, storiesforall.in to storymaze.in) and keep their
// account: the same uid, roles and employee record. Access goes by uid, never by email, but a few places keep a copy
// of the address, and those are what this changes, for each Firebase Auth account on the old domain:
//   A. users/{uid}.email: where every staff email and the second-step code go;
//   B. users/{uid}/memberships/{orgId}.email;
//   C. the employee record linked to the account (orgs/{o}/employees, uid): email and emailLower;
//   E. siteContent/connections alerts: the website inbox's alert addresses, by uid;
// and last the Auth account itself: its email (marked verified), with the old Zoho Mail sign-in unlinked so the new
// mailbox can link at the next sign-in, then a claims sync so an open console stops using the old address at once
// (it takes a token with the new one or, as Firebase counts an email change as a major account change that can end
// sessions, signs the person out). The copies go first: a run cut off in between finds the account still on the old
// domain and finishes it. The claims are marked stale before the sign-in moves, so a sync cut off after it is finished
// by the maintenance job (core/claims.ts syncStaleClaims), as no later run finds that account on the old domain.
// An account whose sign-in was already given its new address by hand, but whose copies were not, is found by those
// copies (memberships, linked employee records, alerts) and has them moved; one given any other address is listed.
//   D. Invitations still waiting for an @<from> address move too, with their index entry (and, for one made with a
//      joining, the employee record it links to), whether or not an account exists, but not when the account on that
//      address is left as it is or failed, or the new address is another account's: accepting must reach the account
//      that moves. The owner presses Resend after.
// Library members' addresses are theirs: listed, never changed. History keeps the old address (audit lines,
// *ByEmail fields, employee history). Kept apart from the command line so the emulator tests can run it.

import { FieldPath, FieldValue, type DocumentReference, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

import { recordAudit, recordAuditNow, type AuditContext } from '../core/audit.js';
import { markClaimsStale, syncClaims } from '../core/claims.js';
import { auth, db } from '../core/firebase.js';
import { employeeRef, employeesCol } from '../hr/model.js';
import { OWNERS, pendingRef } from '../organization/invites.js';
import { domainOf, isEmail, localOf, parseDomain } from './staffEmailArgs.js';

/** The Zoho Mail sign-in (Firebase OpenID Connect provider; apps/web/src/auth/repository.ts ZOHO_PROVIDER_ID). */
export const ZOHO_PROVIDER = 'oidc.zoho';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const notFound = (e: unknown) => (e as { code?: unknown } | null)?.code === 'auth/user-not-found';

/** The account that signs in with this address; null only when Auth says there is none (any other error is thrown). */
async function holderOf(email: string) {
  try {
    return await auth.getUserByEmail(email);
  } catch (e) {
    if (notFound(e)) return null;
    throw e;
  }
}

export interface StaffEmailOptions {
  from: string;
  to: string;
  /** Old address → new address, for those whose new mailbox has another name (parseMap). */
  map?: Map<string, string>;
  /** Write the changes; without it nothing is written, and the report says what would be. */
  apply: boolean;
  /** Who runs it, for the audit entries (their Google account, or as they gave it). */
  operator?: string | null;
  /** Groups this run's audit entries (their requestId). */
  runId?: string;
  /** Accounts and records read at a time. */
  pageSize?: number;
  log?: (line: string) => void;
}

/** What one account's move changes (in a dry run, would change). */
export interface AccountMove {
  uid: string;
  from: string;
  to: string;
  /** The sign-in already had the new address (given by hand): only the copies move. */
  signInDone: boolean;
  /** users/{uid}.email (A). */
  profile: boolean;
  /** Memberships whose email (B). */
  memberships: number;
  /** Linked employee records (C), as orgs/{o}/employees/{id}. */
  employees: string[];
  /** Website inbox alert entries (E). */
  alerts: number;
  /** The old Zoho Mail sign-in is unlinked. */
  unlinkZoho: boolean;
  /** Zoho Mail was the account's only way in: until the new mailbox links, they sign in with an email link or set a password. */
  onlyZoho: boolean;
}

export interface InviteMove {
  inviteId: string;
  orgId: string | null;
  orgName: string;
  from: string;
  to: string;
  /** The joining's employee record (not yet linked to an account) moved with it. */
  employee: string | null;
}

export interface StaffEmailReport {
  /** Auth accounts on the old domain. */
  accounts: number;
  moved: AccountMove[];
  /** Accounts left as they are, and why (the new address is someone else's, or two would get the same one). */
  skipped: { email: string; to: string; why: string }[];
  /** Accounts a step failed for before their sign-in moved (the copies may be done: run again). */
  failed: { email: string; why: string }[];
  /** Accounts whose sign-in moved but a step after it failed: nothing to run again (the why says what follows). */
  afterSteps: { email: string; why: string }[];
  /** Accounts whose sign-in is on neither domain's planned address while copies still carry an old-domain one. */
  copiesLeft: { uid: string; signIn: string | null; copy: string }[];
  invites: InviteMove[];
  invitesSkipped: { inviteId: string; email: string; to: string; why: string }[];
  /** Employee records with an old-domain address this run does not change (no account of theirs moves): edit them in People. */
  employeesLeft: string[];
  /** Library members with an old-domain address, as `path address`: theirs to change, listed only. */
  members: string[];
  /** --map entries that matched no account or waiting invitation. */
  unusedMap: string[];
}

/** The new address of an old one: the --map entry, or the same name on the new domain. */
const targetOf = (old: string, opts: StaffEmailOptions) => opts.map?.get(old) ?? `${localOf(old)}@${opts.to}`;

/** Every Auth account whose email is on the domain (listUsers, a page at a time). */
async function accountsOn(domain: string, pageSize: number) {
  const found: { uid: string; email: string; providers: string[] }[] = [];
  let token: string | undefined;
  do {
    const page = await auth.listUsers(Math.min(pageSize, 1000), token);
    for (const u of page.users) {
      const email = u.email?.toLowerCase();
      if (email && domainOf(email) === domain) found.push({ uid: u.uid, email, providers: u.providerData.map((p) => p.providerId) });
    }
    token = page.pageToken;
  } while (token);
  return found;
}

/** Every document of a collection, a page at a time, with only the fields asked for. */
async function* pages(path: string, fields: string[], pageSize: number) {
  let last: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q = db
      .collection(path)
      .orderBy(FieldPath.documentId())
      .select(...fields)
      .limit(pageSize);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) return;
    last = snap.docs[snap.docs.length - 1];
    yield snap.docs;
  }
}

const lower = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : null);

/**
 * Moves one account's copies (A, B, C, E) in a transaction, reads first, with its audit entries: the platform's,
 * and one in each organization whose records change. Returns what it changes (in a dry run, would), or why not.
 */
async function moveCopies(
  account: { uid: string; email: string },
  to: string,
  employeeRefs: DocumentReference[],
  opts: StaffEmailOptions,
  ctx: AuditContext,
): Promise<{ ok: true; profile: boolean; memberships: number; employees: string[]; alerts: number } | { ok: false; why: string }> {
  const { uid } = account;
  const onOld = (v: unknown) => {
    const email = lower(v);
    return !!email && domainOf(email) === opts.from;
  };
  const userRef = db.doc(`users/${uid}`);
  const connectionsRef = db.doc('siteContent/connections');
  return db.runTransaction(async (tx) => {
    const [profile, memberships, connections] = await Promise.all([tx.get(userRef), tx.get(db.collection(`users/${uid}/memberships`)), tx.get(connectionsRef)]);
    const employees = await Promise.all(employeeRefs.map((r) => tx.get(r)));
    // Only copies still on the old domain move (a copy on the new one is done; any other address is not this move's).
    // Employee records: still linked to this account (the scan was outside the transaction).
    const employeesToMove = employees.filter((e) => e.exists && e.get('uid') === uid && onOld(e.get('emailLower') ?? e.get('email')));
    // An employee address is unique in its organization (hr/employees.ts): another record with the new one is a person to look at.
    const taken = await Promise.all(employeesToMove.map((e) => tx.get(employeesCol(e.ref.parent.parent!.id).where('emailLower', '==', to).limit(2))));
    const clash = taken.flatMap((s, i) => s.docs.filter((d) => d.id !== employeesToMove[i].id));
    if (clash.length) return { ok: false as const, why: `another employee record already has ${to} (${clash.map((d) => d.ref.path).join(', ')})` };

    const profileMoves = profile.exists && onOld(profile.get('email'));
    const membershipsToMove = memberships.docs.filter((m) => onOld(m.get('email')));
    const alerts = (connections.get('alerts') as { email: string; uid: string }[] | undefined) ?? [];
    const alertsToMove = alerts.filter((a) => a.uid === uid && onOld(a.email)).length;

    const changes = profileMoves || membershipsToMove.length > 0 || employeesToMove.length > 0 || alertsToMove > 0;
    if (opts.apply && changes) {
      const now = FieldValue.serverTimestamp();
      if (profileMoves) tx.update(userRef, { email: to, updatedAt: now });
      for (const m of membershipsToMove) tx.update(m.ref, { email: to, updatedAt: now });
      for (const e of employeesToMove) tx.update(e.ref, { email: to, emailLower: to, updatedAt: now });
      if (alertsToMove) tx.update(connectionsRef, { alerts: alerts.map((a) => (a.uid === uid && onOld(a.email) ? { ...a, email: to } : a)) });
      const after = {
        email: to,
        profile: profileMoves,
        memberships: membershipsToMove.map((m) => m.id),
        employees: employeesToMove.map((e) => e.ref.path),
        alerts: alertsToMove,
      };
      // The copies only: the sign-in's own entry (user.emailMoved) is written once it has really moved.
      recordAudit(tx, ctx, null, { action: 'user.emailCopiesMoved', entityType: 'user', entityId: uid, before: { email: account.email }, after, reason: 'staff email domain move (D92)' });
      const orgs = new Set([...membershipsToMove.map((m) => m.id), ...employeesToMove.map((e) => e.ref.parent.parent!.id)]);
      for (const orgId of orgs) {
        recordAudit(tx, ctx, orgId, {
          action: 'staff.emailMoved',
          entityType: 'user',
          entityId: uid,
          before: { email: account.email },
          after: {
            email: to,
            membership: membershipsToMove.some((m) => m.id === orgId),
            employees: employeesToMove.filter((e) => e.ref.parent.parent!.id === orgId).map((e) => e.id),
          },
          reason: 'staff email domain move (D92)',
        });
      }
    }
    return {
      ok: true as const,
      profile: profileMoves,
      memberships: membershipsToMove.length,
      employees: employeesToMove.map((e) => e.ref.path),
      alerts: alertsToMove,
    };
  });
}

/**
 * Moves one waiting invitation to the new address (D), reads first: the invitation, its index entry under the new
 * address (one there already is refused), and for a joining's invitation the employee record it links to, which moves
 * with it while no account is linked to it (accepting finds that record by the invitation's email).
 */
async function moveInvite(inviteId: string, from: string, to: string, opts: StaffEmailOptions, ctx: AuditContext): Promise<{ ok: true; employee: string | null } | { ok: false; why: string }> {
  const ref = db.doc(`invites/${inviteId}`);
  return db.runTransaction(async (tx) => {
    const invite = await tx.get(ref);
    if (!invite.exists || invite.get('status') !== 'PENDING' || lower(invite.get('email')) !== from) return { ok: false as const, why: 'no longer waiting for this address' };
    const orgId = (invite.get('orgId') as string | null) ?? null;
    const scope = invite.get('kind') === 'OWNER' ? OWNERS : orgId!;
    const employeeId = invite.get('employeeId') as string | undefined;
    const [oldEntry, newEntry, employee, taken] = await Promise.all([
      tx.get(pendingRef(scope, from)),
      tx.get(pendingRef(scope, to)),
      employeeId && orgId ? tx.get(employeeRef(orgId, employeeId)) : null,
      employeeId && orgId ? tx.get(employeesCol(orgId).where('emailLower', '==', to).limit(2)) : null,
    ]);
    if (newEntry.exists) return { ok: false as const, why: `an invitation for ${to} is already waiting there (cancel one of them)` };
    const employeeMoves = !!employee?.exists && !employee.get('uid') && lower(employee.get('emailLower')) === from;
    if (employeeMoves && taken!.docs.some((d) => d.id !== employeeId)) return { ok: false as const, why: `another employee record already has ${to}` };
    if (opts.apply) {
      const now = FieldValue.serverTimestamp();
      tx.update(ref, { email: to, updatedAt: now });
      if (oldEntry.exists && oldEntry.get('inviteId') === inviteId) tx.delete(oldEntry.ref);
      tx.create(newEntry.ref, { inviteId });
      if (employeeMoves) tx.update(employee.ref, { email: to, emailLower: to, updatedAt: now });
      recordAudit(tx, ctx, orgId, {
        action: 'invite.emailMoved',
        entityType: 'invite',
        entityId: inviteId,
        before: { email: from },
        after: { email: to, employee: employeeMoves ? employeeId : null },
        reason: 'staff email domain move (D92)',
      });
    }
    return { ok: true as const, employee: employeeMoves ? employee.ref.path : null };
  });
}

/** Claims marked stale before the sign-in moves (only for an account with a profile, which the sync writes to). */
function markStale(uid: string) {
  return db.runTransaction(async (tx) => {
    const profile = await tx.get(db.doc(`users/${uid}`));
    if (profile.exists) markClaimsStale(tx, uid);
    return profile.exists;
  });
}

/** Moves every staff account (and waiting invitation) on `from` to `to`. Safe to stop and run again. */
export async function moveStaffEmails(opts: StaffEmailOptions): Promise<StaffEmailReport> {
  const { from, to, apply, pageSize = 300, log = () => {} } = opts;
  if (!parseDomain(from) || parseDomain(from) !== from || !parseDomain(to) || parseDomain(to) !== to) throw new Error('from and to must be domains, such as storymaze.in.');
  if (from === to) throw new Error('from and to are the same domain.');
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 300) throw new Error('pageSize must be 1 to 300.');
  const ctx: AuditContext = { actorUid: 'tools/staffEmails', actorEmail: opts.operator ?? null, requestId: opts.runId };
  const report: StaffEmailReport = {
    accounts: 0,
    moved: [],
    skipped: [],
    failed: [],
    afterSteps: [],
    copiesLeft: [],
    invites: [],
    invitesSkipped: [],
    employeesLeft: [],
    members: [],
    unusedMap: [],
  };
  const used = new Set<string>();
  const verb = apply ? '' : 'would ';
  const onOld = (email: string | null): email is string => !!email && domainOf(email) === from;

  const accounts = await accountsOn(from, pageSize);
  report.accounts = accounts.length;
  const onOldDomain = new Set(accounts.map((a) => a.uid));

  // Employee records with an old-domain address, by the account they are linked to; library members, to list; and
  // every account some copy of an old-domain address belongs to (memberships, linked records, alerts), to find one
  // whose sign-in already moved by hand. A profile alone is left out: it takes the sign-in's address at the next sign-in.
  const orgs = await db.collection('orgs').listDocuments();
  const employeesByUid = new Map<string, DocumentReference[]>();
  const oldEmployees = new Set<string>();
  const copies = new Map<string, string>();
  const copyOf = (uid: string, email: string) => {
    if (!onOldDomain.has(uid) && !copies.has(uid)) copies.set(uid, email);
  };
  for (const org of orgs) {
    for await (const docs of pages(`orgs/${org.id}/employees`, ['uid', 'emailLower'], pageSize)) {
      for (const d of docs) {
        const uid = d.get('uid') as string | null | undefined;
        if (uid) employeesByUid.set(uid, [...(employeesByUid.get(uid) ?? []), d.ref]);
        const email = lower(d.get('emailLower'));
        if (onOld(email)) {
          oldEmployees.add(d.ref.path);
          if (uid) copyOf(uid, email);
        }
      }
    }
    for await (const docs of pages(`orgs/${org.id}/members`, ['email', 'emailLower'], pageSize)) {
      for (const d of docs) {
        const email = lower(d.get('emailLower') ?? d.get('email'));
        if (onOld(email)) report.members.push(`${d.ref.path} ${email}`);
      }
    }
    for (const m of (await db.collectionGroup('memberships').where('orgId', '==', org.id).select('email').get()).docs) {
      const email = lower(m.get('email'));
      if (onOld(email)) copyOf(m.ref.parent.parent!.id, email);
    }
  }
  for (const a of ((await db.doc('siteContent/connections').get()).get('alerts') as { email?: unknown; uid?: unknown }[] | undefined) ?? []) {
    const email = lower(a.email);
    if (typeof a.uid === 'string' && onOld(email)) copyOf(a.uid, email);
  }

  // Who goes where. Two moving to one address, or to one that is someone else's account, stay as they are.
  const planned: { uid: string; email: string; to: string; providers: string[]; signInDone: boolean }[] = accounts.map((a) => ({
    ...a,
    to: targetOf(a.email, opts),
    signInDone: false,
  }));
  for (const [uid, copy] of copies) {
    let signIn: string | null;
    try {
      signIn = (await auth.getUser(uid)).email?.toLowerCase() ?? null;
    } catch (e) {
      // The copies of a deleted account give no one access: nothing to move.
      if (!notFound(e)) report.failed.push({ email: copy, why: `could not read its sign-in account (uid ${uid}): ${messageOf(e)}` });
      continue;
    }
    if (signIn === targetOf(copy, opts)) planned.push({ uid, email: copy, to: signIn, providers: [], signInDone: true });
    else report.copiesLeft.push({ uid, signIn, copy });
  }
  const byTarget = new Map<string, string[]>();
  for (const p of planned) byTarget.set(p.to, [...(byTarget.get(p.to) ?? []), p.email]);
  const ready: typeof planned = [];
  for (const p of planned) {
    if (opts.map?.has(p.email)) used.add(p.email);
    const others = byTarget.get(p.to)!.filter((e) => e !== p.email);
    const skip = (why: string) => report.skipped.push({ email: p.email, to: p.to, why });
    if (!isEmail(p.to)) skip('the new address is not a valid email address (give one with --map)');
    else if (others.length) skip(`${others.join(', ')} would get the same address (give one of them another with --map)`);
    else {
      let holder;
      try {
        holder = await holderOf(p.to);
      } catch (e) {
        report.failed.push({ email: p.email, why: `could not check whether ${p.to} is free: ${messageOf(e)}` });
        continue;
      }
      if (!holder || holder.uid === p.uid) {
        ready.push(p);
        continue;
      }
      // A run whose sign-in step was refused for this reason may have moved the copies already: say so.
      const profile = lower((await db.doc(`users/${p.uid}`).get()).get('email'));
      const earlier = profile === p.to ? ' (an earlier run already moved its copies of the address; the run after that finishes it)' : '';
      skip(`${p.to} already belongs to another account (uid ${holder.uid}): if it was made by mistake, delete it, then run again${earlier}`);
    }
  }

  for (const p of ready) {
    const unlinkZoho = !p.signInDone && p.providers.includes(ZOHO_PROVIDER);
    let signInMoved = false;
    try {
      const moved = await moveCopies(p, p.to, employeesByUid.get(p.uid) ?? [], opts, ctx);
      if (!moved.ok) {
        report.skipped.push({ email: p.email, to: p.to, why: moved.why });
        continue;
      }
      // The account itself, last: a run stopped before this finds it on the old domain and finishes it.
      if (apply) {
        const now = (await auth.getUser(p.uid)).email?.toLowerCase();
        if (now !== (p.signInDone ? p.to : p.email)) throw new Error(`its email changed to ${now ?? 'none'} while this ran`);
        // Marked before the sign-in moves: should the sync below fail, or the run stop before it, the maintenance job
        // finishes it (a later run no longer finds this account on the old domain).
        const hasProfile = await markStale(p.uid);
        if (!p.signInDone) {
          await auth.updateUser(p.uid, { email: p.to, emailVerified: true, ...(unlinkZoho ? { providersToUnlink: [ZOHO_PROVIDER] } : {}) });
          signInMoved = true;
          await recordAuditNow(ctx, null, {
            action: 'user.emailMoved',
            entityType: 'user',
            entityId: p.uid,
            before: { email: p.email },
            after: { email: p.to, emailVerified: true, unlinkZoho },
            reason: 'staff email domain move (D92)',
          }).catch((e: unknown) => report.afterSteps.push({ email: p.to, why: `the audit entry for its sign-in could not be written: ${messageOf(e)}` }));
        }
        // An open console stops using the old address when claimsVersion moves (see the top of this file). Only for an
        // account with a profile: the sync writes to it, and one never signed in has no session to refresh.
        if (hasProfile)
          await syncClaims(p.uid).catch((e: unknown) =>
            report.afterSteps.push({ email: p.to, why: `open sessions were not told to refresh (${messageOf(e)}): the maintenance job does it within 15 minutes` }),
          );
      }
      const move: AccountMove = {
        uid: p.uid,
        from: p.email,
        to: p.to,
        signInDone: p.signInDone,
        profile: moved.profile,
        memberships: moved.memberships,
        employees: moved.employees,
        alerts: moved.alerts,
        unlinkZoho,
        onlyZoho: unlinkZoho && p.providers.every((id) => id === ZOHO_PROVIDER),
      };
      report.moved.push(move);
      for (const path of moved.employees) oldEmployees.delete(path);
      const parts = [
        move.profile && 'profile',
        move.memberships && `${move.memberships} memberships`,
        move.employees.length && `${move.employees.length} employee records`,
        move.alerts && `${move.alerts} website alerts`,
      ].filter(Boolean);
      const zoho = unlinkZoho ? ', and unlink the old Zoho Mail sign-in' : '';
      log(
        p.signInDone
          ? `${p.email} → ${p.to} (uid ${p.uid}): the sign-in already has the new address; ${verb}change ${parts.join(', ')}`
          : parts.length
            ? `${p.email} → ${p.to} (uid ${p.uid}): ${verb}change ${parts.join(', ')}, then the sign-in email${zoho}`
            : `${p.email} → ${p.to} (uid ${p.uid}): ${verb}change the sign-in email${zoho} (no other copy is on the old address)`,
      );
    } catch (e) {
      // Only before the sign-in moved: a later step's failure is caught where it happens (afterSteps).
      if (signInMoved) report.afterSteps.push({ email: p.to, why: messageOf(e) });
      else report.failed.push({ email: p.email, why: messageOf(e) });
    }
  }

  // Invitations still waiting for an old-domain address, account or not. One whose address's account stays (left as it
  // is, or failed) stays with it, and one whose new address is another account's is not moved: accepting it from that
  // account would put the roles there rather than on the account that moves.
  const leftAlone = new Set([...report.skipped.map((s) => s.email), ...report.failed.map((f) => f.email)]);
  const uidOf = new Map(planned.map((p) => [p.email, p.uid]));
  const movingTo = new Map(ready.map((p) => [p.to, p.email]));
  const waiting = (await db.collection('invites').where('status', '==', 'PENDING').get()).docs.filter((d) => onOld(lower(d.get('email'))));
  const scopeOf = (d: QueryDocumentSnapshot) => (d.get('kind') === 'OWNER' ? OWNERS : (d.get('orgId') as string));
  const inviteTargets = new Map<string, number>();
  for (const d of waiting) {
    const key = `${scopeOf(d)} ${targetOf(lower(d.get('email'))!, opts)}`;
    inviteTargets.set(key, (inviteTargets.get(key) ?? 0) + 1);
  }
  for (const d of waiting) {
    const email = lower(d.get('email'))!;
    const target = targetOf(email, opts);
    if (opts.map?.has(email)) used.add(email);
    const skip = (why: string) => report.invitesSkipped.push({ inviteId: d.id, email, to: target, why });
    if (!isEmail(target)) skip('the new address is not a valid email address (give one with --map)');
    else if (inviteTargets.get(`${scopeOf(d)} ${target}`)! > 1) skip('another invitation there would get the same address (give one of them another with --map)');
    else if (leftAlone.has(email)) skip(`the sign-in account on ${email} is left as it is (see above): the invitation moves with it once that is sorted out`);
    else if (movingTo.has(target) && movingTo.get(target) !== email) skip(`${movingTo.get(target)} moves to ${target} (give this one another address with --map)`);
    else {
      let holder;
      try {
        holder = await holderOf(target);
      } catch (e) {
        skip(`could not check whether ${target} is free (${messageOf(e)}): run again`);
        continue;
      }
      // With no account on the old address, one on the new is the invitee's own (signed in there early), so it may stay.
      const own = uidOf.get(email);
      if (holder && own && holder.uid !== own) {
        skip(`${target} already belongs to another account (uid ${holder.uid}), not the one on ${email}`);
        continue;
      }
      const moved = await moveInvite(d.id, email, target, opts, ctx);
      if (!moved.ok) skip(moved.why);
      else {
        const orgName = (d.get('orgName') as string | undefined) ?? '';
        report.invites.push({ inviteId: d.id, orgId: (d.get('orgId') as string | null) ?? null, orgName, from: email, to: target, employee: moved.employee });
        if (moved.employee) oldEmployees.delete(moved.employee);
        log(`invitation ${d.id} (${orgName}): ${email} → ${target}${moved.employee ? ` with its employee record ${moved.employee}` : ''}${apply ? '' : ' (would move)'}`);
      }
    }
  }

  report.skipped.sort((a, b) => a.email.localeCompare(b.email));
  report.employeesLeft = [...oldEmployees].sort();
  report.unusedMap = [...(opts.map?.keys() ?? [])].filter((old) => !used.has(old));
  return report;
}
