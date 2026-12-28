import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { initializeApp } from 'firebase/app';
import type { Functions } from 'firebase/functions';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { aggregatedFields, clientQueryShape } from '../../../../functions/test/indexAudit/clientShape';
import { type IndexConfig, missingIndex, type QueryShape } from '../../../../functions/test/indexAudit/rules';

// The index audit for the console's and the member area's own reads (docs/TESTING.md, Index audit). Clients read
// Firestore directly (only the rules stand between), and the emulator serves any query without an index, so a list
// whose index is missing passes every test and fails only on the live site. Here every query the data layer
// (src/data) can make is built with the real web SDK, each filter and order a screen can choose, and checked against
// firebase/firestore.indexes.json with the same rules as the functions' queries (functions/test/indexAudit). Nothing
// is read: the SDK's reads answer empty. A query written somewhere this test doesn't reach fails it too.

const world = vi.hoisted(() => ({
  /** Each query run: its shape's source (the SDK's query object) and where in src/data it was made. */
  ran: [] as unknown[],
  /** Where `query()` was called from (file:line in src/data). */
  sites: new Set<string>(),
}));

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  const empty = { docs: [], empty: true, size: 0, metadata: { fromCache: false, hasPendingWrites: false }, forEach: () => undefined };
  // Titles found, so the reads that follow a title search (copies of those titles) are made too.
  const books = { ...empty, empty: false, size: 1, docs: [{ id: 'b1', data: () => ({ title: 'Malgudi Days', titleNormalized: 'malgudi days', searchTokens: ['malgudi'] }) }] };
  // Someone with roles, so the count of their records that follows (staff without a record) is made too.
  const roles = { ...empty, empty: false, size: 1, docs: [{ id: 'o1', data: () => ({ uid: 'u1', orgId: 'o1', status: 'ACTIVE', roles: [], branchIds: ['*'] }) }] };
  const answer = (q: unknown) => {
    world.ran.push(q);
    const { collection } = clientQueryShape(q);
    return collection === 'books' ? books : collection === 'memberships' ? roles : empty;
  };
  return {
    ...actual,
    query: (...args: Parameters<typeof actual.query>) => {
      const frame = (new Error().stack ?? '').split('\n').find((l) => l.includes('/src/data/'));
      const site = frame && /\/src\/data\/([\w.]+):(\d+)/.exec(frame);
      if (site) world.sites.add(`${site[1]}:${site[2]}`);
      return actual.query(...args);
    },
    getDocs: async (q: unknown) => answer(q),
    getDocsFromServer: async (q: unknown) => answer(q),
    getCountFromServer: async (q: unknown) => {
      world.ran.push(q);
      return { data: () => ({ count: 0 }) };
    },
    onSnapshot: (q: unknown) => {
      world.ran.push(q);
      return () => undefined;
    },
    getDoc: async () => ({ exists: () => false, data: () => undefined, get: () => undefined, id: 'none' }),
  };
});

const { getFirestore } = await import('firebase/firestore');
/** The SDK as it is, for building queries outside the data layer. */
const actualFirestore = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');
const { setServices } = await import('../data/services');
const data = {
  attendance: await import('../data/attendance'),
  billing: await import('../data/billing'),
  bulkBooks: await import('../data/bulkBooks'),
  catalogue: await import('../data/catalogue'),
  circulation: await import('../data/circulation'),
  hiring: await import('../data/hiring'),
  headcount: await import('../data/headcount'),
  hr: await import('../data/hr'),
  hrDocuments: await import('../data/hrDocuments'),
  inventory: await import('../data/inventory'),
  leave: await import('../data/leave'),
  members: await import('../data/members'),
  notifications: await import('../data/notifications'),
  offers: await import('../data/offers'),
  org: await import('../data/org'),
  payroll: await import('../data/payroll'),
  records: await import('../data/records'),
  resignations: await import('../data/resignations'),
  setupCounts: await import('../data/setupCounts'),
};

const DATA_DIR = resolve(import.meta.dirname, '../data');
const INDEXES = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../firebase/firestore.indexes.json'), 'utf8')) as IndexConfig;

const O = 'o1';
const B = 'b1';
/** Staff who see every branch, and staff who see some. */
const SCOPES = ['ALL', ['b1', 'b2']] as const;
const YEAR = '2026';
const MONTH = '2026-12';

