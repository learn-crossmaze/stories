import type { CollectionReference } from 'firebase-admin/firestore';
import { beforeAll, describe, expect, it } from 'vitest';

import { bucket } from '../../src/catalogue/covers.js';
import { actionInfo } from '../../src/core/callable.js';
import { db } from '../../src/core/firebase.js';
import { API_ROUTES } from '../../src/routes.js';
import { call, createUser, resetEmulators, type TestUser } from './helpers.js';
import { sampleInputs } from './sampleInput.js';

/**
 * Every action refuses a signed-in person who holds no role and no membership: none answers them, and no document or
 * stored file changes while they try, but for the count of their own tries at the actions with an hourly limit (which
 * counts refused tries too, core/limits.ts). Only the actions declared open (core/callable.ts `Access.open`) are skipped, and
 * the list of those is pinned here, so making one more open is a decision someone reads. A new action that forgets
 * its permission check fails here. In production the pipeline refuses a handler that decided nothing: a command
 * before anything commits, a query only by withholding its answer (what it already wrote or asked of another service
 * stays done, unless it called `actor.assertDecided()` first). Calls to other services are not seen here: the
 * emulators have no gateway or courier set up. Synthetic data only.
 */

const OPEN = [
  'copies-availability',
  'copies-availabilityMany',
  'me-join',
  'me-joinOptions',
  'me-overview',
  'platform-bootstrapSuperAdmin',
  'users-ensureProfile',
];

const ORG = 'org_probe';
const A = 'branch_a';
const B = 'branch_b';
/** Records the inputs name by id, so a handler gets past "not found" to its permission check. */
const IDS: Record<string, string> = {
  orgId: ORG,
  branchId: A,
  homeBranchId: A,
  fromBranchId: A,
  toBranchId: B,
  memberId: 'mem_1',
  guardianMemberId: 'mem_1',
  bookId: 'book_1',
  copyId: 'copy_1',
  planId: 'plan_1',
  subscriptionId: 'sub_1',
  deliveryId: 'del_1',
  reservationId: 'res_1',
  loanId: 'loan_1',
  employeeId: 'emp_1',
  transferId: 'tr_1',
  paymentId: 'pay_1',
  refundId: 'pay_1',
  paymentRequestId: 'preq_1',
  adjustmentId: 'adj_1',
  correctionId: 'corr_1',
  leaveId: 'leave_1',
  offerId: 'offer_1',
  templateId: 'tpl_1',
  documentId: 'doc_1',
  typeId: 'type_1',
  shiftId: 'shift_1',
  designationId: 'des_1',
  departmentId: 'dep_1',
  locationId: 'loc_1',
  roleId: 'role_1',
  formId: 'form_1',
  actionId: 'act_1',
};
/** Inputs whose fields depend on each other, beyond what `sampleInput` makes up field by field. */
const OVERRIDES: Record<string, Record<string, unknown>> = {
  'shifts-save': { start: '09:00', end: '17:00' },
  'salary-save': { earnings: [{ code: 'BASIC', name: 'Basic pay', amount: 20000 }] },
  // An empty change would be refused or done with nothing written either way: name a switch, so the probe would see a write.
  'modules-set': { states: { desk: 'OFF' } },
  'orgs-setBranding': { color: null },
  'shifts-setBranchTimings': { timings: null },
  // A slide id as the Training hub sends it (help/decks.ts), so a probe that got through would show as a write.
  'training-seen': { deck: 'desk', slides: [{ id: 'task:issue-books-to-a-member:1', hash: 'abc123' }] },
  // An answer that fits the probe form's one question, so only the check of who is answering can refuse it.
  'me-feedbackAnswer': { answers: { q1: 4 } },
  // A week is named by its Monday.
  ...Object.fromEntries(
    ['reviews-get', 'reviews-start', 'reviews-refreshFigures', 'reviews-save', 'reviews-close', 'reviews-reopen', 'reviews-addAction'].map((a) => [a, { week: '2026-11-16' }]),
  ),
};

