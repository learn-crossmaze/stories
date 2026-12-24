import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, limit, orderBy, query, setDoc, updateDoc, where } from 'firebase/firestore';

// Claims shape: { v, sa, o: { orgId: { r: [roleCodes], b: [branchIds] | ['*'], p: 'permission codes' } } } — docs/RBAC.md §4.
// Tests give role codes (and optionally extra permissions `x`, as from a role of one's own); `p` is worked out as the
// claims sync does it (organization-wide permissions only with all branches).
const CORP = 'org-corp';
const FRAN = 'org-fran';
const FRAN2 = 'org-fran2';
const RBAC = JSON.parse(readFileSync('firebase/rules-src/permissions.json', 'utf8'));
const CODES = JSON.parse(readFileSync('firebase/rules-src/permission-codes.json', 'utf8'));
const permsFor = ({ r = [], b = [], x = [] }) => {
  const held = Object.entries(RBAC.permissions)
    .filter(([, roles]) => roles.some((c) => r.includes(c)))
    .map(([p]) => p);
  return [...new Set([...held, ...x])]
    .filter((p) => b.includes('*') || !RBAC.orgWide.list.includes(p))
    .map((p) => CODES[p])
    .sort()
    .join('');
};
const claims = (o = {}, sa = false) => ({
  v: 1,
  sa,
  o: Object.fromEntries(Object.entries(o).map(([id, c]) => [id, { r: c.r ?? [], b: c.b ?? [], p: permsFor(c) }])),
});

let env;
const as = (uid, token) => env.authenticatedContext(uid, token).firestore();

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-storymaze',
    firestore: { rules: readFileSync('firebase/firestore.rules', 'utf8') },
  });
});

afterAll(async () => env?.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (path, data) => setDoc(doc(db, path), data);
    await put('users/alice', { displayName: 'Alice' });
    await put(`users/alice/memberships/${CORP}`, { orgId: CORP, roles: ['LIBRARIAN'], branchIds: ['cen'], status: 'ACTIVE' });
    await put(`users/bob/memberships/${CORP}`, { orgId: CORP, roles: ['EMPLOYEE'], branchIds: ['nth'], status: 'ACTIVE' });
    await put(`users/fred/memberships/${FRAN}`, { orgId: FRAN, roles: ['BRANCH_OWNER'], branchIds: ['*'], status: 'ACTIVE' });
    for (const o of [CORP, FRAN, FRAN2]) await put(`orgs/${o}`, { name: o });
    await put(`orgs/${CORP}/branches/cen`, { name: 'Central', status: 'ACTIVE' });
    await put(`orgs/${CORP}/branches/nth`, { name: 'North', status: 'ACTIVE' });
    await put(`orgs/${FRAN}/branches/fr1`, { name: 'Franchise 1', status: 'ACTIVE' });
    await put(`orgs/${FRAN2}/branches/fr2`, { name: 'Franchise 2', status: 'ACTIVE' });
    await put(`orgs/${FRAN2}/departments/d1`, { name: 'Ops' });
    await put(`orgs/${CORP}/auditLogs/a-cen`, { action: 'x', branchId: 'cen' });
    await put(`orgs/${CORP}/auditLogs/a-nth`, { action: 'x', branchId: 'nth' });
    await put(`orgs/${CORP}/auditLogs/a-org`, { action: 'x', branchId: null });
    await put(`orgs/${FRAN}/auditLogs/f1`, { action: 'x', branchId: 'fr1' });
    // Audit details (core/audit.ts decides `need`): pay, a member's details, an employee's contact details, a bank
    // account, a setting; one at another branch, one at head office, one whose need names no permission.
    const details = (branchId, need, after) => ({ branchId, need, before: null, after });
    await put(`orgs/${CORP}/auditDetails/salary-cen`, details('cen', 'salary.view', { effectiveFrom: '2026-10', monthlyGross: 30000 }));
    await put(`orgs/${CORP}/auditDetails/salary-ho`, details(null, 'salary.view', { effectiveFrom: '2026-10', monthlyGross: 90000 }));
    await put(`orgs/${CORP}/auditDetails/member-cen`, details('cen', 'members.view', { fullName: 'Asha', phone: '+919800000001' }));
    await put(`orgs/${CORP}/auditDetails/member-nth`, details('nth', 'members.view', { fullName: 'Ravi', phone: '+919800000002' }));
    await put(`orgs/${CORP}/auditDetails/contact-cen`, details('cen', 'employees.view', { phone: '+919800000003', email: 'alice@stories.test' }));
    await put(`orgs/${CORP}/auditDetails/bank-cen`, details('cen', 'employees.bank', { bankName: 'Canara', ifsc: 'CNRB0000001', last4: '7890' }));
    await put(`orgs/${CORP}/auditDetails/setting-cen`, details('cen', null, { enabled: true }));
    await put(`orgs/${CORP}/auditDetails/odd-cen`, details('cen', 'no.suchPermission', { x: 1 }));
    await put(`orgs/${FRAN}/auditDetails/member-fr1`, details('fr1', 'members.view', { fullName: 'Fatima' }));
    // Phase 1 library data
    await put('books/b1', { title: 'Treasure Island', status: 'ACTIVE' });
    await put('isbnIndex/9780306406157', { bookId: 'b1' });
    await put(`orgs/${CORP}/copies/c-cen`, { code: 'COPY-1', currentBranchId: 'cen', owningBranchId: 'cen', status: 'AVAILABLE' });
    await put(`orgs/${CORP}/copies/c-nth`, { code: 'COPY-2', currentBranchId: 'nth', owningBranchId: 'nth', status: 'AVAILABLE' });
    await put(`orgs/${CORP}/copies/c-moved`, { code: 'COPY-3', currentBranchId: 'nth', owningBranchId: 'cen', status: 'AVAILABLE' });
    await put(`orgs/${CORP}/copies/c-cen/events/e1`, { type: 'ACQUIRED' });
    await put(`orgs/${CORP}/members/m-cen`, { fullName: 'Asha', homeBranchId: 'cen' });
    await put(`orgs/${CORP}/members/m-nth`, { fullName: 'Ravi', homeBranchId: 'nth' });
    await put(`orgs/${FRAN}/members/m-fr`, { fullName: 'Fatima', homeBranchId: 'fr1' });
    await put(`orgs/${CORP}/loans/l-cen`, { memberId: 'm-cen', branchId: 'cen', status: 'ACTIVE' });
    await put(`orgs/${CORP}/depositAccounts/m-cen`, { branchId: 'cen', balanceMinor: 100000 });
    await put(`orgs/${CORP}/depositAccounts/m-cen/transactions/t1`, { branchId: 'cen', deltaMinor: 100000 });
    await put(`orgs/${CORP}/payments/p1`, { branchId: 'cen', amountMinor: 130000 });
    await put(`orgs/${CORP}/transfers/t1`, { fromBranchId: 'cen', toBranchId: 'nth', status: 'IN_TRANSIT' });
    await put(`orgs/${CORP}/plans/plan1`, { name: 'Monthly', status: 'ACTIVE' });
    await put('config/numbering', { book: 'B{YY}-{SEQ:5}' });
    await put(`orgs/${CORP}/config/modules`, { states: { deliveries: 'OFF' }, branches: { nth: { deliveries: 'ON' } } });
    await put('config/modules', { website: 'OFF' });
    await put(`orgs/${CORP}/branches/cen/private/razorpay`, { keySecret: 's', webhookSecret: 'w' });
    await put(`orgs/${CORP}/paymentRequests/plink_1`, { branchId: 'cen', status: 'OPEN' });
    await put(`orgs/${CORP}/paymentRequests/plink_2`, { branchId: 'nth', status: 'OPEN' });
    await put(`orgs/${CORP}/refundRequests/rr-cen`, { branchId: 'cen', status: 'REQUESTED', amountMinor: 80000 });
    await put(`orgs/${CORP}/refundRequests/rr-nth`, { branchId: 'nth', status: 'REQUESTED', amountMinor: 90000 });
    await put(`orgs/${CORP}/employeeIds/EMP-0001`, { uid: 'alice' });
    await put(`orgs/${CORP}/counters/members`, { next: 2 });
    // HRMS
    await put(`orgs/${CORP}/employees/e-cen`, { code: 'EMP-0001', uid: 'alice', fullName: 'Alice', branchId: 'cen', status: 'ACTIVE' });
    await put(`orgs/${CORP}/employees/e-nth`, { code: 'EMP-0002', uid: 'bob', fullName: 'Bob', branchId: 'nth', status: 'ACTIVE' });
    await put(`orgs/${CORP}/employees/e-ho`, { code: 'EMP-0003', uid: null, fullName: 'Hari', branchId: null, status: 'ACTIVE' });
    await put(`orgs/${CORP}/employees/e-cen/history/h1`, { type: 'CREATED' });
    await put(`orgs/${CORP}/employees/e-cen/private/profile`, { panLast4: '234F', bank: { last4: '7890' } });
    await put(`orgs/${CORP}/employees/e-cen/private/ids`, { pan: 'ABCDE1234F', uan: '100200300400' });
    await put(`orgs/${CORP}/employees/e-cen/private/bank`, { accountNumber: '001234567890' });
    await put(`orgs/${CORP}/employees/e-cen/private/aadhaar`, { number: '234123412346' });
    await put(`orgs/${CORP}/members/m-cen/private/aadhaar`, { number: '234123412346' });
    await put(`orgs/${CORP}/members/m-cen/notes/n1`, { text: 'Prefers large print', authorUid: 'alice', branchId: 'cen' });
    await put(`orgs/${CORP}/members/m-nth/notes/n2`, { text: 'Called about a lost book', authorUid: 'bob', branchId: 'nth' });
    await put(`orgs/${CORP}/aadhaarIndex/abc`, { memberId: 'm-cen' });
    await put(`orgs/${CORP}/branches/cen/private/whatsapp`, { accessToken: 'EAAG-secret' });
    await put(`orgs/${CORP}/branches/cen/whatsappTemplates/member_welcome`, { body: 'Hello' });
    await put(`orgs/${CORP}/whatsappOutbox/w1`, { branchId: 'cen', event: 'member_welcome', memberId: 'm-cen' });
    await put(`orgs/${CORP}/employees/e-nth/private/profile`, { pan: 'ZZZZZ9999Z' });
    await put(`orgs/${CORP}/designations/d1`, { name: 'Librarian', status: 'ACTIVE' });
    await put(`orgs/${CORP}/employees/e-cen/documents/doc1`, { orgId: CORP, branchId: 'cen', employeeUid: 'alice', status: 'VERIFIED', typeName: 'PAN card' });
    await put(`orgs/${CORP}/employees/e-nth/documents/doc2`, { orgId: CORP, branchId: 'nth', employeeUid: 'bob', status: 'PENDING', typeName: 'Aadhaar card' });
    await put(`orgs/${CORP}/documentTypes/medical`, { name: 'Medical certificate', status: 'ACTIVE' });
    await put(`orgs/${CORP}/attendance/e-cen_2026-09-01`, { branchId: 'cen', employeeUid: 'alice', date: '2026-09-01', month: '2026-09', status: 'PRESENT' });
    await put(`orgs/${CORP}/attendance/e-nth_2026-09-01`, { branchId: 'nth', employeeUid: 'bob', date: '2026-09-01', month: '2026-09', status: 'ABSENT' });
    await put(`orgs/${CORP}/attendanceCorrections/e-nth_2026-09-01`, { branchId: 'nth', employeeUid: 'bob', status: 'PENDING' });
    await put(`orgs/${CORP}/attendanceSummaries/e-cen_2026-09`, { branchId: 'cen', employeeUid: 'alice', month: '2026-09', payableDays: 30 });
    await put(`orgs/${CORP}/shifts/morning`, { name: 'Morning', status: 'ACTIVE' });
    // 2026-12-19: field days, counts of hand-made changes, changes beyond the limits, kiosks and their PINs.
    await put(`orgs/${CORP}/fieldDays/e-cen_2026-09-02`, { branchId: 'cen', employeeUid: 'alice', date: '2026-09-02', kind: 'FIELD' });
    await put(`orgs/${CORP}/fieldDays/e-nth_2026-09-02`, { branchId: 'nth', employeeUid: 'bob', date: '2026-09-02', kind: 'BRANCH', atBranchId: 'cen' });
    await put(`orgs/${CORP}/attendanceChanges/e-cen_2026-09`, { branchId: 'cen', employeeUid: 'alice', month: '2026-09', asked: 1, edits: 0 });
    await put(`orgs/${CORP}/attendanceExceptions/x1`, { branchId: 'cen', employeeUid: 'alice', status: 'OPEN', month: '2026-09' });
    await put(`orgs/${CORP}/kiosks/k1`, { branchId: 'cen', status: 'ACTIVE', token: 'v1:sealed' });
    await put(`orgs/${CORP}/kioskPins/e-cen`, { employeeUid: 'alice', digest: 'abc' });
    await put(`orgs/${CORP}/holidays/2026-10-02`, { name: 'Gandhi Jayanti', branchIds: [] });
    await put(`orgs/${CORP}/leaveRequests/lv1`, { branchId: 'cen', employeeUid: 'alice', status: 'PENDING', year: '2026', dates: ['2026-10-05'] });
    await put(`orgs/${CORP}/leaveRequests/lv2`, { branchId: 'nth', employeeUid: 'bob', status: 'APPROVED', year: '2026', dates: ['2026-10-06'] });
    await put(`orgs/${CORP}/leaveBalances/e-cen_2026`, { branchId: 'cen', employeeUid: 'alice', year: '2026', types: { casual: { credited: 9 } } });
    // 2026-12-19: leave policies, short leave, comp-off and a branch's own calendar (docs/HRMS.md §8, §9; D60–D63).
    await put(`orgs/${CORP}/leavePolicies/standard`, { name: 'Standard', status: 'ACTIVE', versions: [] });
    await put(`orgs/${CORP}/shortLeaves/s1`, { branchId: 'cen', employeeUid: 'alice', status: 'PENDING', date: '2026-10-07', month: '2026-10' });
    await put(`orgs/${CORP}/shortLeaves/s2`, { branchId: 'nth', employeeUid: 'bob', status: 'PENDING', date: '2026-10-07', month: '2026-10' });
    await put(`orgs/${CORP}/compOffs/e-cen_2026-10-04`, { branchId: 'cen', employeeUid: 'alice', status: 'PENDING', date: '2026-10-04', expiresOn: '2026-11-03' });
    await put(`orgs/${CORP}/compOffs/e-nth_2026-10-04`, { branchId: 'nth', employeeUid: 'bob', status: 'APPROVED', date: '2026-10-04', expiresOn: '2026-11-03' });
    await put(`orgs/${CORP}/calendarRequests/c1`, { branchId: 'nth', requestedBy: 'bob', status: 'PENDING', date: '2026-11-02', year: '2026' });
    await put(`orgs/${CORP}/branchCalendar/nth_2026-11-09`, { branchId: 'nth', date: '2026-11-09', year: '2026', kind: 'HOLIDAY' });
    await put(`orgs/${CORP}/leaveLedger/l1`, { branchId: 'nth', employeeUid: 'bob', year: '2026', typeId: 'casual', days: 1 });
    await put(`orgs/${CORP}/leaveTypes/casual`, { name: 'Casual leave', status: 'ACTIVE' });
    await put(`orgs/${CORP}/payrollSettings/2026-04`, { effectiveFrom: '2026-04' });
    await put('users/alice/notifications/n1', { orgId: CORP, kind: 'leave.approved', title: 'Casual leave approved', read: false });
    await put(`orgs/${CORP}/salaries/e-cen_2026-04`, { branchId: 'cen', employeeUid: 'alice', effectiveFrom: '2026-04', monthlyGross: 30000 });
    await put(`orgs/${CORP}/salaries/e-nth_2026-04`, { branchId: 'nth', employeeUid: 'bob', effectiveFrom: '2026-04', monthlyGross: 40000 });
    await put(`orgs/${CORP}/payrollInputs/e-cen_2026-09`, { branchId: 'cen', employeeUid: 'alice', month: '2026-09', tds: 100 });
    await put(`orgs/${CORP}/payrollRuns/2026-09_cen`, { branchId: 'cen', month: '2026-09', status: 'DRAFT' });
    await put(`orgs/${CORP}/payslips/e-cen_2026-09`, { branchId: 'cen', employeeUid: 'alice', month: '2026-09', published: true, net: 28000 });
    await put(`orgs/${CORP}/payslips/e-cen_2026-10`, { branchId: 'cen', employeeUid: 'alice', month: '2026-10', published: false, net: 28000 });
    // 2026-12-24: the deduction at exit, the headcount summaries and joining links (docs/HRMS.md §16, §18, §19; D144–D147).
    await put(`orgs/${CORP}/exitDeductions/e-cen`, { branchId: 'cen', employeeId: 'e-cen', amount: 4500, kind: 'NOTICE_SHORTFALL' });
    await put(`orgs/${CORP}/headcount/cen`, { branchId: 'cen', months: { '2026-12': { joined: 1, left: 0 } } });
    await put(`orgs/${CORP}/headcount/head-office`, { branchId: null, months: { '2026-12': { joined: 1, left: 0 } } });
    await put(`orgs/${CORP}/joiningLinks/j1`, { branchId: 'cen', employeeId: 'e-cen', status: 'SENT' });
    await put(`orgs/${CORP}/letterTemplates/t1`, { kind: 'OFFER', branchId: null, status: 'PUBLISHED', name: 'Offer', subject: 's', body: 'b' });
    await put(`orgs/${CORP}/offerLetters/o-cen`, { branchId: 'cen', employeeId: 'e-cen', employeeUid: 'alice', status: 'RELEASED', annualCtc: 264000 });
    await put(`orgs/${CORP}/offerLetters/o-nth`, { branchId: 'nth', employeeId: 'e-nth', employeeUid: 'bob', status: 'RELEASED', annualCtc: 264000 });
    await put(`orgs/${CORP}/offerLetters/o-ho`, { branchId: null, employeeId: 'e-ho', employeeUid: 'hana', status: 'RELEASED', annualCtc: 900000 });
    // 2026-12-18: reporting lines, resignations and hiring (docs/HRMS.md §15–16, docs/HIRING.md; D64–D66).
    await put(`orgs/${CORP}/leaveRequests/lv3`, { branchId: 'nth', employeeUid: 'bob', status: 'PENDING', year: '2026', dates: ['2026-10-08'], line: { managerUid: 'mona', managerId: 'e-mona' } });
    await put(`orgs/${CORP}/resignations/r-cen`, { branchId: 'cen', employeeUid: 'alice', managerUid: 'mona', status: 'SUBMITTED', createdAt: 1 });
    await put(`orgs/${CORP}/resignations/r-nth`, { branchId: 'nth', employeeUid: 'bob', managerUid: null, status: 'SUBMITTED', createdAt: 1 });
    await put(`orgs/${CORP}/jobOpenings/jo-cen`, { branchId: 'cen', title: 'Librarian', status: 'OPEN', createdAt: 1 });
    await put(`orgs/${CORP}/jobOpenings/jo-nth`, { branchId: 'nth', title: 'Desk assistant', status: 'OPEN', createdAt: 1 });
    await put(`orgs/${CORP}/jobApplications/ja-cen`, { branchId: 'cen', openingId: 'jo-cen', stage: 'INTERVIEW_BOOKED', interviewerUids: ['bob'], createdAt: 1 });
    await put(`orgs/${CORP}/jobApplications/ja-nth`, { branchId: 'nth', openingId: 'jo-nth', stage: 'NEW', interviewerUids: [], createdAt: 1 });
    await put(`orgs/${CORP}/interviews/iv-cen`, { branchId: 'cen', applicationId: 'ja-cen', status: 'BOOKED', interviewerUids: ['bob'], at: 1 });
    // 2026-12-20: an interview cancelled before it was held; Carol interviewed for it, and for nothing else.
    await put(`orgs/${CORP}/interviews/iv-cen-off`, { branchId: 'cen', applicationId: 'ja-cen', status: 'CANCELLED', interviewerUids: ['bob', 'carol'], at: 2 });
    await put(`orgs/${CORP}/jobApplicationKeys/jo-cen_p_9876543210`, { applicationId: 'ja-cen', openingId: 'jo-cen' });
  });
});

