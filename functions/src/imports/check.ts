import { type DocumentReference, type DocumentSnapshot, type Query, type QuerySnapshot, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { DURATIONS, type Duration, type Plan, planOptions } from '../billing/plans.js';
import { db } from '../core/firebase.js';
import { branchPatterns, seriesNumberOf } from '../core/numbering.js';
import { dateKeyIST } from '../core/time.js';
import { ADULT_AGE, ageOn, importKeyRef, type Member, memberImportKey, normalizePhone } from '../members/model.js';
import { type Cells, type ImportKind, type Issue, isbnOf, monthsBetween, parseDate, parseRupees, REQUIRED, rowKey, seenKey } from './model.js';

// Reading a row against the rules and the records it touches (docs/IMPORT.md §3). The check runs it on every row and
// changes nothing; the import runs it again on each row, inside the row's transaction, just before writing, so a row
// that was fine at the check but no longer is (its member was closed, its copy lent meanwhile) fails with the reason.

/** Reads through a transaction, or plainly (the check). */
export interface Reader {
  get(ref: DocumentReference): Promise<DocumentSnapshot>;
  query(q: Query): Promise<QuerySnapshot>;
}
export const plainReader: Reader = { get: (r) => r.get(), query: (q) => q.get() };
export const txReader = (tx: Transaction): Reader => ({ get: (r) => tx.get(r), query: (q) => tx.get(q) });

/** What a slice of rows is checked against, read once per slice. */
export interface CheckContext {
  orgId: string;
  batchId: string;
  kind: ImportKind;
  keepNumbers: boolean;
  /** Active branches, by their code and by their name (upper case). */
  branches: Map<string, DocumentSnapshot>;
  /** Active plans, by their name (upper case). */
  plans: Map<string, DocumentSnapshot>;
  today: string;
}

export async function loadContext(orgId: string, batchId: string, kind: ImportKind, keepNumbers: boolean): Promise<CheckContext> {
  const [branches, plans] = await Promise.all([
    kind === 'MEMBERS' ? db.collection(`orgs/${orgId}/branches`).where('status', '==', 'ACTIVE').get() : null,
    kind === 'SUBSCRIPTIONS' ? db.collection(`orgs/${orgId}/plans`).where('status', '==', 'ACTIVE').get() : null,
  ]);
  const byBranch = new Map<string, DocumentSnapshot>();
  for (const b of branches?.docs ?? []) {
    byBranch.set(
      String(b.get('name') ?? '')
        .trim()
        .toUpperCase(),
      b,
    );
    byBranch.set(
      String(b.get('code') ?? '')
        .trim()
        .toUpperCase(),
      b,
    );
  }
  const byPlan = new Map<string, DocumentSnapshot>(
    (plans?.docs ?? []).map((p) => [
      String(p.get('name') ?? '')
        .trim()
        .toUpperCase(),
      p,
    ]),
  );
  return { orgId, batchId, kind, keepNumbers, branches: byBranch, plans: byPlan, today: dateKeyIST(new Date()) };
}

/** The values a file must hold once, each with the field it is in (imports/job.ts writes them in the KEYS phase). */
export function uniqueValues(kind: ImportKind, c: Cells): { field: string; key: string }[] {
  const out = [{ field: 'oldNumber', key: seenKey('row', rowKey(kind, c)) }];
  if (kind !== 'LOANS' && c.oldNumber) out.push({ field: 'oldNumber', key: seenKey('num', c.oldNumber) });
  if (kind === 'MEMBERS' && c.phone) {
    const phone = normalizePhone(c.phone);
    if (phone) out.push({ field: 'phone', key: seenKey('phone', phone) });
  }
  if (kind === 'LOANS' && c.barcode) out.push({ field: 'barcode', key: seenKey('copy', c.barcode) });
  return out;
}

const FIX = {
  required: 'Fill in this column, or leave the row out of the file.',
  date: 'Write the date as 31/03/2024 (day, month, year) or 2024-03-31.',
  amount: 'Write the amount in rupees, e.g. 1500 or 1500.50, without other text.',
  phone: 'Write a 10-digit Indian mobile number, e.g. 98765 43210.',
  email: 'Write one email address, e.g. name@example.com, or leave it empty.',
  duplicate: 'Keep this row once in the file: delete the extra row, or correct the one that is wrong.',
  member: 'Import the members file first, or correct the old member number so it matches that file.',
} as const;

export interface MemberPlan {
  kind: 'MEMBERS';
  branch: DocumentSnapshot;
  fullName: string;
  dob: string;
  age: number;
  phone: string | null;
  email: string | null;
  address: { line1: string; line2: string; city: string; state: string; postalCode: string } | null;
  guardian: { memberId: string; name: string; relationship: string } | null;
  /** The guardian's old number, when they are in this file and not imported yet (the import brings in adults first). */
  guardianOldNumber: string | null;
  relationship: string;
  joinedOn: string | null;
  keepNumber: boolean;
}

export interface FoundMember {
  snap: DocumentSnapshot;
  member: Member;
}

export interface SubscriptionPlan {
  kind: 'SUBSCRIPTIONS';
  found: FoundMember;
  plan: DocumentSnapshot;
  duration: Duration;
  months: number;
  listPriceMinor: number;
  startDate: string;
  endDate: string;
  paidMinor: number;
}

export interface DepositPlan {
  kind: 'DEPOSITS';
  found: FoundMember;
  account: DocumentSnapshot;
  amountMinor: number;
  paidOn: string | null;
}

export interface LoanPlan {
  kind: 'LOANS';
  found: FoundMember;
  subscription: DocumentSnapshot;
  copy: DocumentSnapshot;
  issuedOn: string;
  dueOn: string | null;
}

export type RowPlan = MemberPlan | SubscriptionPlan | DepositPlan | LoanPlan;

export interface RowReading {
  issues: Issue[];
  /** The row's entry in the import index, when it is already imported (its batch and row). */
  imported: { batchId: string; row: number } | null;
  /** Read for writing; null when a problem stops the row. */
  plan: RowPlan | null;
  /** Imported after the rows without it (members under 18, after the adults who may be their guardians). */
  later: boolean;
}

const email = z.email();

/**
 * Reads one row: every rule, the records it names, and (in the check) its values against the rest of the file
 * (`seen`, the first row holding each value the file must hold once). Reads only.
 */
export async function readRow(ctx: CheckContext, r: Reader, n: number, c: Cells, seen: Map<string, DocumentSnapshot> | null): Promise<RowReading> {
  const issues: Issue[] = [];
  const problem = (field: string | null, message: string, fix: string) => issues.push({ field, level: 'PROBLEM', message, fix });
  const warn = (field: string | null, message: string, fix: string) => issues.push({ field, level: 'WARNING', message, fix });
  for (const f of REQUIRED[ctx.kind]) if (!c[f]) problem(f, 'This column is empty.', FIX.required);

  // Against the rest of the file: the first row holding a value keeps it.
  if (seen) {
    for (const u of uniqueValues(ctx.kind, c)) {
      const first = seen.get(u.key);
      const at = first?.get('n') as number | undefined;
      if (at !== undefined && at !== n) {
        const what = u.key.startsWith('row_')
          ? 'This row is the same as'
          : u.key.startsWith('phone_')
            ? 'This mobile number is also in'
            : u.key.startsWith('copy_')
              ? 'This copy is also in'
              : 'This old member number is also in';
        problem(u.field, `${what} row ${at}.`, FIX.duplicate);
      }
    }
  }

  // Already imported (this file before, or another file with the same row): left out, never brought in twice.
  const entry = c.oldNumber ? await r.get(importKeyRef(ctx.orgId, rowKey(ctx.kind, c))) : null;
  const imported = entry?.exists ? { batchId: entry.get('batchId') as string, row: entry.get('row') as number } : null;
  if (imported) {
    return {
      issues: [{ field: null, level: 'WARNING', message: `Already imported (row ${imported.row} of an earlier import), so it is left out.`, fix: 'Nothing to do.' }],
      imported,
      plan: null,
      later: false,
    };
  }

  const reading = await readByKind(ctx, r, n, c, problem, warn, seen);
  const blocked = issues.some((i) => i.level === 'PROBLEM');
  return { issues, imported: null, plan: blocked ? null : reading.plan, later: reading.later };
}

type Note = (field: string | null, message: string, fix: string) => void;

async function readByKind(ctx: CheckContext, r: Reader, n: number, c: Cells, problem: Note, warn: Note, seen: Map<string, DocumentSnapshot> | null): Promise<{ plan: RowPlan | null; later: boolean }> {
  switch (ctx.kind) {
    case 'MEMBERS':
      return readMember(ctx, r, c, problem, warn, seen);
    case 'SUBSCRIPTIONS':
      return { plan: await readSubscription(ctx, r, c, problem, warn), later: false };
    case 'DEPOSITS':
      return { plan: await readDeposit(ctx, r, c, problem), later: false };
    case 'LOANS':
      return { plan: await readLoan(ctx, r, c, problem, warn, seen, n), later: false };
  }
}

/** The member an old number was imported as (null, with the problem noted, when there is none to use). */
async function importedMember(ctx: CheckContext, r: Reader, oldNumber: string | undefined, problem: Note): Promise<FoundMember | null> {
  if (!oldNumber) return null;
  const entry = await r.get(importKeyRef(ctx.orgId, memberImportKey(oldNumber)));
  const snap = entry.exists ? await r.get(db.doc(`orgs/${ctx.orgId}/members/${entry.get('memberId') as string}`)) : null;
  if (!snap?.exists) {
    problem('oldNumber', `No member with old number ${oldNumber} has been imported.`, FIX.member);
    return null;
  }
  const member = snap.data() as Member;
  if (member.status !== 'ACTIVE') {
    problem('oldNumber', `Member ${member.code} (old number ${oldNumber}) is ${member.status.toLowerCase()}.`, 'Reactivate the membership first, or leave the row out.');
    return null;
  }
  return { snap, member };
}

function readDate(c: Cells, field: string, problem: Note): string | null {
  if (!c[field]) return null;
  const d = parseDate(c[field]);
  if (!d) problem(field, `"${c[field]}" is not a date.`, FIX.date);
  return d;
}

async function readMember(ctx: CheckContext, r: Reader, c: Cells, problem: Note, warn: Note, seen: Map<string, DocumentSnapshot> | null) {
  const none = { plan: null, later: false };
  const fullName = (c.fullName ?? '').replace(/\s+/g, ' ');
  if (c.fullName && (fullName.length < 2 || fullName.length > 80)) problem('fullName', 'A name has 2 to 80 letters.', 'Write the full name, e.g. Asha Rao.');
  const dob = readDate(c, 'dob', problem);
  const now = new Date();
  if (dob && (dob >= ctx.today || ageOn(dob, now) >= 120)) problem('dob', 'This date of birth is in the future or not realistic.', FIX.date);
  const age = dob ? ageOn(dob, now) : ADULT_AGE;
  const minor = age < ADULT_AGE;

  const phone = c.phone ? normalizePhone(c.phone) : null;
  if (c.phone && !phone) problem('phone', `"${c.phone}" is not a mobile number.`, FIX.phone);
  if (!c.phone && !minor) problem('phone', 'Members aged 18 or more need a mobile number.', FIX.phone);
  if (phone) {
    const owner = await r.get(db.doc(`orgs/${ctx.orgId}/phoneIndex/${phone}`));
    if (owner.exists) problem('phone', 'Another member already uses this mobile number.', 'Check whether this person is already a member; if so, leave the row out.');
  }
  if (c.email && !email.safeParse(c.email).success) problem('email', `"${c.email}" is not an email address.`, FIX.email);

  const branch = c.branch ? ctx.branches.get(c.branch.toUpperCase()) : undefined;
  if (c.branch && !branch) problem('branch', `No open branch has the code or name "${c.branch}".`, 'Write the code of the branch (as under Branches), e.g. KOR.');

  // Address: all of it or none.
  const parts = [c.addressLine1, c.city, c.state, c.pinCode];
  let address: MemberPlan['address'] = null;
  if (parts.some(Boolean)) {
    if (!c.addressLine1 || c.addressLine1.length < 3) problem('addressLine1', 'The first address line is missing.', 'Fill in the address, or leave all its columns empty.');
    if (!c.city) problem('city', 'The city is missing.', 'Fill in the address, or leave all its columns empty.');
    if (!c.state) problem('state', 'The state is missing.', 'Fill in the address, or leave all its columns empty.');
    if (!/^\d{6}$/.test(c.pinCode ?? '')) problem('pinCode', 'A PIN code has 6 digits.', 'Write the 6-digit PIN code, e.g. 560034.');
    address = { line1: c.addressLine1 ?? '', line2: c.addressLine2 ?? '', city: c.city ?? '', state: c.state ?? '', postalCode: c.pinCode ?? '' };
  }

  // Under 18: a guardian who is an adult member, imported already or earlier in this file.
  let guardian: MemberPlan['guardian'] = null;
  let guardianOldNumber: string | null = null;
  const relationship = (c.relationship ?? '').slice(0, 30) || 'Guardian';
  if (minor && dob) {
    if (!c.guardianOldNumber) {
      problem('guardianOldNumber', 'Members under 18 need a guardian.', "Write the parent's or guardian's old member number; they must be an adult member, in this file or imported before.");
    } else {
      const entry = await r.get(importKeyRef(ctx.orgId, memberImportKey(c.guardianOldNumber)));
      const g = entry.exists ? await r.get(db.doc(`orgs/${ctx.orgId}/members/${entry.get('memberId') as string}`)) : null;
      if (g?.exists) {
        if (g.get('isMinor') || g.get('status') !== 'ACTIVE')
          problem('guardianOldNumber', 'The guardian must be an adult member whose membership is active.', 'Write the old number of a parent or guardian aged 18 or more.');
        else guardian = { memberId: g.id, name: g.get('fullName') as string, relationship };
      } else if (seen) {
        const inFile = seen.get(seenKey('num', c.guardianOldNumber));
        if (!inFile) problem('guardianOldNumber', `No member with old number ${c.guardianOldNumber} is in this file or imported before.`, 'Add the guardian to the file, or import them first.');
        else if (inFile.get('adult') !== true) problem('guardianOldNumber', 'The guardian must be aged 18 or more.', 'Write the old number of a parent or guardian aged 18 or more.');
        else guardianOldNumber = c.guardianOldNumber;
      } else {
        // At the import, the guardian's row (earlier in this file) was not brought in: its own row says why.
        problem('guardianOldNumber', `The guardian (old number ${c.guardianOldNumber}) was not imported.`, "Fix the guardian's row, then import this row again in a new file.");
      }
    }
  } else if (c.guardianOldNumber) {
    warn('guardianOldNumber', 'Members aged 18 or more have no guardian: this column is left out.', 'Nothing to do, or clear the column.');
  }
  const joinedOn = readDate(c, 'joinedOn', problem);

  // Their old number as their number here, where the branch's member numbers allow it.
  let keepNumber = false;
  if (ctx.keepNumbers && branch && c.oldNumber) {
    const fits = seriesNumberOf(branchPatterns(branch).member, { BRANCH: branch.get('code') as string }, c.oldNumber.toUpperCase()) !== null;
    const taken = fits && !(await r.query(db.collection(`orgs/${ctx.orgId}/members`).where('code', '==', c.oldNumber.toUpperCase()).limit(1))).empty;
    keepNumber = fits && !taken;
    if (!fits) warn('oldNumber', "This number doesn't fit the branch's member numbers, so the member gets a new number. The old one is kept on their record.", 'Nothing to do.');
    else if (taken) warn('oldNumber', 'Another member already has this number, so this member gets a new number. The old one is kept on their record.', 'Nothing to do.');
  }

  if (!branch || !dob || !c.fullName) return none;
  return {
    later: minor,
    plan: { kind: 'MEMBERS' as const, branch, fullName, dob, age, phone, email: c.email ? c.email.toLowerCase() : null, address, guardian, guardianOldNumber, relationship, joinedOn, keepNumber },
  };
}

async function readSubscription(ctx: CheckContext, r: Reader, c: Cells, problem: Note, warn: Note): Promise<SubscriptionPlan | null> {
  const found = await importedMember(ctx, r, c.oldNumber, problem);
  const plan = c.plan ? ctx.plans.get(c.plan.toUpperCase()) : undefined;
  if (c.plan && !plan) problem('plan', `No active plan is called "${c.plan}".`, 'Write the name of a plan as it is under Plans, or add the plan first.');
  const startDate = readDate(c, 'startDate', problem);
  const endDate = readDate(c, 'endDate', problem);
  if (startDate && startDate > ctx.today) problem('startDate', 'The plan starts in the future.', 'Only plans running today are imported: leave the row out, and sell the plan when it starts.');
  if (endDate && endDate < ctx.today) problem('endDate', 'The plan has ended.', 'Only plans running today are imported: leave this row out.');
  if (startDate && endDate && endDate <= startDate) problem('endDate', 'The plan ends before it starts.', 'Check the start and end dates.');
  const paidMinor = c.amountPaid ? parseRupees(c.amountPaid) : null;
  if (c.amountPaid && paidMinor === null) problem('amountPaid', `"${c.amountPaid}" is not an amount.`, FIX.amount);

  if (found) {
    const m = found.member;
    if (m.activeSubscriptionId || m.nextSubscriptionId) problem('oldNumber', `Member ${m.code} already has a plan in StoryMaze.`, 'Leave the row out: their plan is already here.');
    else {
      const pending = await r.query(db.collection(`orgs/${ctx.orgId}/subscriptions`).where('memberId', '==', found.snap.id).where('status', '==', 'PENDING_PAYMENT').limit(1));
      if (!pending.empty) problem('oldNumber', `Member ${m.code} has a plan waiting for payment.`, 'Record or cancel that payment first, then import this row in a new file.');
    }
    if (plan && !((plan.get('audiences') as string[] | undefined) ?? []).includes(m.audience)) {
      problem('plan', `${plan.get('name') as string} isn't for ${m.audience.toLowerCase()} members.`, "Write a plan for the member's age group.");
    }
  }
  if (!found || !plan || !startDate || !endDate || paidMinor === null || startDate > ctx.today || endDate < ctx.today || endDate <= startDate) return null;
  // The billing option with as many months as the dates span; else the plan's shortest, with a warning.
  const options = planOptions(plan.data() as Plan);
  const months = monthsBetween(startDate, endDate);
  const option = options.find((o) => DURATIONS[o.duration] === months) ?? options[0];
  if (!option) {
    problem('plan', 'This plan has no price set.', 'Set its price under Plans first.');
    return null;
  }
  if (DURATIONS[option.duration] !== months)
    warn(
      'endDate',
      `The dates don't span a billing period of this plan, so it is recorded as ${option.duration.toLowerCase().replace('_', '-')}; the end date is kept as it is.`,
      'Nothing to do, or check the dates.',
    );
  return { kind: 'SUBSCRIPTIONS', found, plan, duration: option.duration, months: months ?? DURATIONS[option.duration], listPriceMinor: option.priceMinor, startDate, endDate, paidMinor };
}

async function readDeposit(ctx: CheckContext, r: Reader, c: Cells, problem: Note): Promise<DepositPlan | null> {
  const found = await importedMember(ctx, r, c.oldNumber, problem);
  const amountMinor = c.amount ? parseRupees(c.amount) : null;
  if (c.amount && !amountMinor) problem('amount', `"${c.amount}" is not an amount above zero.`, FIX.amount);
  const paidOn = readDate(c, 'paidOn', problem);
  if (paidOn && paidOn > ctx.today) problem('paidOn', 'This date is in the future.', FIX.date);
  if (!found) return null;
  const account = await r.get(db.doc(`orgs/${ctx.orgId}/depositAccounts/${found.snap.id}`));
  if (account.exists) problem('oldNumber', `Member ${found.member.code} already has a deposit in StoryMaze.`, 'Leave the row out: their deposit is already here.');
  if (!amountMinor || account.exists || (paidOn && paidOn > ctx.today)) return null;
  return { kind: 'DEPOSITS', found, account, amountMinor, paidOn };
}

async function readLoan(ctx: CheckContext, r: Reader, c: Cells, problem: Note, warn: Note, seen: Map<string, DocumentSnapshot> | null, n: number): Promise<LoanPlan | null> {
  const found = await importedMember(ctx, r, c.oldNumber, problem);
  const issuedOn = readDate(c, 'issuedOn', problem);
  if (issuedOn && issuedOn > ctx.today) problem('issuedOn', 'This date is in the future.', FIX.date);
  const dueOn = readDate(c, 'dueOn', problem);
  const isbn = c.isbn ? isbnOf(c.isbn) : null;
  if (!c.barcode && !c.isbn) problem('barcode', "The copy is missing: give its barcode, or the book's ISBN.", 'Write the barcode on the copy (best), or the ISBN of the book.');
  if (!c.barcode && c.isbn && !isbn) problem('isbn', `"${c.isbn}" is not an ISBN.`, "Write the 10- or 13-digit ISBN from the back of the book, or the copy's barcode.");

  let subscription: DocumentSnapshot | null = null;
  if (found) {
    const id = found.member.activeSubscriptionId;
    subscription = id ? await r.get(db.doc(`orgs/${ctx.orgId}/subscriptions/${id}`)) : null;
    const live = subscription?.exists && subscription.get('status') === 'ACTIVE' && (subscription.get('endAt') as FirebaseFirestore.Timestamp).toMillis() > Date.now();
    if (!live) {
      problem('oldNumber', `Member ${found.member.code} has no plan running in StoryMaze.`, 'Import their plan (the subscriptions file) first.');
      subscription = null;
    }
  }
  const copy = await findCopy(ctx, r, c, isbn, found, problem);
  if (copy && c.title) {
    const title = String(copy.get('bookTitle') ?? '');
    const simple = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!simple(title).includes(simple(c.title)) && !simple(c.title).includes(simple(title))) {
      warn('title', `The copy is of "${title}", not "${c.title}".`, 'Check the barcode or ISBN; if the copy is right, nothing to do.');
    }
  }
  if (found && subscription) {
    // More books than the plan lends at once: brought in all the same (the books are with the member), but said, so
    // the file can be checked. The books they have in StoryMaze, and in the check this file's rows for them up to this one.
    const max = subscription.get('planSnapshot.maxSimultaneousBooks') as number | undefined;
    const held = found.member.activeLoanCount ?? 0;
    const holding = held + (max && seen ? await rowsBefore(ctx, r, seen.get(seenKey('loans', c.oldNumber!)), n, max - held) : 0) + 1;
    if (max && holding > max) {
      warn(
        'oldNumber',
        `This is book ${holding} on loan to member ${found.member.code}, whose plan lends ${max} at a time.`,
        'Check the file for books already returned; if the member has them all, nothing to do (they return the extra books before borrowing again).',
      );
    }
  }
  if (!found || !subscription || !copy || !issuedOn || issuedOn > ctx.today) return null;
  return { kind: 'LOANS', found, subscription, copy, issuedOn, dueOn };
}

