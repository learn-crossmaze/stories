// Birthdays and records missing details (docs/LIBRARY.md §Members, docs/HRMS.md §5, docs/DECISIONS.md D45). Every
// member and employee record keeps its day and month of birth (`birthMD`, 'MM-DD') and the details it lacks
// (`missingDetails`), so these lists are indexed queries and counts at one branch, never a read of every record.
import { collection, doc, getCountFromServer, getDoc, getDocs, limit, orderBy, query, type QueryConstraint, where } from 'firebase/firestore';

import { call, command } from './api';
import { db } from './common';
import { loadControl } from './control';
import { neededFields, type ProfileField } from './selfOnboarding';
import { addDays, todayIST } from '../shared/dates';

export const MEMBER_DETAILS = ['phone', 'email', 'dob', 'address', 'guardian', 'aadhaar'] as const;
export type MemberDetail = (typeof MEMBER_DETAILS)[number];
/** What an organization needs of its members until it chooses (functions/src/members/model.ts DEFAULT_MEMBER_NEEDS). */
export const DEFAULT_MEMBER_NEEDS: MemberDetail[] = ['phone', 'dob', 'guardian'];
export const EMPLOYEE_DETAILS = ['phone', 'email', 'dob', 'address', 'photo', 'aadhaar', 'pan', 'emergency', 'bank'] as const;
export type EmployeeDetail = (typeof EMPLOYEE_DETAILS)[number];
/** Employees at work (or starting or leaving): the only ones these lists show. */
export const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];

/** The details HR asks everyone for (Settings → Jobs), as the details the list checks (functions/src/hr/model.ts). */
const DETAIL_OF_FIELD: Partial<Record<ProfileField, EmployeeDetail>> = {
  dob: 'dob',
  personalPhone: 'phone',
  personalEmail: 'email',
  currentAddress: 'address',
  photo: 'photo',
  aadhaar: 'aadhaar',
  pan: 'pan',
  emergency: 'emergency',
  bank: 'bank',
};

/** The most records a list reads at once (the page says when there are more). */
export const LIST_LIMIT = 200;
/** The most birthdays a list reads at once (a month at a large branch). */
export const BIRTHDAY_LIMIT = 500;

// ---------------------------------------------------------------- birthdays

export type BirthdayRange = 'today' | 'week' | 'month';

const leap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/**
 * The 'MM-DD' spans (from, to, both included) of today, the next seven days or this month, in India. A week that
 * runs into January is two spans; 29 February's birthdays count on the 28th in a year without one.
 */
export function birthdaySpans(range: BirthdayRange, now = new Date()): [string, string][] {
  const day = todayIST(now);
  const md = day.slice(5);
  const feb28 = (to: string) => (to === '02-28' && !leap(Number(day.slice(0, 4))) ? '02-29' : to);
  if (range === 'today') return [[md, feb28(md)]];
  if (range === 'month') return [[`${md.slice(0, 2)}-01`, `${md.slice(0, 2)}-31`]];
  const last = addDays(day, 6).slice(5);
  return last >= md
    ? [[md, feb28(last)]]
    : [
        [md, '12-31'],
        ['01-01', feb28(last)],
      ];
}

export interface BirthdayPerson {
  id: string;
  kind: 'member' | 'staff';
  fullName: string;
  /** 'MM-DD'. */
  birthMD: string;
  code: string;
  phone: string | null;
  /** A child's guardian, whose phone is the one to call. */
  guardian?: { memberId: string; name: string; phone: string | null } | null;
  designation?: string | null;
}