/** Every read the screens make, with each choice of filter and order they offer. */
async function everyRead() {
  const {
    attendance,
    billing,
    bulkBooks,
    catalogue,
    circulation,
    headcount,
    hiring,
    hr,
    hrDocuments,
    inventory,
    leave,
    members,
    notifications,
    offers,
    org,
    payroll,
    records,
    resignations,
    setupCounts,
  } = data;
  const own = { ownUid: 'u1' };
  for (const scope of SCOPES) {
    const staff = { scope: [...scope] as string[] | 'ALL' };
    // People: attendance, leave, payroll, documents, letters.
    await attendance.dayRecords(O, '2026-12-18', [...scope] as string[] | 'ALL');
    await attendance.employeeMonth(O, 'e1', MONTH, staff);
    await attendance.pendingCorrections(O, staff.scope);
    // People → Overview: joiners and leavers by month (D147).
    await headcount.headcountDocs(O, staff.scope);
    await attendance.monthSummaries(O, MONTH, staff.scope);
    // 2026-12-19: field days from today on and the changes beyond the limits (docs/HRMS.md §8).
    await attendance.listFieldDays(O, '2026-12-18', staff.scope);
    await attendance.openExceptions(O, staff.scope);
    // 2026-12-19: calendar requests, short leave and comp-off waiting, comp-off days with their expiry (D61–D63).
    await attendance.pendingCalendarRequests(O, staff.scope);
    await leave.pendingShortLeaves(O, staff.scope);
    for (const status of ['PENDING', 'APPROVED'] as const) await leave.compOffsIn(O, status, staff.scope);
    // 2026-12-20: approved short leave HR may cancel, and the dashboard's counts of what waits (docs/HRMS.md §9).
    await leave.approvedShortLeaves(O, staff.scope, '2026-12-01');
    for (const kind of ['shortLeaves', 'compOffs'] as const) await leave.waitingCount(O, kind, staff.scope, 'u1');
    await attendance.waitingCalendarCount(O, 'u1');
    await leave.balancesFor(O, YEAR, staff.scope);
    await leave.employeeRequests(O, 'e1', YEAR, staff);
    await leave.pendingLeave(O, staff.scope);
    await leave.approvedLeaveIn(O, MONTH, staff.scope);
    await leave.ledgerFor(O, 'e1', YEAR, staff);
    await payroll.salaryHistory(O, 'e1', staff);
    await payroll.submittedRuns(O, staff.scope);
    await payroll.employeePayslips(O, 'e1', staff);
    await payroll.approvedRuns(O, staff.scope);
    await hrDocuments.documentQueueCounts(O, staff.scope);
    await hrDocuments.documentQueue(O, staff.scope, [{ id: 't1', reminderDays: 45 } as never]);
    await hrDocuments.pendingDocuments(O, staff.scope);
    await offers.listOffers(O, staff.scope);
    hr.forgetEmployees();
    await hr.listEmployees(O, staff.scope);
    // 2026-12-24: the People list as LITMUS: each "Show" stage with each filter, a branch or head office, and the counts.
    for (const stage of hr.STAGES) {
      for (const branch of ['', 'b1', 'HO']) {
        const base = { stage, branch, designationId: '', employmentType: '', departmentId: '' };
        await hr.peoplePage(O, staff.scope, base);
        await hr.peoplePage(O, staff.scope, { ...base, designationId: 'd1', employmentType: 'CONTRACT', departmentId: 'dp1' });
        await hr.peoplePage(O, staff.scope, { ...base, designationId: 'd1' });
        await hr.peoplePage(O, staff.scope, { ...base, employmentType: 'FULL_TIME' });
        await hr.peoplePage(O, staff.scope, { ...base, departmentId: 'dp1' });
      }
    }
    await hr.stageCounts(O, staff.scope, '');
    await hr.stageCounts(O, staff.scope, 'b1');
    // A viewer of more than 15 branches has each status counted on its own.
    const sixteen = Array.from({ length: 16 }, (_, i) => `b${i}`);
    await hr.stageCounts(O, sixteen, '');
    await hr.staffWithoutRecord(O);
    // 2026-12-18: resignations at the branches, job openings (docs/HRMS.md §16, docs/HIRING.md).
    await resignations.resignationsIn(O, staff.scope);
    await hiring.listOpenings(O, staff.scope);
    // Members, money, lending, the audit trail.
    await billing.memberSubscriptions(O, 'm1', staff.scope);
    await billing.memberPayments(O, 'm1', staff.scope);
    await billing.memberAdjustments(O, 'm1', staff.scope);
    await billing.pendingAdjustments(O, staff.scope);
    for (const active of [true, false]) await circulation.memberLoans(O, 'm1', staff.scope, active);
    await circulation.memberReservations(O, 'm1', staff.scope);
    await circulation.memberHolds(O, 'm1', staff.scope);
    for (const canDeposits of [true, false]) await circulation.branchCounts(O, B, canDeposits, staff.scope);
    // 2026-12-22: how long the oldest waits, so a menu count turns amber or red (D94).
    await circulation.oldestPendingDeposit(O, staff.scope);
    await hrDocuments.documentQueueSince(O, staff.scope);
    await org.listStaff(O, staff.scope);
    await org.listAudit(O, staff.scope);
    await org.listAudit(O, staff.scope, undefined, { entityId: 'x1' });
    await org.memberAudit(O, 'm1', staff.scope);
  }
  // One's own records.
  await attendance.employeeMonth(O, '', MONTH, own);
  await attendance.myDay(O, 'u1', '2026-12-18');
  await attendance.myCorrections(O, 'u1');
  await attendance.myCorrectionCount(O, 'u1', MONTH);
  await leave.myRequests(O, 'u1', YEAR);
  await leave.myLedger(O, 'u1', YEAR);
  await leave.myShortLeaves(O, 'u1');
  await leave.myCompOffs(O, 'u1');
  // 2026-12-18: one's own resignations, those of the people who report to one, and the interviews one is chosen for.
  await resignations.myResignations(O, 'u1');
  await resignations.teamResignations(O, 'u1');
  await hiring.myInterviews(O, 'u1');
  // An opening's applications and an application's interviews, asked at its branch.
  await hiring.applicationsFor(O, { id: 'jo1', branchId: B });
  await hiring.interviewsFor(O, { id: 'ja1', branchId: B });
  await payroll.salaryHistory(O, '', own);
  await payroll.employeePayslips(O, '', own);
  await hrDocuments.employeeDocuments(O, 'e1');
  await hrDocuments.employeeDocuments(O, 'e1', 'u1');
  hr.forgetMyEmployee();
  await hr.myEmployee(O, 'u1');
  data.notifications.watchNotifications(
    'u1',
    () => undefined,
    () => undefined,
  );
  void notifications;
  // Organization and HR set-up.
  await attendance.listHolidays(O, YEAR);
  await attendance.branchCalendar(O, B, YEAR);
  await attendance.calendarRequests(O, B, YEAR);
  await payroll.runPayslips(O, MONTH, B);
  await hr.listHistory(O, 'e1');
  await hr.listDesignations(O);
  await offers.listEmployeeOffers(O, 'e1', B);
  await offers.myOffers(O, 'u1');
  await org.listAllOrgs();
  await org.listBranches(O);
  await org.listDepartments(O);
  await setupCounts.hasHolidays(O, YEAR);
  await setupCounts.draftTemplateCount(O);
  await setupCounts.payrollOnBuiltInValues(O);
  // The catalogue: every combination of the search's filters, one word and several.
  for (const kind of ['authors', 'publishers', 'categories'] as const) await catalogue.listRefs(kind);
  await catalogue.bookByIsbn('9780143039655');
  await bulkBooks.catalogueByIsbn('9780143039655');
  for (const q of ['', 'malgudi', 'malgudi days']) {
    for (const age of ['', 'TEENS'] as const) {
      for (const status of ['', 'ACTIVE'] as const) await catalogue.searchBooks(q, age, undefined, status);
    }
  }
  await catalogue.catalogueCounts(MONTH);
  // Members at a branch, and at every branch ("All branches", D181): every filter of the list and its counts.
  for (const at of [B, null]) {
    await members.searchMembers(O, at, 'Asha Rao');
    for (const status of ['', 'ACTIVE'] as const) {
      for (const audience of ['', 'ADULTS'] as const) {
        for (const renewal of ['', 'ACTIVE', 'DUE', 'EXPIRED', 'NONE'] as const) await members.listMembers(O, at, { status, audience, renewal });
      }
    }
    await members.memberCounts(O, at);
  }
  await members.renewalsDueCount(O, B);
  await members.wardsOf(O, B, 'm1');
  await members.memberNotes(O, 'm1');
  // Birthdays and records missing details at a branch (each range, any detail and one).
  for (const range of ['today', 'week', 'month'] as const) {
    await records.memberBirthdays(O, B, range);
    await records.staffBirthdays(O, B, range);
  }
  await records.birthdayCounts(O, B, { members: true, staff: true });
  await records.membersMissing(O, B, ['phone', 'dob']);
  await records.membersMissing(O, B, ['phone', 'dob'], 'dob');
  await records.employeesMissing(O, B, ['phone', 'bank']);
  await records.employeesMissing(O, B, ['phone', 'bank'], 'bank');
  await records.memberMissingCounts(O, B, ['phone', 'dob']);
  await records.employeeMissingCounts(O, B, ['phone', 'bank']);
  // Money at a branch.
  await billing.listPlans(O);
  for (const view of ['RECEIVED', 'ATTENTION', 'REFUNDS'] as const) await billing.branchPaymentsPage(O, B, view);
  await billing.waitingRefunds(O, B);
  await billing.ledger(O, 'm1');
  // Copies and shelves.
  for (const status of ['', 'AVAILABLE'] as const) await inventory.listCopies(O, B, status);
  await inventory.copiesOfBook(O, B, 'b1');
  await inventory.searchCopiesByTitle(O, B, 'malgudi');
  await inventory.unshelvedCopies(O, B);
  await inventory.unshelvedCount(O, B);
  await inventory.findCopy(O, B, 'C-0001');
  await inventory.getCopies(O, ['c1', 'c2']);
  await inventory.getCopies(O, ['c1', 'c2'], B);
  await inventory.copyCount(O, B, 'UNDER_INSPECTION');
  await inventory.copyEvents(O, 'c1');
  await inventory.copiesReceivedBetween(O, B, '2026-12-01', '2026-12-18');
  await inventory.listLocations(O, B);
  // The desk's queues.
  // At a branch, and at every branch ("All branches", D181).
  for (const at of [B, null]) {
    for (const status of ['WAITING', 'ALLOCATED'] as const) await circulation.branchReservations(O, at, status);
    for (const direction of ['out', 'in'] as const) await circulation.listTransfers(O, at, direction);
  }
}