/**
 * The file's rows of a member's books before row `n`, leaving out those already imported (in a file checked again
 * after part of it came in): their books are among those the member holds in StoryMaze, so they count once. The index
 * is read only when the rows alone would pass `room`, the books the plan has room for.
 */
async function rowsBefore(ctx: CheckContext, r: Reader, entry: DocumentSnapshot | undefined, n: number, room: number): Promise<number> {
  const earlier = ((entry?.get('rows') as number[] | undefined) ?? []).filter((x) => x < n);
  if (earlier.length < room) return earlier.length;
  const keys = (entry?.get('keys') as Record<string, string> | undefined) ?? {};
  const known = earlier.map((x) => keys[String(x)]).filter((k): k is string => !!k);
  const imported = await Promise.all(known.map((k) => r.get(importKeyRef(ctx.orgId, k))));
  return earlier.length - imported.filter((s) => s.exists).length;
}

/** The copy a loan row names: by barcode (or copy code), or an available copy of the ISBN's book at the member's branch. */
async function findCopy(ctx: CheckContext, r: Reader, c: Cells, isbn: string | null, found: FoundMember | null, problem: Note): Promise<DocumentSnapshot | null> {
  let copy: DocumentSnapshot | null = null;
  if (c.barcode) {
    const key = c.barcode.trim().toUpperCase();
    const index = key.includes('/') ? null : await r.get(db.doc(`orgs/${ctx.orgId}/barcodes/${key}`));
    if (index?.exists) copy = await r.get(db.doc(`orgs/${ctx.orgId}/copies/${index.get('copyId') as string}`));
    else copy = (await r.query(db.collection(`orgs/${ctx.orgId}/copies`).where('code', '==', key).limit(1))).docs[0] ?? null;
    if (!copy?.exists) {
      problem('barcode', `No copy has the barcode ${c.barcode}.`, 'Check the barcode on the copy; add the copy under Inventory first if it is not there.');
      return null;
    }
  } else if (isbn && found) {
    const book = await r.get(db.doc(`isbnIndex/${isbn}`));
    const copies = book.exists
      ? await r.query(
          db
            .collection(`orgs/${ctx.orgId}/copies`)
            .where('currentBranchId', '==', found.member.homeBranchId)
            .where('bookId', '==', book.get('bookId') as string)
            .orderBy('code')
            .limit(50),
        )
      : null;
    copy = copies?.docs.find((d) => d.get('status') === 'AVAILABLE') ?? null;
    if (!copy) {
      problem('isbn', `No copy of the book with ISBN ${c.isbn} is free at the member's branch.`, 'Add the copy under Inventory first, or give its barcode.');
      return null;
    }
  } else return null;
  if (copy.get('status') !== 'AVAILABLE') {
    problem(
      'barcode',
      `Copy ${copy.get('code') as string} is not on the shelf in StoryMaze (it is ${String(copy.get('status')).toLowerCase().replace('_', ' ')}).`,
      'Check the barcode; a copy can be on one loan only.',
    );
    return null;
  }
  if (found && copy.get('currentBranchId') !== found.member.homeBranchId) {
    problem('barcode', `Copy ${copy.get('code') as string} is at another branch than the member's.`, "Move the copy to the member's branch first (Transfers), or check the barcode.");
    return null;
  }
  return copy;
}