describe('users', () => {
  it('owner can read own profile and memberships', async () => {
    const db = as('alice', claims());
    await assertSucceeds(getDoc(doc(db, 'users/alice')));
    await assertSucceeds(getDoc(doc(db, `users/alice/memberships/${CORP}`)));
  });

  it("another user cannot read someone else's profile", async () => {
    const db = as('bob', claims());
    await assertFails(getDoc(doc(db, 'users/alice')));
    await assertFails(getDoc(doc(db, `users/alice/memberships/${CORP}`)));
  });

  it('signed-out clients cannot read profiles', async () => {
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'users/alice')));
  });

  it('clients cannot write profiles or grant themselves roles', async () => {
    const db = as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));
    await assertFails(setDoc(doc(db, 'users/alice'), { displayName: 'X', platformRoles: ['SUPER_ADMIN'] }));
    await assertFails(setDoc(doc(db, `users/alice/memberships/${CORP}`), { roles: ['BRANCH_OWNER'] }));
  });
});

describe('the second sign-in step (docs/RBAC.md §4.2)', () => {
  // A token as Firebase issues it: auth_time is the sign-in (seconds); s2/s2at as the claims sync writes them.
  const SIGNED_IN = 1_900_000_000;
  const step = (s2at) => ({ auth_time: SIGNED_IN, s2: true, ...(s2at ? { s2at } : {}) });
  const owner = (s2at) => as('fred', { ...claims({ [FRAN]: { r: ['OWN'], b: ['*'] } }), ...step(s2at) });
  const admin = (s2at) => as('sam', { ...claims({}, true), ...step(s2at) });

  it('refuses every read but the profile until this sign-in has passed the step', async () => {
    for (const db of [owner([]), owner([SIGNED_IN - 60])]) {
      await assertSucceeds(getDoc(doc(db, 'users/fred')));
      await assertFails(getDoc(doc(db, `users/fred/memberships/${FRAN}`)));
      await assertFails(getDocs(collection(db, 'users/fred/notifications')));
      await assertFails(getDoc(doc(db, `orgs/${FRAN}`)));
      await assertFails(getDocs(collection(db, `orgs/${FRAN}/branches`)));
      await assertFails(getDoc(doc(db, 'books/b1')));
      await assertFails(getDoc(doc(db, 'config/numbering')));
    }
    await assertFails(getDocs(collection(admin([]), 'orgs')));
    await assertFails(getDoc(doc(admin(), `orgs/${CORP}`)));
  });

  it('lets the sign-in in once it is among those that passed', async () => {
    const db = owner([SIGNED_IN - 60, SIGNED_IN]);
    await assertSucceeds(getDoc(doc(db, `users/fred/memberships/${FRAN}`)));
    await assertSucceeds(getDocs(collection(db, `orgs/${FRAN}/branches`)));
    await assertSucceeds(getDoc(doc(db, 'config/numbering')));
    await assertFails(getDoc(doc(db, `orgs/${FRAN2}`)));
    await assertSucceeds(getDocs(collection(admin([SIGNED_IN]), 'orgs')));
  });

  // Employee documents have their own helper (seesDocuments); an all-branches owner holds both permissions it accepts.
  it('keeps employee documents closed to an all-branches owner until the sign-in has passed', async () => {
    const corpOwner = (s2at) => as('olga', { ...claims({ [CORP]: { r: ['OWN'], b: ['*'] } }), ...step(s2at) });
    const queue = (db) => getDocs(query(collectionGroup(db, 'documents'), where('orgId', '==', CORP), where('status', '==', 'PENDING'), orderBy('uploadedAt', 'asc')));
    for (const db of [corpOwner([]), corpOwner([SIGNED_IN - 60])]) {
      await assertFails(getDoc(doc(db, `orgs/${CORP}/employees/e-cen/documents/doc1`)));
      await assertFails(getDocs(collection(db, `orgs/${CORP}/employees/e-nth/documents`)));
      await assertFails(queue(db));
    }
    await assertFails(getDoc(doc(admin([]), `orgs/${CORP}/employees/e-cen/documents/doc1`)));
    await assertFails(queue(admin([])));

    const passed = corpOwner([SIGNED_IN]);
    await assertSucceeds(getDoc(doc(passed, `orgs/${CORP}/employees/e-cen/documents/doc1`)));
    await assertSucceeds(getDocs(collection(passed, `orgs/${CORP}/employees/e-nth/documents`)));
    await assertSucceeds(queue(passed));
    await assertSucceeds(queue(admin([SIGNED_IN])));
  });

  // 2026-12-22 (D96): a role of the organization's own with a sensitive permission asks for the step too; its token
  // carries the permissions only (`x`, no ready-made role), and s2 closes the reads the same way.
  it('holds a token with only a role of the organization’s own to the step when its claims say so', async () => {
    const payClerk = (s2at) => as('pia', { ...claims({ [CORP]: { x: ['salary.view', 'employees.view'], b: ['*'] } }), ...step(s2at) });
    await assertSucceeds(getDoc(doc(payClerk([]), 'users/pia')));
    await assertFails(getDocs(collection(payClerk([]), `orgs/${CORP}/branches`)));
    await assertFails(getDoc(doc(payClerk([SIGNED_IN - 60]), `orgs/${CORP}`)));
    await assertSucceeds(getDocs(collection(payClerk([SIGNED_IN]), `orgs/${CORP}/branches`)));
  });

  it('asks nothing of a token without s2, and never opens another person’s profile', async () => {
    await assertSucceeds(getDocs(collection(as('alice', { ...claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }), auth_time: SIGNED_IN }), `orgs/${CORP}/branches`)));
    await assertFails(getDoc(doc(owner([]), 'users/alice')));
    await assertFails(setDoc(doc(owner([SIGNED_IN]), 'users/fred'), { secondStep: { done: [SIGNED_IN + 1] } }));
    await assertFails(getDoc(doc(owner([SIGNED_IN]), `signinCodes/fred@${SIGNED_IN}`)));
  });
});