/** Where src/data calls `query(` (comments left out): each must be reached by everyRead. */
function querySites(): string[] {
  const sites: string[] = [];
  for (const file of readdirSync(DATA_DIR).filter((f) => f.endsWith('.ts'))) {
    readFileSync(resolve(DATA_DIR, file), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, '');
        if (/(?:^|[^\w.])query\(/.test(code) && !/^\s*\*/.test(line)) sites.push(`${file}:${i + 1}`);
      });
  }
  return sites.sort();
}

let shapes: QueryShape[] = [];

beforeAll(async () => {
  setServices({ db: getFirestore(initializeApp({ projectId: 'demo-index-audit', apiKey: 'test', appId: 'test' }, 'index-audit')), fns: {} as Functions });
  await everyRead();
  shapes = world.ran.map((q) => clientQueryShape(q));
});

describe('the indexes the console and the member area need', () => {
  it('reaches every query the data layer writes', () => {
    expect(querySites().length).toBeGreaterThan(40);
    expect(querySites().filter((site) => !world.sites.has(site))).toEqual([]);
  });

  it('finds an index in firebase/firestore.indexes.json for every one of them', () => {
    expect(shapes.length).toBeGreaterThan(100);
    const missing = [...new Set(shapes.map((s) => missingIndex(s, INDEXES) && `${s.collection}: ${missingIndex(s, INDEXES)}`).filter(Boolean))];
    expect(missing).toEqual([]);
  });

  it('would catch a list whose index is missing', () => {
    const without = { ...INDEXES, indexes: INDEXES.indexes.filter((i) => !(i.collectionGroup === 'members' && i.fields.some((f) => f.fieldPath === 'renewalDueAt'))) };
    expect(shapes.some((s) => missingIndex(s, without))).toBe(true);
  });

  it('reads what a sum or an average adds up, so one over a filtered list is caught too', () => {
    const { average, collection, count, getFirestore: firestore, query, sum, where } = actualFirestore;
    const spec = { n: count(), paid: sum('amountPaise'), days: average('days') };
    expect(aggregatedFields(spec)).toEqual(['amountPaise', 'days']);
    const db = firestore(initializeApp({ projectId: 'demo-index-audit', apiKey: 'test', appId: 'test' }, 'index-audit-sums'));
    const filtered = clientQueryShape(query(collection(db, 'payments'), where('branchId', '==', 'b1')), aggregatedFields(spec));
    expect(filtered.sums).toEqual(['amountPaise', 'days']);
    expect(missingIndex(filtered, INDEXES)).toMatch(/sum or average of amountPaise, days/);
  });
});