/** Days from today to a birthday ('MM-DD'), within the year ahead. */
export function daysTo(birthMD: string, now = new Date()): number {
  const today = todayIST(now);
  const year = Number(today.slice(0, 4));
  for (const y of [year, year + 1]) {
    const md = birthMD === '02-29' && !leap(y) ? '02-28' : birthMD;
    const n = Math.round((Date.parse(`${y}-${md}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    if (n >= 0) return n;
  }
  return 0;
}

/** Active members of a branch with a birthday in the range, children with their guardian's phone. */
export async function memberBirthdays(orgId: string, branchId: string, range: BirthdayRange, now = new Date()): Promise<BirthdayPerson[]> {
  const base = collection(db(), `orgs/${orgId}/members`);
  const found = await Promise.all(
    birthdaySpans(range, now).map(([from, to]) =>
      getDocs(query(base, where('homeBranchId', '==', branchId), where('status', '==', 'ACTIVE'), where('birthMD', '>=', from), where('birthMD', '<=', to), orderBy('birthMD'), limit(BIRTHDAY_LIMIT))),
    ),
  );
  const docs = found.flatMap((s) => s.docs);
  // A child has no phone of their own: their guardian's (a member of the same branch) is read once each.
  const guardianIds = [...new Set(docs.map((d) => (d.get('isMinor') ? (d.get('guardian.memberId') as string | undefined) : undefined)).filter((g): g is string => !!g))];
  const guardians = new Map(
    (await Promise.all(guardianIds.map((g) => getDoc(doc(db(), `orgs/${orgId}/members/${g}`)).catch(() => null)))).flatMap((g) =>
      g?.exists() ? [[g.id, (g.get('phone') as string | null) ?? null] as const] : [],
    ),
  );
  return docs.map((d) => {
    const g = d.get('guardian') as { memberId: string; name: string } | null;
    return {
      id: d.id,
      kind: 'member' as const,
      fullName: d.get('fullName') as string,
      birthMD: d.get('birthMD') as string,
      code: d.get('code') as string,
      phone: (d.get('phone') as string | null) ?? null,
      guardian: d.get('isMinor') && g ? { memberId: g.memberId, name: g.name, phone: guardians.get(g.memberId) ?? null } : null,
    };
  });
}

/** Employees at work at a branch with a birthday in the range. */
export async function staffBirthdays(orgId: string, branchId: string, range: BirthdayRange, now = new Date()): Promise<BirthdayPerson[]> {
  const base = collection(db(), `orgs/${orgId}/employees`);
  const found = await Promise.all(
    birthdaySpans(range, now).map(([from, to]) =>
      getDocs(query(base, where('branchId', '==', branchId), where('status', 'in', WORKING), where('birthMD', '>=', from), where('birthMD', '<=', to), orderBy('birthMD'), limit(BIRTHDAY_LIMIT))),
    ),
  );
  return found
    .flatMap((s) => s.docs)
    .map((d) => ({
      id: d.id,
      kind: 'staff' as const,
      fullName: d.get('fullName') as string,
      birthMD: d.get('birthMD') as string,
      code: (d.get('code') as string | undefined) ?? '',
      phone: (d.get('phone') as string | null | undefined) || null,
      designation: (d.get('designationName') as string | null | undefined) ?? null,
    }));
}

/** How many members and staff at a branch have a birthday today and in the next seven days (the dashboard's card). */
export async function birthdayCounts(orgId: string, branchId: string, who: { members: boolean; staff: boolean }, now = new Date()) {
  const count = async (path: string, at: QueryConstraint[], range: BirthdayRange) =>
    (
      await Promise.all(
        birthdaySpans(range, now).map(async ([from, to]) => (await getCountFromServer(query(collection(db(), path), ...at, where('birthMD', '>=', from), where('birthMD', '<=', to)))).data().count),
      )
    ).reduce((a, b) => a + b, 0);
  const members = [where('homeBranchId', '==', branchId), where('status', '==', 'ACTIVE')];
  const staff = [where('branchId', '==', branchId), where('status', 'in', WORKING)];
  const [membersToday, membersWeek, staffToday, staffWeek] = await Promise.all([
    who.members ? count(`orgs/${orgId}/members`, members, 'today') : 0,
    who.members ? count(`orgs/${orgId}/members`, members, 'week') : 0,
    who.staff ? count(`orgs/${orgId}/employees`, staff, 'today') : 0,
    who.staff ? count(`orgs/${orgId}/employees`, staff, 'week') : 0,
  ]);
  return { today: membersToday + staffToday, week: membersWeek + staffWeek };
}

// ---------------------------------------------------------------- records missing details

/** Which member details the organization needs (config/details), or the standard ones. */
export async function memberNeeds(orgId: string): Promise<MemberDetail[]> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/config/details`));
  const own = snap.data()?.members as MemberDetail[] | undefined;
  return own ?? DEFAULT_MEMBER_NEEDS;
}

export const saveMemberNeeds = (orgId: string, members: MemberDetail[]) => command<{ members: MemberDetail[] }>('records-setNeeds', { orgId, members });

/**
 * Which employee details are needed: a phone, an email and (for anyone on payroll) the salary account always, unless
 * Master Control → Staff details doesn't collect bank accounts; the rest as HR asks everyone for them (Master Control →
 * Job titles & checklists), with the ID details as Staff details says (neededFields).
 */
export async function employeeNeeds(orgId: string): Promise<EmployeeDetail[]> {
  const [fields, control] = await Promise.all([neededFields(orgId), loadControl(orgId)]);
  const always: EmployeeDetail[] = ['phone', 'email', ...(control.idDetails.bank === 'OFF' ? [] : (['bank'] as const))];
  const asked = new Set<EmployeeDetail>([...always, ...fields.flatMap((f) => (DETAIL_OF_FIELD[f] ? [DETAIL_OF_FIELD[f]] : []))]);
  return EMPLOYEE_DETAILS.filter((d) => asked.has(d));
}

export interface MissingRecord {
  id: string;
  fullName: string;
  code: string;
  isMinor?: boolean;
  /** The details it lacks that the organization needs. */
  missing: string[];
}

const recordsMissing = async (path: string, at: QueryConstraint, needs: readonly string[], detail?: string): Promise<{ rows: MissingRecord[]; more: boolean }> => {
  const wanted = detail ? [detail] : [...needs];
  if (!wanted.length) return { rows: [], more: false };
  const snap = await getDocs(query(collection(db(), path), at, where('missingDetails', 'array-contains-any', wanted), limit(LIST_LIMIT + 1)));
  const rows = snap.docs.slice(0, LIST_LIMIT).map((d) => ({
    id: d.id,
    fullName: d.get('fullName') as string,
    code: (d.get('code') as string | undefined) ?? '',
    isMinor: d.get('isMinor') === true,
    missing: ((d.get('missingDetails') as string[] | undefined) ?? []).filter((m) => needs.includes(m)),
  }));
  return { rows: rows.sort((a, b) => a.fullName.localeCompare(b.fullName)), more: snap.size > LIST_LIMIT };
};

/** Members of a branch (not closed) missing any needed detail, or the one chosen. */
export const membersMissing = (orgId: string, branchId: string, needs: readonly MemberDetail[], detail?: MemberDetail) =>
  recordsMissing(`orgs/${orgId}/members`, where('homeBranchId', '==', branchId), needs, detail);

/** Employees at work at a branch missing any needed detail, or the one chosen. */
export const employeesMissing = (orgId: string, branchId: string, needs: readonly EmployeeDetail[], detail?: EmployeeDetail) =>
  recordsMissing(`orgs/${orgId}/employees`, where('branchId', '==', branchId), needs, detail);

const countWhere = async (path: string, at: QueryConstraint, c: QueryConstraint) => (await getCountFromServer(query(collection(db(), path), at, c))).data().count;

/** How many records lack any needed detail: one count. */
const anyMissingCount = (path: string, at: QueryConstraint, needs: readonly string[]): Promise<number> =>
  needs.length ? countWhere(path, at, where('missingDetails', 'array-contains-any', [...needs])) : Promise.resolve(0);

/** How many records lack each needed detail, and any of them (`any`): the Records missing details page's counts. */
async function missingCounts(path: string, at: QueryConstraint, needs: readonly string[]): Promise<{ any: number; each: Record<string, number> }> {
  if (!needs.length) return { any: 0, each: {} };
  const [any, ...each] = await Promise.all([anyMissingCount(path, at, needs), ...needs.map((n) => countWhere(path, at, where('missingDetails', 'array-contains', n)))]);
  return { any, each: Object.fromEntries(needs.map((n, i) => [n, each[i]])) };
}

export const memberMissingCounts = (orgId: string, branchId: string, needs: readonly MemberDetail[]) => missingCounts(`orgs/${orgId}/members`, where('homeBranchId', '==', branchId), needs);
export const employeeMissingCounts = (orgId: string, branchId: string, needs: readonly EmployeeDetail[]) => missingCounts(`orgs/${orgId}/employees`, where('branchId', '==', branchId), needs);

/** How many members of a branch lack any needed detail (the Dashboard's figure: one count, not one per detail). */
export const membersMissingAny = (orgId: string, branchId: string, needs: readonly MemberDetail[]) => anyMissingCount(`orgs/${orgId}/members`, where('homeBranchId', '==', branchId), needs);
/** How many employees of a branch lack any needed detail (the Dashboard's figure). */
export const employeesMissingAny = (orgId: string, branchId: string, needs: readonly EmployeeDetail[]) => anyMissingCount(`orgs/${orgId}/employees`, where('branchId', '==', branchId), needs);

/** Which version of the derived fields a branch's records were filled in with (functions/src/records/details.ts). */
export const FACTS_VERSION = 1;

async function askIndex(orgId: string, branchId: string, who: { members: boolean; staff: boolean }): Promise<boolean> {
  const done = (await getDoc(doc(db(), `orgs/${orgId}/config/detailsIndex`))).data() ?? {};
  const due = (who.members && done.members?.[branchId] !== FACTS_VERSION) || (who.staff && done.employees?.[branchId] !== FACTS_VERSION);
  if (!due) return false;
  const r = await call<{ members: number; employees: number }>('records-index', { orgId, branchId });
  return r.members + r.employees > 0;
}

/** Branches whose older records were filled in (or are being) since the app was opened: asked once, not each visit. */
const indexing = new Map<string, Promise<boolean>>();

/**
 * Fills in the birthday and missing-details fields of a branch's older records, once: what the server did already
 * (config/detailsIndex) is not asked again, nor what this app asked since it was opened (the Dashboard and both pages
 * share the one ask). Resolves to whether anything changed while the caller waited (its lists then read again; a
 * later caller read after the change, so it hears "no"). The morning job fills in the rest
 * (functions/src/records/details.ts `fillInOlderRecords`), so this only spares a visit the wait for it.
 */
export function indexRecords(orgId: string, branchId: string, who: { members: boolean; staff: boolean }): Promise<boolean> {
  if (!who.members && !who.staff) return Promise.resolve(false);
  const key = `${orgId}/${branchId}/${who.members ? 'm' : ''}${who.staff ? 's' : ''}`;
  const asked = indexing.get(key);
  if (asked) return asked;
  const ask = askIndex(orgId, branchId, who);
  indexing.set(key, ask);
  ask.then(
    () => indexing.set(key, Promise.resolve(false)),
    // Asked again on the next visit.
    () => indexing.delete(key),
  );
  return ask;
}