describe('organization isolation', () => {
  const lib = () => as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));

  it('members of an org can read the org, its branches and departments', async () => {
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}`)));
    await assertSucceeds(getDocs(collection(lib(), `orgs/${CORP}/branches`)));
  });

  it('users without a role in an org see nothing of it', async () => {
    await assertFails(getDoc(doc(lib(), `orgs/${FRAN}`)));
    await assertFails(getDocs(collection(lib(), `orgs/${FRAN}/branches`)));
    await assertFails(getDoc(doc(as('nobody', claims()), `orgs/${CORP}`)));
  });

  it('Franchise A cannot read Franchise B', async () => {
    const fo = as('fred', claims({ [FRAN]: { r: ['OWN'], b: ['*'] } }));
    await assertSucceeds(getDocs(collection(fo, `orgs/${FRAN}/branches`)));
    await assertFails(getDoc(doc(fo, `orgs/${FRAN2}`)));
    await assertFails(getDoc(doc(fo, `orgs/${FRAN2}/branches/fr2`)));
    await assertFails(getDoc(doc(fo, `orgs/${FRAN2}/departments/d1`)));
  });

  it('numbering: anyone signed in reads the book pattern; nobody reads counters or the employee ID index', async () => {
    await assertSucceeds(getDoc(doc(lib(), 'config/numbering')));
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'config/numbering')));
    await assertFails(setDoc(doc(as('root', claims({}, true)), 'config/numbering'), { book: 'X-{SEQ}' }));
    await assertFails(getDoc(doc(lib(), `orgs/${CORP}/employeeIds/EMP-0001`)));
    await assertFails(getDoc(doc(lib(), `orgs/${CORP}/counters/members`)));
  });

  it('module switches: everyone on the staff of the organization reads them; no other organization, and no app writes them', async () => {
    const path = `orgs/${CORP}/config/modules`;
    await assertSucceeds(getDoc(doc(lib(), path)));
    await assertSucceeds(getDoc(doc(as('bob', claims({ [CORP]: { r: ['EMP'], b: ['nth'] } })), path)));
    await assertSucceeds(getDoc(doc(as('root', claims({}, true)), path)));
    await assertFails(getDoc(doc(as('fred', claims({ [FRAN]: { r: ['OWN'], b: ['*'] } })), path)));
    await assertFails(getDoc(doc(as('nobody', claims()), path)));
    await assertFails(setDoc(doc(as('root', claims({}, true)), path), { states: { deliveries: 'ON' } }));
    await assertFails(setDoc(doc(as('owner', claims({ [CORP]: { r: ['OWN'], b: ['*'] } })), path), { states: {} }));
    // Head office's Website switch, copied for every console: a franchise's staff read it, no app writes it.
    await assertSucceeds(getDoc(doc(as('fred', claims({ [FRAN]: { r: ['OWN'], b: ['*'] } })), 'config/modules')));
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'config/modules')));
    await assertFails(setDoc(doc(as('root', claims({}, true)), 'config/modules'), { website: 'ON' }));
  });

  it('payment gateway secrets are unreadable; payment requests follow branch scope', async () => {
    await assertFails(getDoc(doc(as('root', claims({}, true)), `orgs/${CORP}/branches/cen/private/razorpay`)));
    await assertFails(getDoc(doc(lib(), `orgs/${CORP}/branches/cen/private/razorpay`)));
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}/paymentRequests/plink_1`)));
    await assertFails(getDoc(doc(lib(), `orgs/${CORP}/paymentRequests/plink_2`)));
  });

  it('only super admins can list all organizations', async () => {
    await assertSucceeds(getDocs(collection(as('root', claims({}, true)), 'orgs')));
    await assertFails(getDocs(collection(lib(), 'orgs')));
  });

  it('clients cannot write org data even with roles', async () => {
    const ho = as('hana', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    await assertFails(setDoc(doc(ho, `orgs/${CORP}/branches/new`), { name: 'x' }));
    await assertFails(setDoc(doc(ho, `orgs/${CORP}`), { name: 'x' }));
  });
});

describe('"All branches" in the top bar (D181)', () => {
  it('someone whose access covers every branch lists members of every branch without naming one', async () => {
    const ho = as('hana', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    await assertSucceeds(getDocs(query(collection(ho, `orgs/${CORP}/members`), orderBy('fullName'))));
    await assertSucceeds(getDocs(query(collection(ho, `orgs/${CORP}/members`), where('status', '==', 'ACTIVE'))));
    // Never another organization's.
    await assertFails(getDocs(query(collection(ho, `orgs/${FRAN}/members`), orderBy('fullName'))));
  });

  it('someone limited to some branches never lists the others', async () => {
    const two = as('tara', claims({ [CORP]: { r: ['OWN'], b: ['cen'] } }));
    await assertFails(getDocs(query(collection(two, `orgs/${CORP}/members`), orderBy('fullName'))));
    await assertFails(getDocs(query(collection(two, `orgs/${CORP}/members`), where('homeBranchId', '==', 'nth'))));
    await assertSucceeds(getDocs(query(collection(two, `orgs/${CORP}/members`), where('homeBranchId', '==', 'cen'))));
  });

  it('reservations and transfers of every branch: only for someone with every branch', async () => {
    const ho = as('hana', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    const two = as('tara', claims({ [CORP]: { r: ['OWN'], b: ['cen'] } }));
    for (const db of [ho, two]) {
      const every = [
        query(collection(db, `orgs/${CORP}/reservations`), where('status', '==', 'WAITING'), orderBy('queuedAt', 'asc')),
        query(collection(db, `orgs/${CORP}/transfers`), orderBy('createdAt', 'desc')),
      ];
      for (const q of every) await (db === ho ? assertSucceeds(getDocs(q)) : assertFails(getDocs(q)));
    }
    await assertFails(getDocs(query(collection(ho, `orgs/${FRAN}/transfers`), orderBy('createdAt', 'desc'))));
  });
});

describe('audit log', () => {
  it('org-wide auditors read every entry of their org only', async () => {
    const fin = as('fina', claims({ [CORP]: { r: ['FIN'], b: ['*'] } }));
    await assertSucceeds(getDocs(collection(fin, `orgs/${CORP}/auditLogs`)));
    await assertFails(getDocs(collection(fin, `orgs/${FRAN}/auditLogs`)));
  });

  it('branch managers read only their branch entries (branch isolation)', async () => {
    const bm = as('bea', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
    await assertSucceeds(getDocs(query(collection(bm, `orgs/${CORP}/auditLogs`), where('branchId', 'in', ['cen']))));
    await assertSucceeds(getDoc(doc(bm, `orgs/${CORP}/auditLogs/a-cen`)));
    await assertFails(getDoc(doc(bm, `orgs/${CORP}/auditLogs/a-nth`)));
    await assertFails(getDoc(doc(bm, `orgs/${CORP}/auditLogs/a-org`)));
    await assertFails(getDocs(collection(bm, `orgs/${CORP}/auditLogs`)));
  });

  it('a role of the organization’s own gives exactly its permissions, in the holder’s branches', async () => {
    const auditor = as('aud', claims({ [CORP]: { b: ['cen'], x: ['audit.view'] } }));
    await assertSucceeds(getDoc(doc(auditor, `orgs/${CORP}/auditLogs/a-cen`)));
    await assertFails(getDoc(doc(auditor, `orgs/${CORP}/auditLogs/a-nth`)));
    const other = as('oth', claims({ [CORP]: { b: ['cen'], x: ['books.view'] } }));
    await assertFails(getDoc(doc(other, `orgs/${CORP}/auditLogs/a-cen`)));
  });

  it("a member's audit trail and payments load for branch staff with the branch filter", async () => {
    const bm = as('bea', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
    const trail = (field) => query(collection(bm, `orgs/${CORP}/auditLogs`), where(field, '==', 'm-cen'), where('branchId', 'in', ['cen']));
    await assertSucceeds(getDocs(trail('memberId')));
    await assertSucceeds(getDocs(trail('entityId')));
    await assertFails(getDocs(query(collection(bm, `orgs/${CORP}/auditLogs`), where('memberId', '==', 'm-cen'))));
    const lib = as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));
    await assertSucceeds(getDocs(query(collection(lib, `orgs/${CORP}/payments`), where('memberId', '==', 'm-cen'), where('branchId', 'in', ['cen']))));
    await assertFails(getDocs(query(collection(lib, `orgs/${CORP}/auditLogs`), where('memberId', '==', 'm-cen'), where('branchId', 'in', ['cen']))));
  });

  it('roles without audit.view are denied', async () => {
    const lib = as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));
    await assertFails(getDoc(doc(lib, `orgs/${CORP}/auditLogs/a-cen`)));
  });
});