/** Every document an id above names, each at its own branch (A) with whatever a handler reads before its check. */
async function seed() {
  const common = {
    orgId: ORG, branchId: A, homeBranchId: A, currentBranchId: A, fromBranchId: A, toBranchId: B,
    memberId: IDS.memberId, employeeId: IDS.employeeId, subscriptionId: IDS.subscriptionId, bookId: IDS.bookId,
    name: 'Probe record', fullName: 'Probe Person', code: 'PRB-1', status: 'ACTIVE', createdAt: new Date(),
  };
  const at = (path: string, data: Record<string, unknown> = {}) => db.doc(path).set({ ...common, ...data });
  const org = (path: string, data: Record<string, unknown> = {}) => at(`orgs/${ORG}/${path}`, data);
  await at(`orgs/${ORG}`, { name: 'Probe Library', type: 'CORPORATE' });
  await Promise.all([
    org(`branches/${A}`, { name: 'Probe A', delivery: { enabled: true } }),
    org(`branches/${B}`, { name: 'Probe B' }),
    org(`members/${IDS.memberId}`, { accountHolderUid: 'someone-else', audience: 'ADULT' }),
    at(`books/${IDS.bookId}`, { title: 'Probe Title' }),
    org(`copies/${IDS.copyId}`, { status: 'AVAILABLE' }),
    org(`plans/${IDS.planId}`),
    org(`subscriptions/${IDS.subscriptionId}`, { status: 'PENDING_PAYMENT' }),
    org(`deliveries/${IDS.deliveryId}`, { status: 'OUT', rider: { uid: 'someone-else' }, sent: [], collected: [] }),
    org(`reservations/${IDS.reservationId}`, { status: 'WAITING' }),
    org(`loans/${IDS.loanId}`),
    org(`employees/${IDS.employeeId}`, { uid: 'someone-else' }),
    org(`employees/${IDS.employeeId}/documents/${IDS.documentId}`, { status: 'PENDING', uploadedBy: 'someone-else' }),
    org(`transfers/${IDS.transferId}`, { status: 'DRAFT' }),
    org(`payments/${IDS.paymentId}`),
    org(`paymentRequests/${IDS.paymentRequestId}`, { status: 'OPEN' }),
    org(`depositAdjustments/${IDS.adjustmentId}`, { status: 'PENDING' }),
    org(`attendanceCorrections/${IDS.correctionId}`, { status: 'PENDING', employeeUid: 'someone-else' }),
    org(`leaveRequests/${IDS.leaveId}`, { status: 'PENDING', employeeUid: 'someone-else' }),
    org(`offerLetters/${IDS.offerId}`, { status: 'RELEASED', employeeUid: 'someone-else' }),
    org(`letterTemplates/${IDS.templateId}`),
    org(`documentTypes/${IDS.typeId}`),
    org(`leaveTypes/${IDS.typeId}`),
    org(`shifts/${IDS.shiftId}`),
    org(`designations/${IDS.designationId}`),
    org(`departments/${IDS.departmentId}`),
    org(`locations/${IDS.locationId}`),
    at(`roles/${IDS.roleId}`, { permissions: ['books.view'], branchIds: ['*'] }),
    org(`feedbackForms/${IDS.formId}`, {
      title: 'Probe form', intro: '', branchIds: [A], audience: 'ANYONE', closesOn: null, version: 1, status: 'PUBLISHED',
      questions: [{ key: 'q1', kind: 'RATING', label: 'How was it?', required: true, options: [] }],
    }),
    org(`branchReviews/${A}__2026-11-16`, { week: '2026-11-16', status: 'OPEN', version: 1, agenda: [], minutes: '', attendees: '', figures: null, snapshot: null }),
    org(`reviewActions/${IDS.actionId}`, { text: 'Probe action', owner: { uid: null, name: 'Someone' }, dueOn: '2026-11-20', status: 'OPEN', raisedWeek: '2026-11-16', doneWeek: null, note: '' }),
  ]);
}

interface Outcome {
  action: string;
  /** The input sent, as text (actions taking a choice such as `kind` are called once for each). */
  input: string;
  /** `ok` if it answered, else the reason it refused. */
  outcome: string;
}

/** Every document in the database and every stored file, each with when it last changed. */
async function everything(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (cols: CollectionReference[]): Promise<void> => {
    for (const col of cols) {
      const [docs, refs] = await Promise.all([col.get(), col.listDocuments()]);
      for (const d of docs.docs) out.set(d.ref.path, d.updateTime.toDate().toISOString());
      // Every document id, also those that exist only as the parent of a subcollection.
      for (const ref of refs) await walk(await ref.listCollections());
    }
  };
  await walk(await db.listCollections());
  const [files] = await bucket().getFiles();
  for (const f of files) out.set(`storage:${f.name}`, String(f.metadata.generation));
  return out;
}