describe('audit details', () => {
  const read = (who, id, org = CORP) => getDoc(doc(who, `orgs/${org}/auditDetails/${id}`));

  it('a Senior Librarian reads member and settings details at their branch, never pay, bank or another branch', async () => {
    const slib = as('bea', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
    await assertSucceeds(read(slib, 'member-cen'));
    await assertSucceeds(read(slib, 'contact-cen'));
    await assertSucceeds(read(slib, 'setting-cen'));
    await assertFails(read(slib, 'salary-cen'));
    await assertFails(read(slib, 'bank-cen'));
    await assertFails(read(slib, 'member-nth'));
    await assertFails(read(slib, 'salary-ho'));
  });

  it('a Branch Owner on chosen branches has no pay details: salary.view counts only with all branches', async () => {
    const own = as('olga', claims({ [CORP]: { r: ['OWN'], b: ['cen'] } }));
    await assertSucceeds(read(own, 'member-cen'));
    await assertFails(read(own, 'salary-cen'));
  });

  it('an HR Admin reads pay, bank and staff details, never a member’s', async () => {
    const hr = as('hira', claims({ [CORP]: { r: ['HR'], b: ['*'] } }));
    await assertSucceeds(read(hr, 'salary-cen'));
    await assertSucceeds(read(hr, 'salary-ho'));
    await assertSucceeds(read(hr, 'bank-cen'));
    await assertSucceeds(read(hr, 'contact-cen'));
    await assertFails(read(hr, 'member-cen'));
    await assertFails(read(hr, 'member-nth'));
  });

  it('a Finance Admin reads pay, bank and member details, never an employee’s contact details', async () => {
    const fin = as('fina', claims({ [CORP]: { r: ['FIN'], b: ['*'] } }));
    await assertSucceeds(read(fin, 'salary-cen'));
    await assertSucceeds(read(fin, 'bank-cen'));
    await assertSucceeds(read(fin, 'member-cen'));
    await assertFails(read(fin, 'contact-cen'));
    await assertFails(read(fin, 'member-fr1', FRAN));
  });

  it('a Branch Owner with all branches reads pay, member, staff and settings details', async () => {
    const own = as('hana', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    for (const id of ['salary-cen', 'salary-ho', 'member-cen', 'member-nth', 'contact-cen', 'setting-cen']) await assertSucceeds(read(own, id));
    // Bank accounts are HR's and Finance's (employees.bank), not the owner's.
    await assertFails(read(own, 'bank-cen'));
  });

  it('needs audit.view as well as the record’s permission, in a role of one’s own too', async () => {
    const lib = as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));
    await assertFails(read(lib, 'member-cen'));
    await assertFails(read(lib, 'setting-cen'));
    const auditor = as('aud', claims({ [CORP]: { b: ['cen'], x: ['audit.view'] } }));
    await assertSucceeds(read(auditor, 'setting-cen'));
    await assertFails(read(auditor, 'member-cen'));
    const both = as('aud2', claims({ [CORP]: { b: ['cen'], x: ['audit.view', 'members.view'] } }));
    await assertSucceeds(read(both, 'member-cen'));
    await assertFails(read(both, 'member-nth'));
  });

  it('a need that names no permission is refused to all but Super Admins; a missing entry reads as refused', async () => {
    const own = as('hana', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    await assertFails(read(own, 'odd-cen'));
    await assertFails(read(own, 'nothing-here'));
    await assertSucceeds(read(as('root', claims({}, true)), 'odd-cen'));
  });

  it('is read one entry at a time, and nobody writes it', async () => {
    const own = as('hana', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    await assertFails(getDocs(collection(own, `orgs/${CORP}/auditDetails`)));
    await assertFails(getDocs(query(collection(own, `orgs/${CORP}/auditDetails`), where('branchId', '==', 'cen'))));
    await assertFails(setDoc(doc(own, `orgs/${CORP}/auditDetails/new`), { branchId: 'cen', need: null, before: null, after: {} }));
    await assertFails(updateDoc(doc(own, `orgs/${CORP}/auditDetails/setting-cen`), { need: null }));
    await assertFails(deleteDoc(doc(own, `orgs/${CORP}/auditDetails/salary-cen`)));
    const root = as('root', claims({}, true));
    await assertFails(setDoc(doc(root, `orgs/${CORP}/auditDetails/salary-cen`), { branchId: 'cen', need: null, before: null, after: {} }));
  });
});

describe('staff directory (memberships collection group)', () => {
  it('org-wide staff viewers list all memberships of their org', async () => {
    const hr = as('hira', claims({ [CORP]: { r: ['HR'], b: ['*'] } }));
    const snap = await assertSucceeds(getDocs(query(collectionGroup(hr, 'memberships'), where('orgId', '==', CORP))));
    if (snap.size !== 2) throw new Error(`expected 2 memberships, got ${snap.size}`);
    await assertFails(getDocs(query(collectionGroup(hr, 'memberships'), where('orgId', '==', FRAN))));
  });

  it('branch managers list only staff overlapping their branches', async () => {
    const bm = as('bea', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
    await assertSucceeds(getDocs(query(collectionGroup(bm, 'memberships'), where('orgId', '==', CORP), where('branchIds', 'array-contains-any', ['cen']))));
    await assertFails(getDocs(query(collectionGroup(bm, 'memberships'), where('orgId', '==', CORP))));
  });

  it('staff without staff.view cannot list colleagues', async () => {
    const lib = as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));
    await assertFails(getDocs(query(collectionGroup(lib, 'memberships'), where('orgId', '==', CORP))));
  });
});

describe('library (Phase 1)', () => {
  const lib = () => as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));
  const del = () => as('dev', claims({ [CORP]: { r: ['DEL'], b: ['cen'] } }));
  const emp = () => as('esha', claims({ [CORP]: { r: ['EMP'], b: ['cen'] } }));

  it('catalogue is readable by any signed-in user and never writable from clients', async () => {
    await assertSucceeds(getDoc(doc(as('member', claims()), 'books/b1')));
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'books/b1')));
    await assertFails(setDoc(doc(as('root', claims({}, true)), 'books/b2'), { title: 'x' }));
    await assertFails(getDoc(doc(lib(), 'isbnIndex/9780306406157')));
  });

  it('copies are visible only at the holding or owning branch (branch isolation)', async () => {
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}/copies/c-cen`)));
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}/copies/c-moved`))); // owned by cen, now at nth
    await assertFails(getDoc(doc(lib(), `orgs/${CORP}/copies/c-nth`)));
    await assertSucceeds(getDocs(query(collection(lib(), `orgs/${CORP}/copies`), where('currentBranchId', '==', 'cen'))));
    await assertFails(getDocs(collection(lib(), `orgs/${CORP}/copies`)));
    await assertSucceeds(getDocs(collection(lib(), `orgs/${CORP}/copies/c-cen/events`)));
    await assertFails(getDoc(doc(emp(), `orgs/${CORP}/copies/c-cen`)));
    // Labels for new stock: copies received at the branch between two dates.
    const received = (db, branch) =>
      getDocs(
        query(
          collection(db, `orgs/${CORP}/copies`),
          where('currentBranchId', '==', branch),
          where('acquiredAt', '>=', new Date('2026-01-01')),
          where('acquiredAt', '<', new Date('2027-01-01')),
          orderBy('acquiredAt'),
          limit(1000),
        ),
      );
    await assertSucceeds(received(lib(), 'cen'));
    await assertFails(received(lib(), 'nth'));
    await assertFails(received(emp(), 'cen'));
  });

  it('members, loans and money are scoped to the branch and to roles that need them', async () => {
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}/members/m-cen`)));
    await assertFails(getDoc(doc(lib(), `orgs/${CORP}/members/m-nth`)));
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}/loans/l-cen`)));
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}/depositAccounts/m-cen`)));
    await assertSucceeds(getDocs(collection(lib(), `orgs/${CORP}/depositAccounts/m-cen/transactions`)));
    await assertFails(getDoc(doc(del(), `orgs/${CORP}/members/m-cen`)));
    await assertFails(getDoc(doc(del(), `orgs/${CORP}/depositAccounts/m-cen`)));
    await assertFails(getDoc(doc(emp(), `orgs/${CORP}/payments/p1`)));
    const fin = as('fina', claims({ [CORP]: { r: ['FIN'], b: ['*'] } }));
    await assertSucceeds(getDocs(collection(fin, `orgs/${CORP}/payments`)));
  });

  it('refunds waiting for a second person follow branch scope and the payments permission; nobody writes them', async () => {
    const waiting = (db, b) => getDocs(query(collection(db, `orgs/${CORP}/refundRequests`), where('branchId', '==', b), where('status', '==', 'REQUESTED'), limit(50)));
    await assertSucceeds(waiting(lib(), 'cen'));
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}/refundRequests/rr-cen`)));
    await assertFails(waiting(lib(), 'nth'));
    await assertFails(getDoc(doc(lib(), `orgs/${CORP}/refundRequests/rr-nth`)));
    await assertFails(getDoc(doc(emp(), `orgs/${CORP}/refundRequests/rr-cen`)));
    await assertFails(getDoc(doc(del(), `orgs/${CORP}/refundRequests/rr-cen`)));
    const fin = as('fina', claims({ [CORP]: { r: ['FIN'], b: ['*'] } }));
    await assertSucceeds(waiting(fin, 'nth'));
    await assertFails(getDoc(doc(as('x', claims({ [FRAN]: { r: ['OWN'], b: ['*'] } })), `orgs/${CORP}/refundRequests/rr-cen`)));
    await assertFails(updateDoc(doc(fin, `orgs/${CORP}/refundRequests/rr-cen`), { status: 'APPROVED' }));
    await assertFails(setDoc(doc(lib(), `orgs/${CORP}/refundRequests/rr-new`), { branchId: 'cen', status: 'REQUESTED' }));
  });

  it('notes on a member are read by those who may see the member, at the member’s home branch, and written only by the server', async () => {
    const notes = (db, m) => getDocs(query(collection(db, `orgs/${CORP}/members/${m}/notes`), orderBy('at', 'desc'), limit(50)));
    await assertSucceeds(notes(lib(), 'm-cen'));
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}/members/m-cen/notes/n1`)));
    await assertFails(notes(lib(), 'm-nth'));
    await assertFails(getDoc(doc(lib(), `orgs/${CORP}/members/m-nth/notes/n2`)));
    await assertFails(notes(emp(), 'm-cen'));
    await assertFails(notes(del(), 'm-cen'));
    await assertFails(notes(as('x', claims({ [FRAN]: { r: ['OWN'], b: ['*'] } })), 'm-cen'));
    // Even the author writes only through the server (members-addNote and the rest).
    await assertFails(setDoc(doc(lib(), `orgs/${CORP}/members/m-cen/notes/n3`), { text: 'Mine', authorUid: 'alice' }));
    await assertFails(updateDoc(doc(lib(), `orgs/${CORP}/members/m-cen/notes/n1`), { text: 'Changed' }));
    await assertFails(deleteDoc(doc(lib(), `orgs/${CORP}/members/m-cen/notes/n1`)));
  });

  it('looking up a document that does not exist is allowed (page shows "not found")', async () => {
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}/depositAccounts/nobody`)));
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}/members/nobody`)));
    await assertFails(getDoc(doc(emp(), `orgs/${CORP}/members/nobody`)));
    await assertFails(getDoc(doc(as('x', claims({ [FRAN]: { r: ['OWN'], b: ['*'] } })), `orgs/${CORP}/members/nobody`)));
  });

  it('Franchise A cannot read Franchise B members; corporate staff cannot read franchise members', async () => {
    const fo2 = as('fred2', claims({ [FRAN2]: { r: ['OWN'], b: ['*'] } }));
    await assertFails(getDoc(doc(fo2, `orgs/${FRAN}/members/m-fr`)));
    const ho = as('hana', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    await assertFails(getDoc(doc(ho, `orgs/${FRAN}/members/m-fr`)));
  });

  it('transfers are visible to both the sending and the receiving branch', async () => {
    const nthLib = as('nora', claims({ [CORP]: { r: ['LIB'], b: ['nth'] } }));
    await assertSucceeds(getDoc(doc(lib(), `orgs/${CORP}/transfers/t1`)));
    await assertSucceeds(getDocs(query(collection(nthLib, `orgs/${CORP}/transfers`), where('toBranchId', '==', 'nth'))));
  });

  it('clients can never write library data, whatever their role', async () => {
    const ho = as('hana', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    await assertFails(setDoc(doc(ho, `orgs/${CORP}/copies/c-cen`), { status: 'RETIRED' }));
    await assertFails(setDoc(doc(ho, `orgs/${CORP}/depositAccounts/m-cen`), { balanceMinor: 0 }));
    await assertFails(setDoc(doc(lib(), `orgs/${CORP}/loans/l-new`), { status: 'ACTIVE' }));
  });
});

describe('HRMS employee records', () => {
  const hrAdmin = () => as('hira', claims({ [CORP]: { r: ['HR'], b: ['*'] } }));
  const bmCen = () => as('bina', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
  const alice = () => as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));

  it('HR sees every record, including head-office staff without a branch', async () => {
    await assertSucceeds(getDocs(collection(hrAdmin(), `orgs/${CORP}/employees`)));
    await assertSucceeds(getDoc(doc(hrAdmin(), `orgs/${CORP}/employees/e-ho`)));
    await assertSucceeds(getDoc(doc(hrAdmin(), `orgs/${CORP}/employees/e-nth/private/profile`)));
  });

  it('a branch manager sees their branch only, and no personal details', async () => {
    await assertSucceeds(getDocs(query(collection(bmCen(), `orgs/${CORP}/employees`), where('branchId', 'in', ['cen']))));
    await assertFails(getDocs(collection(bmCen(), `orgs/${CORP}/employees`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/employees/e-nth`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/employees/e-ho`)));
    await assertSucceeds(getDoc(doc(bmCen(), `orgs/${CORP}/employees/e-cen/history/h1`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/employees/e-cen/private/profile`)));
  });

  it("an employee reads their own record and personal details, nobody else's", async () => {
    await assertSucceeds(getDocs(query(collection(alice(), `orgs/${CORP}/employees`), where('uid', '==', 'alice'))));
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/employees/e-cen/private/profile`)));
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/employees/e-cen/history/h1`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/employees/e-nth`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/employees/e-nth/private/profile`)));
  });

  it('the full bank account number is unreadable from any client; nobody writes HR data', async () => {
    await assertFails(getDoc(doc(hrAdmin(), `orgs/${CORP}/employees/e-cen/private/bank`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/employees/e-cen/private/bank`)));
    await assertFails(getDoc(doc(as('root', claims({}, true)), `orgs/${CORP}/employees/e-cen/private/bank`)));
    // 2026-12-24: the full PAN, UAN and ESI numbers too (shown through the audited employees-revealIds).
    await assertFails(getDoc(doc(hrAdmin(), `orgs/${CORP}/employees/e-cen/private/ids`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/employees/e-cen/private/ids`)));
    await assertFails(getDoc(doc(as('root', claims({}, true)), `orgs/${CORP}/employees/e-cen/private/ids`)));
    // Full Aadhaar numbers (employees and members) and the duplicate index: functions only.
    await assertFails(getDoc(doc(hrAdmin(), `orgs/${CORP}/employees/e-cen/private/aadhaar`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/employees/e-cen/private/aadhaar`)));
    await assertFails(getDoc(doc(as('root', claims({}, true)), `orgs/${CORP}/members/m-cen/private/aadhaar`)));
    await assertFails(getDoc(doc(as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } })), `orgs/${CORP}/members/m-cen/private/aadhaar`)));
    await assertFails(getDoc(doc(hrAdmin(), `orgs/${CORP}/aadhaarIndex/abc`)));
    // WhatsApp: the access token, templates and message queue are for functions only (pages use callables).
    const bm = as('bm', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
    await assertFails(getDoc(doc(bm, `orgs/${CORP}/branches/cen/private/whatsapp`)));
    await assertFails(getDoc(doc(as('root', claims({}, true)), `orgs/${CORP}/branches/cen/private/whatsapp`)));
    await assertFails(getDoc(doc(bm, `orgs/${CORP}/branches/cen/whatsappTemplates/member_welcome`)));
    await assertFails(getDoc(doc(bm, `orgs/${CORP}/whatsappOutbox/w1`)));
    await assertFails(setDoc(doc(bm, `orgs/${CORP}/whatsappOutbox/w2`), { branchId: 'cen' }));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/employees/e-cen`), { status: 'OFFBOARDED' }));
    await assertFails(setDoc(doc(alice(), `orgs/${CORP}/employees/e-cen/private/profile`), { pan: 'X' }));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/designations/d2`), { name: 'X' }));
  });

  it('documents: HR sees the queue, employees their own, branch managers and finance none', async () => {
    // Ordered like the app's queue (hrDocuments.ts), so the index audit finds its index.
    await assertSucceeds(getDocs(query(collectionGroup(hrAdmin(), 'documents'), where('orgId', '==', CORP), where('status', '==', 'PENDING'), orderBy('uploadedAt', 'asc'))));
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/employees/e-cen/documents/doc1`)));
    await assertSucceeds(getDocs(query(collection(alice(), `orgs/${CORP}/employees/e-cen/documents`), where('employeeUid', '==', 'alice'))));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/employees/e-nth/documents/doc2`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/employees/e-cen/documents/doc1`)));
    await assertFails(getDoc(doc(as('farah', claims({ [CORP]: { r: ['FIN'], b: ['*'] } })), `orgs/${CORP}/employees/e-cen/documents/doc1`)));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/employees/e-cen/documents/doc1`), { status: 'VERIFIED' }));
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/documentTypes/medical`)));
    // The profile's Documents tab lists one employee's documents without filters.
    await assertSucceeds(getDocs(collection(hrAdmin(), `orgs/${CORP}/employees/e-nth/documents`)));
    await assertSucceeds(getDocs(collection(alice(), `orgs/${CORP}/employees/e-cen/documents`)));
    await assertFails(getDocs(collection(alice(), `orgs/${CORP}/employees/e-nth/documents`)));
    await assertFails(getDocs(collection(bmCen(), `orgs/${CORP}/employees/e-cen/documents`)));
  });

  it('designations are readable in the org only', async () => {
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/designations/d1`)));
    await assertFails(getDoc(doc(as('fred', claims({ [FRAN]: { r: ['OWN'], b: ['*'] } })), `orgs/${CORP}/designations/d1`)));
  });
});

describe('HRMS attendance', () => {
  const hrAdmin = () => as('hira', claims({ [CORP]: { r: ['HR'], b: ['*'] } }));
  const bmCen = () => as('bina', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
  const alice = () => as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));

  it('viewers see their branches; employees see only their own days', async () => {
    await assertSucceeds(getDocs(query(collection(hrAdmin(), `orgs/${CORP}/attendance`), where('date', '==', '2026-09-01'))));
    await assertSucceeds(getDocs(query(collection(bmCen(), `orgs/${CORP}/attendance`), where('date', '==', '2026-09-01'), where('branchId', 'in', ['cen']))));
    await assertFails(getDocs(query(collection(bmCen(), `orgs/${CORP}/attendance`), where('date', '==', '2026-09-01'))));
    await assertSucceeds(getDocs(query(collection(alice(), `orgs/${CORP}/attendance`), where('employeeUid', '==', 'alice'), where('month', '==', '2026-09'))));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/attendance/e-nth_2026-09-01`)));
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/attendanceSummaries/e-cen_2026-09`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/attendanceCorrections/e-nth_2026-09-01`)));
    await assertSucceeds(getDoc(doc(hrAdmin(), `orgs/${CORP}/attendanceCorrections/e-nth_2026-09-01`)));
  });

  it('field days and counts of changes follow the attendance; the changes beyond the limits are for viewers only; kiosks and PINs for nobody', async () => {
    await assertSucceeds(getDoc(doc(bmCen(), `orgs/${CORP}/fieldDays/e-cen_2026-09-02`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/fieldDays/e-nth_2026-09-02`)));
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/fieldDays/e-cen_2026-09-02`)));
    await assertSucceeds(getDocs(query(collection(hrAdmin(), `orgs/${CORP}/fieldDays`), where('date', '>=', '2026-09-01'))));
    await assertSucceeds(getDocs(query(collection(alice(), `orgs/${CORP}/attendanceChanges`), where('employeeUid', '==', 'alice'), where('month', '==', '2026-09'))));
    await assertSucceeds(getDoc(doc(bmCen(), `orgs/${CORP}/attendanceExceptions/x1`)));
    // The person whose day it was doesn't see the manager's reasons for HR.
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/attendanceExceptions/x1`)));
    for (const who of [hrAdmin(), bmCen(), alice()]) {
      await assertFails(getDoc(doc(who, `orgs/${CORP}/kiosks/k1`)));
      await assertFails(getDoc(doc(who, `orgs/${CORP}/kioskPins/e-cen`)));
    }
    await assertFails(setDoc(doc(bmCen(), `orgs/${CORP}/fieldDays/e-cen_2026-09-03`), { branchId: 'cen', kind: 'FIELD' }));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/attendanceExceptions/x1`), { status: 'REVIEWED' }));
  });

  it('shifts and holidays are readable in the org; nobody writes attendance from a client', async () => {
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/shifts/morning`)));
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/holidays/2026-10-02`)));
    await assertFails(setDoc(doc(alice(), `orgs/${CORP}/attendance/e-cen_2026-09-02`), { employeeUid: 'alice', status: 'PRESENT', branchId: 'cen' }));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/attendanceSummaries/e-cen_2026-09`), { payableDays: 31 }));
  });
});

describe('HRMS leave', () => {
  const hrAdmin = () => as('hira', claims({ [CORP]: { r: ['HR'], b: ['*'] } }));
  const bmCen = () => as('bina', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
  const alice = () => as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));

  it('approvers see their branches; employees see their own requests and balances', async () => {
    await assertSucceeds(getDocs(query(collection(hrAdmin(), `orgs/${CORP}/leaveRequests`), where('status', '==', 'PENDING'))));
    await assertSucceeds(getDocs(query(collection(bmCen(), `orgs/${CORP}/leaveRequests`), where('status', '==', 'PENDING'), where('branchId', 'in', ['cen']))));
    await assertFails(getDocs(query(collection(bmCen(), `orgs/${CORP}/leaveRequests`), where('status', '==', 'PENDING'))));
    await assertSucceeds(getDocs(query(collection(alice(), `orgs/${CORP}/leaveRequests`), where('employeeUid', '==', 'alice'))));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/leaveRequests/lv2`)));
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/leaveBalances/e-cen_2026`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/leaveLedger/l1`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/leaveLedger/l1`)));
    await assertSucceeds(getDoc(doc(hrAdmin(), `orgs/${CORP}/leaveLedger/l1`)));
  });

  it('short leave and comp-offs follow the attendance: viewers at the branch and the employee; policies are for the org', async () => {
    await assertSucceeds(getDocs(query(collection(bmCen(), `orgs/${CORP}/shortLeaves`), where('status', '==', 'PENDING'), where('branchId', 'in', ['cen']))));
    await assertFails(getDocs(query(collection(bmCen(), `orgs/${CORP}/shortLeaves`), where('status', '==', 'PENDING'))));
    await assertSucceeds(getDocs(query(collection(hrAdmin(), `orgs/${CORP}/shortLeaves`), where('status', '==', 'PENDING'))));
    await assertSucceeds(getDocs(query(collection(alice(), `orgs/${CORP}/shortLeaves`), where('employeeUid', '==', 'alice'))));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/shortLeaves/s2`)));
    await assertSucceeds(getDocs(query(collection(alice(), `orgs/${CORP}/compOffs`), where('employeeUid', '==', 'alice'))));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/compOffs/e-nth_2026-10-04`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/compOffs/e-nth_2026-10-04`)));
    await assertSucceeds(getDocs(query(collection(hrAdmin(), `orgs/${CORP}/compOffs`), where('status', '==', 'APPROVED'))));
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/leavePolicies/standard`)));
    await assertFails(getDoc(doc(as('zed', claims({})), `orgs/${CORP}/leavePolicies/standard`)));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/leavePolicies/standard`), { name: 'Mine', status: 'ACTIVE', versions: [] }));
    await assertFails(setDoc(doc(alice(), `orgs/${CORP}/compOffs/e-cen_2026-10-11`), { employeeUid: 'alice', branchId: 'cen', status: 'APPROVED' }));
    await assertFails(setDoc(doc(bmCen(), `orgs/${CORP}/shortLeaves/s1`), { status: 'APPROVED' }));
  });

  it("a branch's calendar is read in the org; its requests by viewers at the branch and the asker; nobody writes", async () => {
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/branchCalendar/nth_2026-11-09`)));
    await assertFails(getDoc(doc(as('zed', claims({})), `orgs/${CORP}/branchCalendar/nth_2026-11-09`)));
    await assertSucceeds(getDoc(doc(hrAdmin(), `orgs/${CORP}/calendarRequests/c1`)));
    await assertSucceeds(getDoc(doc(as('bob', claims({ [CORP]: { r: ['LIB'], b: ['nth'] } })), `orgs/${CORP}/calendarRequests/c1`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/calendarRequests/c1`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/calendarRequests/c1`)));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/branchCalendar/cen_2026-11-09`), { branchId: 'cen', kind: 'HOLIDAY' }));
    await assertFails(setDoc(doc(bmCen(), `orgs/${CORP}/calendarRequests/c2`), { branchId: 'cen', requestedBy: 'bina', status: 'PENDING' }));
    // The index documents that keep one open request per branch and date, and policy names unique, are the functions' own.
    for (const path of ['calendarRequestIndex/cen_2026-11-09', 'leavePolicyNames/n_standard']) {
      for (const who of [hrAdmin(), bmCen(), as('root', claims({}, true))]) {
        await assertFails(getDoc(doc(who, `orgs/${CORP}/${path}`)));
        await assertFails(setDoc(doc(who, `orgs/${CORP}/${path}`), { policyId: 'x', changeId: 'x' }));
      }
    }
  });

  it('leave types are readable in the org; nobody writes leave from a client', async () => {
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/leaveTypes/casual`)));
    await assertFails(getDoc(doc(as('zed', claims({})), `orgs/${CORP}/leaveTypes/casual`)));
    await assertFails(setDoc(doc(alice(), `orgs/${CORP}/leaveBalances/e-cen_2026`), { employeeUid: 'alice', branchId: 'cen', types: { casual: { credited: 99 } } }));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/leaveRequests/lv3`), { employeeUid: 'hira', status: 'APPROVED' }));
  });
});

describe('reporting lines, resignations and hiring', () => {
  const hrAdmin = () => as('hira', claims({ [CORP]: { r: ['HR'], b: ['*'] } }));
  const bmCen = () => as('bina', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
  const alice = () => as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));
  const bob = () => as('bob', claims({ [CORP]: { r: ['EMP'], b: ['nth'] } }));
  // A manager who holds no approving right: the requests waiting for them are theirs to read all the same.
  const mona = () => as('mona', claims({ [CORP]: { r: ['EMP'], b: ['cen'] } }));

  it('a request waiting for a manager is open to that manager, and to nobody else besides those who could already read it', async () => {
    await assertSucceeds(getDoc(doc(mona(), `orgs/${CORP}/leaveRequests/lv3`)));
    await assertSucceeds(getDocs(query(collection(mona(), `orgs/${CORP}/leaveRequests`), where('line.managerUid', '==', 'mona'))));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/leaveRequests/lv3`)));
    await assertFails(getDoc(doc(mona(), `orgs/${CORP}/leaveRequests/lv1`)));
    await assertFails(getDocs(query(collection(mona(), `orgs/${CORP}/leaveRequests`), where('status', '==', 'PENDING'))));
    await assertFails(updateDoc(doc(mona(), `orgs/${CORP}/leaveRequests/lv3`), { status: 'APPROVED' }));
  });

  it('a resignation is read by the person, their manager and those who see employees at the branch; nobody writes', async () => {
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/resignations/r-cen`)));
    await assertSucceeds(getDocs(query(collection(alice(), `orgs/${CORP}/resignations`), where('employeeUid', '==', 'alice'))));
    await assertSucceeds(getDocs(query(collection(mona(), `orgs/${CORP}/resignations`), where('managerUid', '==', 'mona'))));
    await assertSucceeds(getDoc(doc(bmCen(), `orgs/${CORP}/resignations/r-cen`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/resignations/r-nth`)));
    await assertFails(getDoc(doc(bob(), `orgs/${CORP}/resignations/r-cen`)));
    await assertSucceeds(getDocs(query(collection(hrAdmin(), `orgs/${CORP}/resignations`), where('status', '==', 'SUBMITTED'))));
    await assertFails(setDoc(doc(alice(), `orgs/${CORP}/resignations/r-new`), { branchId: 'cen', employeeUid: 'alice', status: 'SUBMITTED' }));
    await assertFails(updateDoc(doc(hrAdmin(), `orgs/${CORP}/resignations/r-cen`), { status: 'ACCEPTED' }));
  });

  it('hiring is seen at the branch by those with hiring.view, and an application and interview by their interviewers', async () => {
    await assertSucceeds(getDocs(query(collection(bmCen(), `orgs/${CORP}/jobOpenings`), where('branchId', '==', 'cen'), orderBy('createdAt', 'desc'))));
    await assertFails(getDocs(query(collection(bmCen(), `orgs/${CORP}/jobOpenings`), orderBy('createdAt', 'desc'))));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/jobOpenings/jo-nth`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/jobOpenings/jo-cen`)));
    await assertSucceeds(getDocs(query(collection(hrAdmin(), `orgs/${CORP}/jobApplications`), where('openingId', '==', 'jo-nth'), orderBy('createdAt', 'desc'))));
    await assertSucceeds(getDoc(doc(bmCen(), `orgs/${CORP}/jobApplications/ja-cen`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/jobApplications/ja-nth`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/jobApplications/ja-cen`)));
    // Bob works at North but interviews for Central: he sees that application and its interview, nothing else.
    await assertSucceeds(getDoc(doc(bob(), `orgs/${CORP}/jobApplications/ja-cen`)));
    // His list asks for the interviews that stand (booked or done), as My interviews does (2026-12-20).
    const standing = (db, uid) => query(collection(db, `orgs/${CORP}/interviews`), where('interviewerUids', 'array-contains', uid), where('status', 'in', ['BOOKED', 'DONE']), orderBy('at', 'desc'));
    await assertSucceeds(getDocs(standing(bob(), 'bob')));
    await assertSucceeds(getDoc(doc(bob(), `orgs/${CORP}/interviews/iv-cen`)));
    // A cancelled interview is gone from its interviewers' view, and with it the candidate of one who interviewed
    // for nothing else (the application drops them); those who see hiring at the branch still see it (2026-12-20).
    await assertFails(getDoc(doc(bob(), `orgs/${CORP}/interviews/iv-cen-off`)));
    await assertFails(getDocs(query(collection(bob(), `orgs/${CORP}/interviews`), where('interviewerUids', 'array-contains', 'bob'), orderBy('at', 'desc'))));
    const carol = () => as('carol', claims({ [CORP]: { r: ['EMP'], b: ['cen'] } }));
    await assertFails(getDoc(doc(carol(), `orgs/${CORP}/interviews/iv-cen-off`)));
    await assertSucceeds(getDocs(standing(carol(), 'carol')));
    await assertFails(getDoc(doc(carol(), `orgs/${CORP}/jobApplications/ja-cen`)));
    await assertSucceeds(getDoc(doc(bmCen(), `orgs/${CORP}/interviews/iv-cen-off`)));
    await assertFails(getDoc(doc(bob(), `orgs/${CORP}/jobApplications/ja-nth`)));
    await assertFails(getDoc(doc(bob(), `orgs/${CORP}/jobOpenings/jo-cen`)));
    await assertFails(getDocs(query(collection(alice(), `orgs/${CORP}/interviews`), where('interviewerUids', 'array-contains', 'bob'))));
    // Once Bob's sign-in in the organization is revoked (no claims for it), his interviews and their candidates are gone.
    const formerBob = () => as('bob', claims({}));
    await assertFails(getDoc(doc(formerBob(), `orgs/${CORP}/jobApplications/ja-cen`)));
    await assertFails(getDocs(standing(formerBob(), 'bob')));
    // Nobody writes, and the keys that keep one application per phone and email are the functions' own.
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/jobOpenings/jo-new`), { branchId: 'cen', title: 'x', status: 'OPEN' }));
    await assertFails(updateDoc(doc(bob(), `orgs/${CORP}/interviews/iv-cen`), { feedback: { bob: { rating: 5 } } }));
    await assertFails(updateDoc(doc(bmCen(), `orgs/${CORP}/jobApplications/ja-cen`), { stage: 'OFFERED' }));
    await assertFails(getDoc(doc(hrAdmin(), `orgs/${CORP}/jobApplicationKeys/jo-cen_p_9876543210`)));
    await assertFails(getDoc(doc(as('root', claims({}, true)), `orgs/${CORP}/jobApplicationKeys/jo-cen_p_9876543210`)));
  });
});