/** The action whose hourly limit counts `uid`'s tries in this document (`rateLimits/{action}:uid:{uid}@{hour}`), if it is one. */
const triesCounted = (path: string, uid: string) => new RegExp(`^rateLimits/([A-Za-z]+-[A-Za-z]+):uid:${uid}@`).exec(path)?.[1];

/** What changed between two `everything()` listings: paths added, removed or rewritten. */
function changes(before: Map<string, string>, after: Map<string, string>): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((p) => before.get(p) !== after.get(p)).sort();
}

/** What each action did when the person with no role called it. */
async function probe(nobody: TestUser) {
  const outcomes: Outcome[] = [];
  for (const [action, fn] of Object.entries(API_ROUTES)) {
    const info = actionInfo(fn)!;
    if (info.open) continue;
    for (const input of sampleInputs(info.input, IDS, OVERRIDES[action])) {
      let outcome = 'ok';
      try {
        await call(fn, nobody, input, info.kind === 'command' ? undefined : null);
      } catch (e) {
        const err = e as { details?: { reason?: string }; code?: string };
        outcome = err.details?.reason ?? err.code ?? 'error';
      }
      outcomes.push({ action, input: JSON.stringify(input), outcome });
    }
  }
  return outcomes;
}

let nobody: TestUser;
let outcomes: Outcome[];
let changed: string[];

beforeAll(async () => {
  await resetEmulators();
  await seed();
  nobody = await createUser('nobody@stories.test');
  const before = await everything();
  outcomes = await probe(nobody);
  changed = changes(before, await everything());
}, 300_000);

describe('every action checks who is asking', () => {
  it('the actions that answer anyone signed in are exactly the ones declared open, each saying why', () => {
    const open = Object.entries(API_ROUTES).filter(([, fn]) => actionInfo(fn)?.open);
    expect(open.map(([action]) => action).sort()).toEqual(OPEN);
    for (const [action, fn] of open) expect(actionInfo(fn)!.open!.length, action).toBeGreaterThan(20);
  });

  it('the probe reaches every handler: each made-up input passes the action’s own validation', () => {
    const invalid = Object.entries(API_ROUTES)
      .filter(([, fn]) => !actionInfo(fn)!.open)
      .filter(([action, fn]) => !actionInfo(fn)!.input.safeParse(sampleInputs(actionInfo(fn)!.input, IDS, OVERRIDES[action])[0]).success)
      .map(([action]) => action);
    expect(invalid).toEqual([]);
    expect(new Set(outcomes.map((o) => o.action)).size).toBe(Object.keys(API_ROUTES).length - OPEN.length);
    expect(outcomes.length).toBeGreaterThan(190);
  });

  it('a signed-in person with no role and no membership gets nothing from any other action', () => {
    expect(outcomes.filter((o) => o.outcome === 'ok').map((o) => `${o.action} ${o.input}`)).toEqual([]);
  });

  it('every action refuses them by a decision of its own, never by the pipeline catching a handler that checked nothing', () => {
    expect(outcomes.filter((o) => o.outcome === 'NO_ACCESS_CHECK').map((o) => `${o.action} ${o.input}`)).toEqual([]);
  });

  it('nothing changed while they tried: no document written, changed or deleted, no file stored or removed', () => {
    // Bar one thing: a try at an action with an hourly limit counts, refused or not (core/limits.ts). That count, kept
    // under their own uid, is all such a refused try writes, and every limited action they tried kept one.
    const counts = changed.filter((p) => triesCounted(p, nobody.uid));
    expect(changed.filter((p) => !counts.includes(p))).toEqual([]);
    const limited = Object.entries(API_ROUTES).filter(([, fn]) => actionInfo(fn)!.limit && !actionInfo(fn)!.open).map(([action]) => action);
    expect(limited.length).toBeGreaterThan(5);
    expect([...new Set(counts.map((p) => triesCounted(p, nobody.uid)))].sort()).toEqual(limited.sort());
  });
});