describe('HRMS payroll', () => {
  const hrAdmin = () => as('hira', claims({ [CORP]: { r: ['HR'], b: ['*'] } }));
  const finance = () => as('fina', claims({ [CORP]: { r: ['FIN'], b: ['*'] } }));
  const bmCen = () => as('bina', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
  const alice = () => as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));

  it('salary viewers see salaries, inputs and runs; branch managers do not', async () => {
    await assertSucceeds(getDocs(query(collection(hrAdmin(), `orgs/${CORP}/salaries`), where('effectiveFrom', '==', '2026-04'))));
    await assertSucceeds(getDoc(doc(finance(), `orgs/${CORP}/payrollRuns/2026-09_cen`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/salaries/e-cen_2026-04`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/payrollRuns/2026-09_cen`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/payrollInputs/e-cen_2026-09`)));
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/salaries/e-cen_2026-04`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/salaries/e-nth_2026-04`)));
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/payrollSettings/2026-04`)));
  });

  it('employees see their own payslips once published', async () => {
    await assertSucceeds(getDocs(query(collection(alice(), `orgs/${CORP}/payslips`), where('employeeUid', '==', 'alice'), where('published', '==', true))));
    await assertFails(getDocs(query(collection(alice(), `orgs/${CORP}/payslips`), where('employeeUid', '==', 'alice'))));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/payslips/e-cen_2026-10`)));
    await assertSucceeds(getDoc(doc(finance(), `orgs/${CORP}/payslips/e-cen_2026-10`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/payslips/e-cen_2026-09`)));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/payslips/e-cen_2026-09`), { branchId: 'cen', published: true, net: 99 }));
  });

  it('a deduction at exit is for those who see pay, not the branch nor the person; nobody writes it', async () => {
    await assertSucceeds(getDoc(doc(hrAdmin(), `orgs/${CORP}/exitDeductions/e-cen`)));
    await assertSucceeds(getDoc(doc(finance(), `orgs/${CORP}/exitDeductions/e-cen`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/exitDeductions/e-cen`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/exitDeductions/e-cen`)));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/exitDeductions/e-cen`), { branchId: 'cen', amount: 1 }));
  });

  it('joiners and leavers by month follow who sees employees, head office only with every branch; joining links are read by nobody', async () => {
    await assertSucceeds(getDoc(doc(bmCen(), `orgs/${CORP}/headcount/cen`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/headcount/head-office`)));
    await assertSucceeds(getDoc(doc(hrAdmin(), `orgs/${CORP}/headcount/head-office`)));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/headcount/cen`)));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/headcount/cen`), { branchId: 'cen', months: {} }));
    await assertFails(getDoc(doc(hrAdmin(), `orgs/${CORP}/joiningLinks/j1`)));
    await assertFails(getDocs(collection(hrAdmin(), `orgs/${CORP}/joiningLinks`)));
  });
});

describe('HRMS offer letters', () => {
  const hrAdmin = () => as('hira', claims({ [CORP]: { r: ['HR'], b: ['*'] } }));
  const finance = () => as('fina', claims({ [CORP]: { r: ['FIN'], b: ['*'] } }));
  const bmCen = () => as('bina', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
  const alice = () => as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));

  it('those who release offers at the branch and the employee read them; nobody writes', async () => {
    await assertSucceeds(getDocs(collection(hrAdmin(), `orgs/${CORP}/offerLetters`)));
    await assertSucceeds(getDocs(query(collection(bmCen(), `orgs/${CORP}/offerLetters`), where('branchId', 'in', ['cen']))));
    await assertSucceeds(getDoc(doc(bmCen(), `orgs/${CORP}/offerLetters/o-cen`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/offerLetters/o-nth`)));
    await assertFails(getDoc(doc(bmCen(), `orgs/${CORP}/offerLetters/o-ho`)));
    await assertFails(getDocs(collection(bmCen(), `orgs/${CORP}/offerLetters`)));
    await assertFails(getDoc(doc(finance(), `orgs/${CORP}/offerLetters/o-cen`)));
    await assertSucceeds(getDocs(query(collection(alice(), `orgs/${CORP}/offerLetters`), where('employeeUid', '==', 'alice'))));
    await assertFails(getDoc(doc(alice(), `orgs/${CORP}/offerLetters/o-nth`)));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/offerLetters/o-cen`), { branchId: 'cen', status: 'WITHDRAWN' }));
  });

  it('anyone in the organization reads letter templates; nobody writes them', async () => {
    await assertSucceeds(getDoc(doc(alice(), `orgs/${CORP}/letterTemplates/t1`)));
    await assertSucceeds(getDocs(collection(bmCen(), `orgs/${CORP}/letterTemplates`)));
    await assertFails(getDoc(doc(as('zed', claims({ [FRAN]: { r: ['HR'], b: ['*'] } })), `orgs/${CORP}/letterTemplates/t1`)));
    await assertFails(setDoc(doc(hrAdmin(), `orgs/${CORP}/letterTemplates/t2`), { kind: 'CUSTOM', status: 'DRAFT' }));
  });
});

describe('notifications', () => {
  it('the owner reads and marks read; nothing else', async () => {
    const alice = as('alice', claims());
    const bob = as('bob', claims());
    await assertSucceeds(getDocs(collection(alice, 'users/alice/notifications')));
    await assertFails(getDocs(collection(bob, 'users/alice/notifications')));
    await assertSucceeds(updateDoc(doc(alice, 'users/alice/notifications/n1'), { read: true }));
    await assertFails(updateDoc(doc(alice, 'users/alice/notifications/n1'), { title: 'Something else' }));
    await assertFails(updateDoc(doc(bob, 'users/alice/notifications/n1'), { read: true }));
    await assertFails(setDoc(doc(alice, 'users/alice/notifications/n2'), { orgId: CORP, kind: 'x', title: 'Fake', read: false }));
    await assertFails(deleteDoc(doc(alice, 'users/alice/notifications/n1')));
  });
});

describe('default deny', () => {
  it('unlisted collections are closed, even to super admins from the client', async () => {
    const root = as('root', claims({}, true));
    await assertFails(getDocs(collection(root, 'idempotency')));
    // The hourly limits' counters (functions/src/core/limits.ts): only the functions read and count them.
    const nobody = as('nobody', claims());
    await assertFails(getDocs(collection(nobody, 'rateLimits')));
    await assertFails(getDoc(doc(nobody, 'rateLimits/me-join:uid:nobody@2026-12-17T09')));
    await assertFails(setDoc(doc(nobody, 'rateLimits/me-join:uid:nobody@2026-12-17T09'), { count: 0 }));
    await assertFails(deleteDoc(doc(root, 'rateLimits/me-join:uid:nobody@2026-12-17T09')));
    await assertFails(getDoc(doc(root, 'platform/state')));
    await assertFails(getDocs(collection(root, `orgs/${CORP}/branchCodes`)));
    // The speed figures (functions/src/core/perf.ts): Super Admins read them through platform-speed, never directly.
    await assertFails(getDoc(doc(root, 'perfStats/2026-12-18')));
    await assertFails(getDocs(collection(root, 'perfStats')));
    await assertFails(setDoc(doc(root, 'perfStats/2026-12-18'), { calls: {} }));
    // Training hub progress (docs/HELP.md): read and written only through training-mine, -seen and -team, even
    // by the person it belongs to and those who see their branch's staff.
    const alice = as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));
    const owner = as('owner', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    await assertFails(getDoc(doc(alice, `orgs/${CORP}/trainingProgress/alice`)));
    await assertFails(setDoc(doc(alice, `orgs/${CORP}/trainingProgress/alice`), { decks: { desk: { intro: 'x' } } }));
    await assertFails(getDocs(collection(owner, `orgs/${CORP}/trainingProgress`)));
  });

  it('feedback and weekly reviews are read and written only through their actions', async () => {
    // docs/FEEDBACK.md, docs/REVIEWS.md: the answers name nobody, but which member answered a form is kept apart
    // (feedbackAnswered), so neither may be read from a browser, not even by those who run the branch's feedback.
    const owner = as('owner', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    const member = as('alice', claims({ [CORP]: { r: ['LIB'], b: ['cen'] } }));
    for (const path of ['feedbackForms', 'feedbackResponses', 'feedbackAnswered', 'branchReviews', 'reviewActions']) {
      await assertFails(getDocs(collection(owner, `orgs/${CORP}/${path}`)));
      await assertFails(getDoc(doc(owner, `orgs/${CORP}/${path}/x`)));
      await assertFails(setDoc(doc(owner, `orgs/${CORP}/${path}/x`), { orgId: CORP }));
    }
    await assertFails(setDoc(doc(member, `orgs/${CORP}/feedbackResponses/x`), { orgId: CORP, formId: 'f1', branchId: 'cen', answers: { q1: 5 } }));
  });

  it('enquiries, referrals and Facebook leads are read and written only through their actions', async () => {
    // docs/ENQUIRIES.md: people's numbers and notes, referral codes (each names a member) and the lead forms' sealed
    // keys never reach a browser directly, not even for those who follow the branch's enquiries up.
    const owner = as('owner', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    const senior = as('senior', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
    const root = as('root', claims({}, true));
    for (const path of ['enquiries', 'enquiryFollowUps', 'enquiryStats', 'enquirySources', 'referralRewards', 'metaLeads']) {
      for (const who of [owner, senior]) {
        await assertFails(getDocs(collection(who, `orgs/${CORP}/${path}`)));
        await assertFails(getDoc(doc(who, `orgs/${CORP}/${path}/x`)));
      }
      await assertFails(setDoc(doc(owner, `orgs/${CORP}/${path}/x`), { orgId: CORP, branchId: 'cen' }));
    }
    await assertFails(getDocs(query(collection(senior, `orgs/${CORP}/enquiries`), where('branchId', '==', 'cen'))));
    // The page token, app secret and verify token, sealed: not even a Super Admin reads them from the client.
    await assertFails(getDoc(doc(root, `orgs/${CORP}/private/metaLeads`)));
    await assertFails(getDoc(doc(owner, `orgs/${CORP}/private/metaLeads`)));
    await assertFails(getDoc(doc(root, 'referralCodes/ABCD2345')));
    await assertFails(getDocs(collection(owner, 'referralCodes')));
    for (const k of ['enquiries', 'metaLeads']) await assertFails(setDoc(doc(root, `orgs/${CORP}/config/${k}`), { enabled: true }));
  });

  it('the cash book and expenses are read and written only through their actions', async () => {
    // docs/CASHBOOK.md, docs/EXPENSES.md: cash counts, handovers and bills (with who raised and decided them) reach a
    // browser only through actions that check the branch, and nothing in them is written from a browser, not even by
    // the owner or a Super Admin.
    const owner = as('owner', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    const senior = as('senior', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
    const root = as('root', claims({}, true));
    // Payments to vendors (with their TDS) and the company's bank accounts (their numbers sealed) too (docs/EXPENSES.md §4).
    // 2026-12-22: head office's petty cash waiting for a branch to confirm, and staff petty cash (docs/STAFF_CASH.md).
    const paths = ['cashBooks', 'cashEntries', 'cashDays', 'cashHandovers', 'cashCloses', 'cashTopups', 'expenses', 'expenseStats', 'billPayments', 'bankAccounts'];
    for (const path of [...paths, 'staffCash', 'staffCashTopups', 'staffCashEntries', 'staffCashRequests']) {
      for (const who of [owner, senior, root]) {
        await assertFails(getDocs(collection(who, `orgs/${CORP}/${path}`)));
        await assertFails(getDoc(doc(who, `orgs/${CORP}/${path}/x`)));
      }
      await assertFails(setDoc(doc(owner, `orgs/${CORP}/${path}/x`), { orgId: CORP, branchId: 'cen', amountMinor: 100 }));
    }
    await assertFails(getDocs(query(collection(senior, `orgs/${CORP}/cashEntries`), where('branchId', '==', 'cen'))));
    await assertFails(getDocs(query(collection(senior, `orgs/${CORP}/expenses`), where('branchId', '==', 'cen'))));
    await assertFails(getDoc(doc(senior, `orgs/${CORP}/cashEntries/x/files/y`)));
    await assertFails(getDoc(doc(senior, `orgs/${CORP}/staffCashEntries/x/files/y`)));
    // The cash limits are read like other settings, and written only by cash-saveSettings.
    await assertFails(setDoc(doc(owner, `orgs/${CORP}/config/cash`), { holdDays: 1 }));
    // The expense settings (categories and approval limits) are read like other settings, and written only by
    // expenses-saveSettings.
    await assertFails(setDoc(doc(owner, `orgs/${CORP}/config/expenses`), { limitMinor: 1 }));
    await assertFails(setDoc(doc(root, `orgs/${CORP}/config/expenses`), { limitMinor: 1 }));
  });

  it('TDS is read and written only through its actions', async () => {
    // docs/TDS.md: challans, the challan numbers taken, which deductions they paid, the returns filed and each vendor's
    // year (with its PAN) reach a browser only through tds-* actions; nothing is written from a browser.
    const owner = as('owner', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    const accountant = as('accountant', claims({ [CORP]: { r: ['ACC'], b: ['cen'] } }));
    const root = as('root', claims({}, true));
    for (const path of ['tdsChallans', 'tdsChallanKeys', 'tdsLinks', 'tdsReturns', 'vendorYears']) {
      for (const who of [owner, accountant, root]) {
        await assertFails(getDocs(collection(who, `orgs/${CORP}/${path}`)));
        await assertFails(getDoc(doc(who, `orgs/${CORP}/${path}/x`)));
      }
      await assertFails(setDoc(doc(owner, `orgs/${CORP}/${path}/x`), { orgId: CORP, branchId: 'cen', tdsMinor: 100 }));
    }
    // The TAN, PAN and sections are written only by tds-saveSettings.
    await assertFails(setDoc(doc(owner, `orgs/${CORP}/config/tds`), { deductor: { tan: 'BLRS12345C' } }));
    await assertFails(setDoc(doc(root, `orgs/${CORP}/config/tds`), { deductor: { tan: 'BLRS12345C' } }));
  });

  it('purchasing is read and written only through its actions', async () => {
    // docs/PURCHASING.md: vendors (their bank account sealed), purchase orders and their deliveries, vendor bills and the
    // month's spend reach a browser only through actions that check the branch; nothing is written from a browser.
    const owner = as('owner', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    const senior = as('senior', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
    const root = as('root', claims({}, true));
    for (const path of ['vendors', 'vendorKeys', 'purchaseOrders', 'vendorBills', 'vendorBillKeys', 'purchaseStats']) {
      for (const who of [owner, senior, root]) {
        await assertFails(getDocs(collection(who, `orgs/${CORP}/${path}`)));
        await assertFails(getDoc(doc(who, `orgs/${CORP}/${path}/x`)));
      }
      await assertFails(setDoc(doc(owner, `orgs/${CORP}/${path}/x`), { orgId: CORP, branchId: 'cen', amountMinor: 100 }));
    }
    for (const who of [owner, senior, root]) {
      await assertFails(getDocs(collection(who, `orgs/${CORP}/purchaseOrders/x/receipts`)));
      // A vendor's documents (cheque, PAN, GST certificate) are read only through vendors-document. Their records are
      // kept as `files`, apart from the employees' `documents` that HR lists across the organization.
      await assertFails(getDocs(collection(who, `orgs/${CORP}/vendors/x/files`)));
      await assertFails(getDoc(doc(who, `orgs/${CORP}/vendors/x/files/y`)));
    }
    await assertFails(getDocs(query(collection(senior, `orgs/${CORP}/purchaseOrders`), where('branchId', '==', 'cen'))));
    // The approval amounts are read like other settings, and written only by purchasing-saveSettings.
    await assertFails(setDoc(doc(owner, `orgs/${CORP}/config/purchasing`), { selfApproveMinor: 1 }));
    await assertFails(setDoc(doc(root, `orgs/${CORP}/config/purchasing`), { selfApproveMinor: 1 }));
  });

  it('upkeep tasks, branch checklists, circulars and the asset register are read and written only through their actions', async () => {
    // docs/BRANCH_OPS.md: tasks and their photos, checklist templates, schedules and runs, circulars and who acknowledged
    // them, assets with their documents and history reach a browser only through actions that check the branch (or that
    // the circular is addressed to the person); nothing is written from a browser.
    const owner = as('owner', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    const senior = as('senior', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
    const worker = as('worker', claims({ [CORP]: { r: ['EMP'], b: ['cen'] } }));
    const facility = as('facility', claims({ [CORP]: { r: ['FAC'], b: ['cen'] } }));
    const root = as('root', claims({}, true));
    // 2026-12-24 (docs/FACILITY.md): the handymen list, its mobile-number index and the branches' facility summaries too.
    const paths = ['upkeepTasks', 'handymen', 'handymanMobiles', 'upkeepSummary', 'checklistTemplates', 'checklistSchedules', 'checklistRuns', 'circulars', 'circularAcks', 'assets', 'assetEvents'];
    for (const path of paths) {
      for (const who of [owner, senior, worker, facility, root]) {
        await assertFails(getDocs(collection(who, `orgs/${CORP}/${path}`)));
        await assertFails(getDoc(doc(who, `orgs/${CORP}/${path}/x`)));
      }
      await assertFails(setDoc(doc(owner, `orgs/${CORP}/${path}/x`), { orgId: CORP, branchId: 'cen', status: 'OPEN' }));
    }
    for (const [parent, sub] of [
      ['upkeepTasks', 'photos'],
      ['upkeepTasks', 'activity'],
      ['checklistRuns', 'photos'],
      ['circulars', 'versions'],
      ['assets', 'attachments'],
    ]) {
      for (const who of [owner, senior, facility, root]) await assertFails(getDocs(collection(who, `orgs/${CORP}/${parent}/x/${sub}`)));
    }
    await assertFails(getDocs(query(collection(senior, `orgs/${CORP}/upkeepTasks`), where('branchId', '==', 'cen'))));
    await assertFails(getDocs(query(collection(facility, `orgs/${CORP}/handymen`), where('branchIds', 'array-contains', 'cen'))));
    await assertFails(getDocs(query(collection(worker, `orgs/${CORP}/circularAcks`), where('uid', '==', 'worker'))));
  });

  it('incidents, the password vault and the print kit are read and written only through their actions', async () => {
    // docs/INCIDENTS.md, VAULT.md, PRINT_KIT.md (2026-12-20): an incident's account names people and each opening is
    // audited; a vault value is sealed apart (vaultSecrets) and leaves only through vault-open, with a code whose digest
    // is kept in vaultCodes (2026-12-24, D161); the kit's files and counts go through printkit-download and -fill. Nobody
    // reads them from a browser, not even an owner or a Super Admin.
    const owner = as('owner', claims({ [CORP]: { r: ['OWN'], b: ['*'] } }));
    const hr = as('hr', claims({ [CORP]: { r: ['HR'], b: ['*'] } }));
    const senior = as('senior', claims({ [CORP]: { r: ['SLIB'], b: ['cen'] } }));
    const root = as('root', claims({}, true));
    for (const path of ['incidents', 'incidentFiles', 'incidentStats', 'vaultEntries', 'vaultSecrets', 'vaultShows', 'vaultCodes', 'printKitUse']) {
      for (const who of [owner, hr, senior, root]) {
        await assertFails(getDocs(collection(who, `orgs/${CORP}/${path}`)));
        await assertFails(getDoc(doc(who, `orgs/${CORP}/${path}/x`)));
      }
      await assertFails(setDoc(doc(owner, `orgs/${CORP}/${path}/x`), { branchId: 'cen' }));
    }
    await assertFails(getDocs(query(collection(senior, `orgs/${CORP}/incidents`), where('branchId', '==', 'cen'))));
    for (const who of [owner, senior, root]) {
      await assertFails(getDocs(collection(who, 'printKitItems')));
      await assertFails(getDoc(doc(who, 'printKitItems/x')));
      await assertFails(getDocs(collection(who, 'printKitItems/x/versions')));
    }
    await assertFails(setDoc(doc(root, 'printKitItems/x'), { title: 'Poster' }));
    // 2026-12-24 (D160): an organisation's own items (a branch's signage), the upload slots that become the files'
    // records, and the passes Storage reads are the server's alone too: a branch never reads another's own items, nor
    // a slot its upload depends on, nor writes itself a pass.
    for (const path of ['printKitItems', 'printKitItems/x/versions']) {
      for (const who of [owner, senior, root]) {
        await assertFails(getDocs(collection(who, `orgs/${CORP}/${path}`)));
        await assertFails(getDocs(query(collection(who, `orgs/${CORP}/${path}`), where('branchId', '==', 'cen'))));
      }
    }
    await assertFails(getDoc(doc(senior, `orgs/${CORP}/printKitItems/x`)));
    await assertFails(setDoc(doc(senior, `orgs/${CORP}/printKitItems/x`), { title: 'Our sign', branchId: 'cen' }));
    for (const path of ['printKitFiles', 'printKitPasses']) {
      for (const who of [owner, senior, root]) {
        await assertFails(getDocs(collection(who, path)));
        await assertFails(getDoc(doc(who, `${path}/senior_x`)));
      }
      await assertFails(getDocs(query(collection(senior, path), where('uid', '==', 'senior'))));
      await assertFails(setDoc(doc(senior, `${path}/senior_x`), { uid: 'senior', status: 'OPEN', expireAt: new Date(Date.now() + 3_600_000) }));
    }
  });
});
