import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as catalog from '../../src/catalogue/books.js';
import { isbn13CheckDigit } from '../../src/catalogue/isbn.js';
import { db } from '../../src/core/firebase.js';
import { clearNotifySettingsCache } from '../../src/core/notifySettings.js';
import { bucket } from '../../src/core/storage.js';
import { dateKeyIST } from '../../src/core/time.js';
import * as fns from '../../src/index.js';
import { deliverEmail } from '../../src/messaging/email.js';
import { logOnlyEmail } from '../../src/messaging/emailProvider.js';
import * as emailSettings from '../../src/messaging/emailSettings.js';
import * as notifications from '../../src/messaging/notifications.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { gstinCheck } from '../../src/purchasing/model.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

/**
 * Purchasing (docs/PURCHASING.md): vendors (no two with one GSTIN or phone, the bank account sealed), purchase orders
 * numbered for the organization and approved by their total (approved as sent, the branch, all branches; never one's
 * own), sent to the vendor (by email with the PDF where email is on, or by hand), books received against an order's
 * lines through Receive books (two desks at once included), other items on the order, vendor bills checked against
 * what came, and the reports. Who may, who may not, another branch, refusals in plain words, replays, wrong states and
 * the audit entries. Synthetic data only.
 */

let sa: TestUser, owner: TestUser, ownerC: TestUser, seniorC: TestUser, seniorN: TestUser, librarian: TestUser, librarian2: TestUser, finance: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string, bookA: string, bookB: string;
const TODAY = dateKeyIST(new Date());
const YEAR = TODAY.slice(0, 4);
const isbn = (first12: string) => first12 + isbn13CheckDigit(first12);
const [A, B, NEW_ISBN] = ['978014044913', '978000000011', '978000000022'].map(isbn);
const gstin = (first14: string) => first14 + gstinCheck(first14);
const GSTIN_1 = gstin('29ABCDE1234F1Z');
const GSTIN_2 = gstin('27PQRSX5678K1Z');

const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { orgId: org, email: u.email, roles, branchIds });
const api = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser, requestId: string | null = randomUUID()) =>
  call<R>(fns.api, by, { action, orgId: org, ...data, ...(requestId ? { requestId } : {}) }, null);
const ask = <R = unknown>(action: string, data: Record<string, unknown>, by: TestUser) => api<R>(action, data, by, null);

async function refusal(p: Promise<unknown>): Promise<{ reason: string; message: string; issues: { path: string }[] }> {
  try {
    await p;
  } catch (e) {
    const err = e as { details?: { reason?: string; issues?: { path: string }[] }; code?: string; message: string };
    return { reason: err.details?.reason ?? err.code ?? 'error', message: err.message, issues: err.details?.issues ?? [] };
  }
  throw new Error('expected the call to fail');
}
const reasonOf = (r: PromiseSettledResult<unknown>) => ((r as PromiseRejectedResult).reason as { details?: { reason?: string } }).details?.reason;

const vendor = (over: Record<string, unknown> = {}, by: TestUser = owner, requestId?: string) =>
  api<{ vendorId: string }>(
    'vendors-save',
    { name: 'Lotus Book Distributors', contactName: 'Ravi', phone: '98765 43210', email: 'orders@lotus.test', gstin: GSTIN_1, address, paymentTermsDays: 30, ...over },
    by,
    requestId,
  );

interface Saved {
  orderId: string;
  number: string;
  status: string;
}
const bookLine = (bookId: string, quantity: number, unitPriceMinor: number, over: Record<string, unknown> = {}) => ({ kind: 'BOOK', bookId, title: 'From the catalogue', quantity, unitPriceMinor, ...over });
const raise = (by: TestUser, vendorId: string, lines: unknown[], over: Record<string, unknown> = {}, requestId?: string) =>
  api<Saved>('purchasing-save', { branchId: cen, vendorId, orderDate: TODAY, lines, submit: true, ...over }, by, requestId);
const order = async (id: string) => (await db.doc(`orgs/${org}/purchaseOrders/${id}`).get()).data()!;
const notices = async (u: TestUser, kind: string) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', kind).get()).docs.map((d) => d.data());
const copiesOf = async (bookId: string) => (await db.collection(`orgs/${org}/copies`).where('bookId', '==', bookId).get()).docs;
const receive = (by: TestUser, orderId: string, items: unknown[], over: Record<string, unknown> = {}) =>
  api<{ copies: number; order: { number: string; status: string; received: { lineId: string; quantity: number; excess: number }[] } | null; newTitles: { bookId: string; isbn: string }[] }>(
    'copies-receive',
    { branchId: cen, purchaseOrderId: orderId, items, ...over },
    by,
  );

beforeEach(async () => {
  await resetEmulators();
  clearNotifySettingsCache();
  logOnlyEmail.reset();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, ownerC, seniorC, seniorN, librarian, librarian2, finance, stranger] = await Promise.all(
    ['owner', 'ownerc', 'slc', 'sln', 'lib', 'lib2', 'fin', 'stranger'].map((n) => createUser(`${n}@stories.test`)),
  );
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(ownerC, ['BRANCH_OWNER'], [cen]);
  await give(seniorC, ['SENIOR_LIBRARIAN'], [cen]);
  await give(seniorN, ['SENIOR_LIBRARIAN'], [nth]);
  await give(librarian, ['LIBRARIAN'], [cen]);
  await give(librarian2, ['LIBRARIAN'], [cen]);
  await give(finance, ['FINANCE_ADMIN'], ['*']);
  const { id: bond } = await call<{ id: string }>(catalog.authors.create, sa, { name: 'Ruskin Bond' });
  const title = (t: string, i: string) => call<{ bookId: string }>(catalog.create, sa, { title: t, isbn: i, authorIds: [bond], language: 'en', genres: ['FICTION'], ageGroup: 'ADULTS', readingLevel: 'INTERMEDIATE' });
  bookA = (await title('The Blue Umbrella', A)).bookId;
  bookB = (await title('Rusty Runs Away', B)).bookId;
});
afterEach(() => vi.restoreAllMocks());

describe('vendors', () => {
  it('are kept by those who manage purchasing for all branches; no two share a GSTIN or phone; the bank account is sealed', async () => {
    const requestId = randomUUID();
    const first = await vendor({ bank: { accountName: 'Lotus Books', bankName: 'HDFC Bank', ifsc: 'hdfc0001234', accountNumber: '50100012345678' } }, owner, requestId);
    expect(await vendor({ bank: { accountName: 'Lotus Books', bankName: 'HDFC Bank', ifsc: 'hdfc0001234', accountNumber: '50100012345678' } }, owner, requestId)).toEqual(first);
    expect((await db.collection(`orgs/${org}/vendors`).get()).size).toBe(1);
    const stored = (await db.doc(`orgs/${org}/vendors/${first.vendorId}`).get()).data()!;
    expect(stored.bank).toMatchObject({ ifsc: 'HDFC0001234', last4: '5678' });
    expect(stored.bank.account).toMatch(/^v1:/);
    expect(JSON.stringify(stored)).not.toContain('50100012345678');

    // Anyone who sees purchasing picks from them; nobody sees more than the last digits.
    const list = await ask<{ vendors: { bank: Record<string, string> }[]; canManage: boolean }>('vendors-list', {}, librarian);
    expect(list.canManage).toBe(false);
    expect(list.vendors[0].bank).toEqual({ accountName: 'Lotus Books', bankName: 'HDFC Bank', ifsc: 'HDFC0001234', last4: '5678' });
    expect(await failure(ask('vendors-list', {}, stranger))).toBe('FORBIDDEN');

    // A branch's own people don't change the organization's list.
    expect(await failure(vendor({ name: 'Branch vendor', phone: '91234 56789', gstin: '' }, seniorC))).toBe('FORBIDDEN');
    expect(await failure(vendor({ name: 'Branch vendor', phone: '91234 56789', gstin: '' }, ownerC))).toBe('FORBIDDEN');

    // Duplicates, at their field: the same GSTIN, or the same phone written another way.
    const sameGstin = await refusal(vendor({ name: 'Lotus again', phone: '91234 56789' }));
    expect(sameGstin).toMatchObject({ reason: 'DUPLICATE_VENDOR', message: 'Lotus Book Distributors already has this GSTIN. Open that vendor instead.' });
    expect(sameGstin.issues.map((i) => i.path)).toEqual(['gstin']);
    const samePhone = await refusal(vendor({ name: 'Lotus again', gstin: GSTIN_2, phone: '+91 9876543210' }));
    expect(samePhone).toMatchObject({ reason: 'DUPLICATE_VENDOR' });
    expect(samePhone.issues.map((i) => i.path)).toEqual(['phone']);
    const badGstin = await refusal(vendor({ name: 'Typo', phone: '91234 56789', gstin: `${GSTIN_2.slice(0, 14)}${GSTIN_2[14] === 'A' ? 'B' : 'A'}` }));
    expect(badGstin).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('This GSTIN isn’t right') });

    // Changing it keeps the account (left empty) and moves its keys with it.
    await vendor({ vendorId: first.vendorId, phone: '080 2345 6789', bank: { accountName: 'Lotus Books', bankName: 'HDFC Bank', ifsc: 'HDFC0001234', accountNumber: '' } });
    expect((await db.doc(`orgs/${org}/vendors/${first.vendorId}`).get()).get('bank.account')).toBe(stored.bank.account);
    const second = await vendor({ name: 'Paper Mart', phone: '98765 43210', gstin: GSTIN_2, email: '' });
    expect(second.vendorId).not.toBe(first.vendorId);

    const [created] = await expectDetailsApart(org, 'vendor.create', 'purchasing.view');
    expect(created.branchId).toBeNull();
    expect(created.after).toMatchObject({ bank: 'HDFC0001234 ••••5678', bankChanged: true });
    expect(JSON.stringify(await auditEntries(org, 'vendor.update'))).not.toContain('50100012345678');

    await api('vendors-setStatus', { vendorId: second.vendorId, status: 'INACTIVE' }, finance);
    expect((await refusal(raise(seniorC, second.vendorId, [{ kind: 'OTHER', title: 'Paper', quantity: 1, unitPriceMinor: 100 }]))).reason).toBe('VENDOR_INACTIVE');
    expect(await auditEntries(org, 'vendor.deactivate')).toHaveLength(1);
  });
});

describe('purchase orders', () => {
  it('are raised at the branch, numbered for the organization, with their lines’ discount and GST worked out', async () => {
    const { vendorId } = await vendor();
    const lines = [
      bookLine(bookA, 30, 25000, { discountBp: 1000, title: 'ignored: the catalogue’s own title is kept' }),
      { kind: 'BOOK', isbn: NEW_ISBN, title: 'A new title', author: 'New Writer', quantity: 2, unitPriceMinor: 19900 },
      { kind: 'OTHER', title: 'Book covers (roll)', quantity: 4, unitPriceMinor: 12550, gstBp: 1800 },
    ];
    const requestId = randomUUID();
    const draft = await raise(seniorC, vendorId, lines, { submit: false }, requestId);
    expect(await raise(seniorC, vendorId, lines, { submit: false }, requestId)).toEqual(draft);
    expect(draft).toMatchObject({ number: `PO-${YEAR}-00001`, status: 'DRAFT' });
    const o = await order(draft.orderId);
    expect(o.lines.map((l: { lineId: string; title: string }) => [l.lineId, l.title])).toEqual([['L1', 'The Blue Umbrella'], ['L2', 'A new title'], ['L3', 'Book covers (roll)']]);
    // 30 × ₹250 less 10% = ₹6,750; 2 × ₹199 = ₹398; 4 × ₹125.50 = ₹502 + 18% GST ₹90.36 = ₹592.36.
    expect(o.lines.map((l: { totalMinor: number }) => l.totalMinor)).toEqual([675000, 39800, 59236]);
    expect(o.totals).toEqual({ grossMinor: 840000, discountMinor: 75000, taxableMinor: 765000, gstMinor: 9036, totalMinor: 774036 });
    expect(o.vendor).toMatchObject({ id: vendorId, name: 'Lotus Book Distributors', gstin: GSTIN_1, paymentTermsDays: 30 });

    expect(await failure(raise(librarian, vendorId, lines))).toBe('FORBIDDEN');
    expect(await failure(raise(seniorN, vendorId, lines))).toBe('FORBIDDEN');
    expect(await failure(raise(stranger, vendorId, lines))).toBe('FORBIDDEN');
    const twice = await refusal(raise(seniorC, vendorId, [bookLine(bookA, 1, 100), bookLine(bookA, 2, 100)]));
    expect(twice).toMatchObject({ reason: 'INVALID_INPUT', message: expect.stringContaining('This book is on the order twice') });
    expect((await refusal(raise(seniorC, vendorId, [{ kind: 'BOOK', isbn: '9780000000000', title: 'Bad', quantity: 1, unitPriceMinor: 100 }]))).message).toContain('Pick the book from the catalogue, or give its ISBN.');
    // Numbers go on for the organization, whichever branch raises it.
    expect((await raise(seniorN, vendorId, [bookLine(bookB, 1, 100)], { branchId: nth, submit: false })).number).toBe(`PO-${YEAR}-00002`);

    // Only the person who raised a draft changes it.
    expect(await failure(raise(ownerC, vendorId, lines, { orderId: draft.orderId }))).toBe('FORBIDDEN');
    const sent = await raise(seniorC, vendorId, lines, { orderId: draft.orderId });
    expect(sent).toMatchObject({ orderId: draft.orderId, number: `PO-${YEAR}-00001`, status: 'PENDING' });
    expect((await refusal(raise(seniorC, vendorId, lines, { orderId: draft.orderId }))).reason).toBe('NOT_DRAFT');
    const [submitted] = await expectDetailsApart(org, 'purchase.submit', 'purchasing.view');
    expect(submitted.after).toMatchObject({ number: `PO-${YEAR}-00001`, status: 'PENDING', level: 'BRANCH', totalMinor: 774036 });
    expect(await auditEntries(org, 'purchase.create')).toHaveLength(2);
  });

  it('are approved by their total: as sent up to the self-approval amount, the branch up to its limit, all branches above; never one’s own', async () => {
    const { vendorId } = await vendor();
    // ₹40 × 100 = ₹4,000: within the ₹5,000 approved as sent.
    const small = await raise(seniorC, vendorId, [bookLine(bookA, 100, 4000)]);
    expect(small.status).toBe('APPROVED');
    expect(await order(small.orderId)).toMatchObject({ approval: { level: 'NONE' }, decidedBy: { uid: seniorC.uid } });

    // ₹200 × 100 = ₹20,000: the branch's approvers decide, and they are the ones told.
    const branchLevel = await raise(seniorC, vendorId, [bookLine(bookA, 100, 20000)]);
    expect(branchLevel.status).toBe('PENDING');
    expect(await notices(ownerC, 'purchase.submitted')).toHaveLength(1);
    expect(await notices(finance, 'purchase.submitted')).toHaveLength(0);
    expect(await notices(seniorC, 'purchase.submitted')).toHaveLength(0);
    expect((await ask<{ orders: { orderId: string }[] }>('purchasing-toApprove', {}, ownerC)).orders.map((o) => o.orderId)).toEqual([branchLevel.orderId]);
    expect(await failure(api('purchasing-approve', { orderId: branchLevel.orderId }, seniorC))).toBe('FORBIDDEN');
    expect(await failure(api('purchasing-approve', { orderId: branchLevel.orderId }, seniorN))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    await api('purchasing-approve', { orderId: branchLevel.orderId, note: 'Fine' }, ownerC, requestId);
    await api('purchasing-approve', { orderId: branchLevel.orderId, note: 'Fine' }, ownerC, requestId);
    expect(await order(branchLevel.orderId)).toMatchObject({ status: 'APPROVED', decidedBy: { uid: ownerC.uid }, decisionNote: 'Fine' });
    expect(await notices(seniorC, 'purchase.approved')).toHaveLength(1);
    expect((await refusal(api('purchasing-approve', { orderId: branchLevel.orderId }, finance))).reason).toBe('ALREADY_DECIDED');
    expect(await auditEntries(org, 'purchase.approve')).toHaveLength(1);

    // ₹600 × 100 = ₹60,000: above the branch's limit, so only those for all branches; never one's own.
    const big = await raise(owner, vendorId, [bookLine(bookA, 100, 60000)]);
    expect(await order(big.orderId)).toMatchObject({ status: 'PENDING', approval: { level: 'ORG' } });
    expect(await refusal(api('purchasing-approve', { orderId: big.orderId }, ownerC))).toMatchObject({ reason: 'ABOVE_LIMIT' });
    expect((await refusal(api('purchasing-approve', { orderId: big.orderId }, owner))).reason).toBe('OWN_ORDER');
    // Sent back with a reason: a draft again, which its writer changes and sends again.
    expect(await failure(api('purchasing-sendBack', { orderId: big.orderId, reason: '' }, finance))).toBe('INVALID_INPUT');
    await api('purchasing-sendBack', { orderId: big.orderId, reason: 'Order fewer copies' }, finance);
    expect(await order(big.orderId)).toMatchObject({ status: 'DRAFT', decisionNote: 'Order fewer copies' });
    expect(await notices(owner, 'purchase.sentBack')).toHaveLength(1);
    await raise(owner, vendorId, [bookLine(bookA, 50, 60000)], { orderId: big.orderId });
    // Two approvers at once: one decides.
    const both = await Promise.allSettled([api('purchasing-approve', { orderId: big.orderId }, finance), api('purchasing-sendBack', { orderId: big.orderId, reason: 'Not now' }, sa)]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(both.find((r) => r.status === 'rejected')!)).toBe('ALREADY_DECIDED');

    // The thresholds are the organization's setting; an order already sent keeps its level.
    expect(await failure(api('purchasing-saveSettings', { selfApproveMinor: 0, branchLimitMinor: 100000, billToleranceMinor: 0 }, ownerC))).toBe('FORBIDDEN');
    expect((await refusal(api('purchasing-saveSettings', { selfApproveMinor: 200000, branchLimitMinor: 100000, billToleranceMinor: 0 }, owner))).message).toContain('can’t be more than the branch’s limit');
    await api('purchasing-saveSettings', { selfApproveMinor: 0, branchLimitMinor: 100000, billToleranceMinor: 0, gstin: GSTIN_2, terms: 'Deliver before noon.' }, owner);
    expect((await raise(seniorC, vendorId, [bookLine(bookA, 1, 4000)])).status).toBe('PENDING');
    const [config] = await auditEntries(org, 'config.purchasing');
    expect(config.after).toMatchObject({ selfApproveMinor: 0, gstin: GSTIN_2 });
  });

  it('are sent to the vendor by email with the PDF where email is on, or marked as sent by hand', async () => {
    const { vendorId } = await vendor();
    const po = await raise(seniorC, vendorId, [bookLine(bookA, 2, 25000)]);
    // The PDF, on the organization's letterhead, for anyone who sees the branch's purchasing.
    const pdf = await ask<{ fileName: string; content: string }>('purchasing-pdf', { orderId: po.orderId }, librarian);
    expect(pdf.fileName).toBe(`${po.number}.pdf`);
    expect(Buffer.from(pdf.content, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(await failure(ask('purchasing-pdf', { orderId: po.orderId }, seniorN))).toBe('FORBIDDEN');

    // Email isn't set up: refused in plain words, nothing changes.
    expect(await refusal(api('purchasing-send', { orderId: po.orderId, method: 'EMAIL' }, seniorC))).toMatchObject({ reason: 'EMAIL_OFF' });
    expect((await order(po.orderId)).status).toBe('APPROVED');
    await call(emailSettings.saveSettings, sa, { enabled: true, fromName: 'Stories', fromAddress: 'notifications@stories.test', apiKey: 'zm-token-123' });
    expect((await refusal(api('purchasing-send', { orderId: po.orderId, method: 'EMAIL' }, seniorC))).reason).toBe('EMAIL_OFF');
    await call(notifications.set, owner, { orgId: org, branchId: null, events: { purchase_order_vendor: { email: true } } });
    expect(await failure(api('purchasing-send', { orderId: po.orderId, method: 'EMAIL' }, librarian))).toBe('FORBIDDEN');
    const requestId = randomUUID();
    const sent = await api<{ status: string; emailed: boolean; to: string }>('purchasing-send', { orderId: po.orderId, method: 'EMAIL' }, seniorC, requestId);
    expect(sent).toMatchObject({ status: 'SENT', emailed: true, to: 'orders@lotus.test' });
    await api('purchasing-send', { orderId: po.orderId, method: 'EMAIL' }, seniorC, requestId);
    const o = await order(po.orderId);
    expect(o).toMatchObject({ status: 'SENT', sent: { method: 'EMAIL', to: 'orders@lotus.test' }, pdf: { path: `purchasing/${org}/${po.orderId}/${po.number}.pdf` } });
    expect((await bucket().file(o.pdf.path).exists())[0]).toBe(true);
    const outbox = (await db.collection(`orgs/${org}/emailOutbox`).get()).docs;
    expect(outbox).toHaveLength(1);
    expect(outbox[0].data()).toMatchObject({ event: 'purchase_order_vendor', to: { email: 'orders@lotus.test', name: 'Lotus Book Distributors' }, attachment: { path: o.pdf.path, contentType: 'application/pdf' } });
    expect(await deliverEmail(org, outbox[0].id)).toBe('SENT');
    expect(logOnlyEmail.sent).toHaveLength(1);
    expect(logOnlyEmail.sent[0]).toMatchObject({ to: 'orders@lotus.test', subject: `Purchase order ${po.number} from Stories Corporate` });
    expect(logOnlyEmail.sent[0].attachments?.[0]).toMatchObject({ name: `${po.number}.pdf`, contentType: 'application/pdf' });
    expect(Buffer.from(logOnlyEmail.sent[0].attachments![0].content, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(logOnlyEmail.sent[0].html).not.toContain('Open in Stories');
    const [audit] = await expectDetailsApart(org, 'purchase.send', 'purchasing.view');
    expect(audit.after).toMatchObject({ method: 'EMAIL', to: 'orders@lotus.test' });

    // A vendor without an email: by hand only.
    const noEmail = await vendor({ name: 'Walk-in seller', phone: '91234 56789', gstin: '', email: '' });
    const other = await raise(seniorC, noEmail.vendorId, [bookLine(bookB, 1, 25000)]);
    expect(await refusal(api('purchasing-send', { orderId: other.orderId, method: 'EMAIL' }, seniorC))).toMatchObject({ reason: 'NO_VENDOR_EMAIL' });
    expect(await api('purchasing-send', { orderId: other.orderId, method: 'MANUAL' }, seniorC)).toMatchObject({ status: 'SENT', emailed: false });
    // A draft can't be sent.
    const draft = await raise(seniorC, vendorId, [bookLine(bookB, 1, 100)], { submit: false });
    expect((await refusal(api('purchasing-send', { orderId: draft.orderId, method: 'MANUAL' }, seniorC))).reason).toBe('NOT_PENDING');
  });
});

describe('receiving books against an order', () => {
  let lotus: string | null = null;
  beforeEach(() => {
    lotus = null;
  });
  async function placed(lines: unknown[]) {
    lotus ??= (await vendor()).vendorId;
    const po = await raise(seniorC, lotus, lines);
    expect(po.status).toBe('APPROVED');
    return po;
  }

  it('counts the books on their lines, adds the copies as before, and moves the order to partly or fully received', async () => {
    const po = await placed([bookLine(bookA, 3, 100), { kind: 'BOOK', isbn: NEW_ISBN, title: 'A new title', author: 'New Writer', quantity: 2, unitPriceMinor: 100 }, { kind: 'OTHER', title: 'Covers', quantity: 5, unitPriceMinor: 100 }]);
    const first = await receive(librarian, po.orderId, [{ bookId: bookA, quantity: 2, acquisitionCostMinor: 100, poLineId: 'L1' }]);
    expect(first.copies).toBe(2);
    expect(first.order).toMatchObject({ number: po.number, status: 'PARTLY_RECEIVED', received: [{ lineId: 'L1', quantity: 2, excess: 0 }] });
    const copies = await copiesOf(bookA);
    expect(copies.map((c) => c.get('purchaseOrder'))).toEqual([{ orderId: po.orderId, number: po.number }, { orderId: po.orderId, number: po.number }]);
    expect((await order(po.orderId)).lines[0]).toMatchObject({ receivedQty: 2, quantity: 3 });
    const [audit] = await expectDetailsApart(org, 'purchase.receive', 'purchasing.view');
    expect(audit.after).toMatchObject({ status: 'PARTLY_RECEIVED', source: 'COPIES' });
    expect((await auditEntries(org, 'copies.receive'))[0].after).toMatchObject({ purchaseOrder: po.number });

    // A new ISBN on the order becomes a title when it comes, and its line learns it.
    const book = { isbn: NEW_ISBN, title: 'A new title', authors: ['New Writer'], publisher: null, language: 'en', genres: ['FICTION'], ageGroup: 'ADULTS', readingLevel: 'INTERMEDIATE' };
    const second = await receive(seniorC, po.orderId, [{ book, quantity: 2, acquisitionCostMinor: 100, poLineId: 'L2' }, { bookId: bookA, quantity: 1, acquisitionCostMinor: 100, poLineId: 'L1' }]);
    expect((await order(po.orderId)).lines[1]).toMatchObject({ bookId: second.newTitles[0].bookId, receivedQty: 2 });
    // The books are all in; the other items are still to come.
    expect(second.order!.status).toBe('PARTLY_RECEIVED');
    expect(await failure(api('purchasing-receiveItems', { orderId: po.orderId, lines: [{ lineId: 'L3', quantity: 5 }] }, librarian))).toBe('FORBIDDEN');
    expect((await refusal(api('purchasing-receiveItems', { orderId: po.orderId, lines: [{ lineId: 'L1', quantity: 1 }] }, seniorC))).reason).toBe('ORDER_LINE_MISMATCH');
    await api('purchasing-receiveItems', { orderId: po.orderId, lines: [{ lineId: 'L3', quantity: 5 }], note: 'In two boxes' }, seniorC);
    expect((await order(po.orderId)).status).toBe('RECEIVED');
    const receipts = await db.collection(`orgs/${org}/purchaseOrders/${po.orderId}/receipts`).get();
    expect(receipts.docs.map((r) => r.get('source')).sort()).toEqual(['COPIES', 'COPIES', 'ITEMS']);

    // Nothing more is received against a received order; it is closed.
    expect((await refusal(receive(librarian, po.orderId, [{ bookId: bookA, quantity: 1, acquisitionCostMinor: 100, poLineId: 'L1' }]))).reason).toBe('ORDER_NOT_OPEN');
    await api('purchasing-close', { orderId: po.orderId }, seniorC);
    expect((await order(po.orderId)).status).toBe('CLOSED');
    // A copy received against the order is kept: the order counts it (written off instead).
    const plan = await call<{ blockers: { key: string; message: string }[] }>(fns.api, sa, { action: 'copies-deletePlan', orgId: org, copyId: copies[0].id }, null);
    expect(plan.blockers.map((b) => b.key)).toContain('purchaseOrder');
  });

  it('refuses the wrong book, more than ordered without a reason, another branch, and where purchasing is off', async () => {
    const po = await placed([bookLine(bookA, 2, 100)]);
    expect((await refusal(receive(librarian, po.orderId, [{ bookId: bookB, quantity: 1, acquisitionCostMinor: 100, poLineId: 'L1' }]))).reason).toBe('ORDER_LINE_MISMATCH');
    const tooMany = await refusal(receive(librarian, po.orderId, [{ bookId: bookA, quantity: 3, acquisitionCostMinor: 100, poLineId: 'L1' }]));
    expect(tooMany).toMatchObject({ reason: 'MORE_THAN_ORDERED', message: 'The Blue Umbrella: 3 came, but only 2 are still to come on the order. Say why more came, or receive 2.' });
    expect(tooMany.issues.map((i) => i.path)).toEqual(['excessReason']);
    // Refused whole: no copies were added.
    expect(await copiesOf(bookA)).toHaveLength(0);
    // With a reason, the extra copy is received and listed as beyond the order.
    const extra = await receive(librarian, po.orderId, [{ bookId: bookA, quantity: 3, acquisitionCostMinor: 100, poLineId: 'L1' }], { excessReason: 'Vendor sent a spare; keeping it' });
    expect(extra.order).toMatchObject({ status: 'RECEIVED', received: [{ lineId: 'L1', quantity: 3, excess: 1 }] });
    const got = await ask<{ order: { lines: { short: number; excess: number }[] }; receipts: { excessReason: string }[] }>('purchasing-get', { orderId: po.orderId }, librarian);
    expect(got.order.lines[0]).toMatchObject({ short: 0, excess: 1 });
    expect(got.receipts[0].excessReason).toBe('Vendor sent a spare; keeping it');

    const later = await placed([bookLine(bookB, 1, 100)]);
    expect(await failure(receive(seniorN, later.orderId, [{ bookId: bookB, quantity: 1, acquisitionCostMinor: 100, poLineId: 'L1' }], { branchId: nth }))).toBe('INVALID_INPUT');
    expect(await failure(receive(stranger, later.orderId, [{ bookId: bookB, quantity: 1, acquisitionCostMinor: 100, poLineId: 'L1' }]))).toBe('FORBIDDEN');
    // A line named without its order is refused before anything is read.
    expect(await failure(api('copies-receive', { branchId: cen, items: [{ bookId: bookB, quantity: 1, acquisitionCostMinor: 100, poLineId: 'L1' }] }, librarian))).toBe('INVALID_INPUT');
    await call(modules.set, sa, { orgId: org, branchId: cen, states: { purchasing: 'OFF' } });
    expect(await failure(receive(librarian, later.orderId, [{ bookId: bookB, quantity: 1, acquisitionCostMinor: 100, poLineId: 'L1' }]))).toBe('MODULE_OFF');
    // Receiving without an order works as before.
    expect((await api<{ copies: number }>('copies-receive', { branchId: cen, items: [{ bookId: bookB, quantity: 1, acquisitionCostMinor: 100 }] }, librarian)).copies).toBe(1);
  });

  it('two desks receiving the same line at once never take in more than was ordered unasked', async () => {
    const po = await placed([bookLine(bookA, 5, 100)]);
    const desk = (by: TestUser, quantity: number) => receive(by, po.orderId, [{ bookId: bookA, quantity, acquisitionCostMinor: 100, poLineId: 'L1' }]);
    // 3 and 3 of 5: one goes through, the other is told only 2 are still to come.
    const both = await Promise.allSettled([desk(librarian, 3), desk(librarian2, 3)]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(both.find((r) => r.status === 'rejected')!)).toBe('MORE_THAN_ORDERED');
    expect(await copiesOf(bookA)).toHaveLength(3);
    expect((await order(po.orderId)).lines[0].receivedQty).toBe(3);
    // 1 and 1 of the 2 left: both go through, and the order is received.
    const again = await Promise.allSettled([desk(librarian, 1), desk(librarian2, 1)]);
    expect(again.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await order(po.orderId)).toMatchObject({ status: 'RECEIVED', lines: [expect.objectContaining({ receivedQty: 5 })] });
    expect(await copiesOf(bookA)).toHaveLength(5);
    expect(await auditEntries(org, 'purchase.receive')).toHaveLength(3);
  });

  it('cancels before anything came, closes with what was short listed after', async () => {
    const po = await placed([bookLine(bookA, 4, 100)]);
    const spare = await placed([bookLine(bookB, 1, 100)]);
    expect(await failure(api('purchasing-cancel', { orderId: spare.orderId, reason: 'Not needed' }, librarian))).toBe('FORBIDDEN');
    await api('purchasing-cancel', { orderId: spare.orderId, reason: 'Not needed' }, seniorC);
    expect(await order(spare.orderId)).toMatchObject({ status: 'CANCELLED', cancelReason: 'Not needed' });
    expect((await refusal(receive(librarian, spare.orderId, [{ bookId: bookB, quantity: 1, acquisitionCostMinor: 100, poLineId: 'L1' }]))).reason).toBe('ORDER_NOT_OPEN');

    await receive(librarian, po.orderId, [{ bookId: bookA, quantity: 1, acquisitionCostMinor: 100, poLineId: 'L1' }]);
    expect((await refusal(api('purchasing-cancel', { orderId: po.orderId, reason: 'Changed my mind' }, seniorC))).reason).toBe('ORDER_HAS_DELIVERIES');
    expect((await refusal(api('purchasing-close', { orderId: po.orderId }, seniorC))).message).toContain('Say why the rest won’t come.');
    await api('purchasing-close', { orderId: po.orderId, reason: 'Out of print' }, seniorC);
    const [closed] = await expectDetailsApart(org, 'purchase.close', 'purchasing.view');
    expect(closed.after).toMatchObject({ status: 'CLOSED', short: ['L1 The Blue Umbrella: 3 not received'] });
    const report = await ask<{ openOrders: unknown[]; pendingDeliveries: unknown[] }>('purchasing-report', { branchId: cen, from: TODAY.slice(0, 7), to: TODAY.slice(0, 7) }, librarian);
    expect(report.openOrders).toEqual([]);
    expect(report.pendingDeliveries).toEqual([]);
  });
});

describe('vendor bills and the reports', () => {
  it('are checked against what came at the order’s prices; differences are flagged with a reason; paid once', async () => {
    const { vendorId } = await vendor({ paymentTermsDays: 15 });
    const po = await raise(seniorC, vendorId, [bookLine(bookA, 4, 25000, { discountBp: 1000 }), { kind: 'OTHER', title: 'Covers', quantity: 10, unitPriceMinor: 1000, gstBp: 1800 }]);
    await receive(librarian, po.orderId, [{ bookId: bookA, quantity: 2, acquisitionCostMinor: 22500, poLineId: 'L1' }]);
    const bill = (over: Record<string, unknown> = {}, by: TestUser = seniorC, requestId?: string) =>
      api<{ billId: string; dueOn: string; flags: { kind: string }[]; expectedMinor: number }>('purchasing-saveBill', { orderId: po.orderId, billNumber: 'INV-101', billDate: TODAY, lines: [{ lineId: 'L1', quantity: 2 }], amountMinor: 45000, ...over }, by, requestId);

    expect(await failure(bill({}, librarian))).toBe('FORBIDDEN');
    expect(await failure(bill({}, seniorN))).toBe('FORBIDDEN');
    // 2 × ₹250 less 10% = ₹450: matches, due by the vendor's 15 days.
    const requestId = randomUUID();
    const first = await bill({}, seniorC, requestId);
    expect(await bill({}, seniorC, requestId)).toEqual(first);
    expect(first).toMatchObject({ flags: [], expectedMinor: 45000 });
    const due = new Date(Date.parse(`${TODAY}T00:00:00Z`) + 15 * 86_400_000).toISOString().slice(0, 10);
    expect(first.dueOn).toBe(due);
    expect((await order(po.orderId)).lines[0].billedQty).toBe(2);
    expect((await refusal(bill())).reason).toBe('DUPLICATE');

    // Billing what didn't come, and an amount off by more than the tolerance: refused without a reason, kept with one.
    const differs = await refusal(bill({ billNumber: 'INV-102', lines: [{ lineId: 'L1', quantity: 1 }], amountMinor: 30000 }));
    expect(differs).toMatchObject({ reason: 'BILL_DIFFERENCE' });
    expect(differs.message).toContain('The Blue Umbrella is billed for 3 but 2 came');
    expect(differs.message).toContain('₹75 more');
    const flagged = await bill({ billNumber: 'INV-102', lines: [{ lineId: 'L1', quantity: 1 }], amountMinor: 30000, differenceNote: 'Billed ahead; vendor to send the third copy' });
    expect(flagged.flags.map((f) => f.kind)).toEqual(['MORE_THAN_RECEIVED', 'AMOUNT_DIFFERS']);
    const [created] = await expectDetailsApart(org, 'purchase.bill', 'purchasing.view');
    expect(created.after).toMatchObject({ order: po.number, billNumber: 'INV-101', amountMinor: 45000 });

    // Paid with a date and reference, once; two at once pay it once.
    const both = await Promise.allSettled([
      api('purchasing-payBill', { billId: first.billId, paidOn: TODAY, reference: 'UTR0001' }, seniorC),
      api('purchasing-payBill', { billId: first.billId, paidOn: TODAY, reference: 'UTR0002' }, finance),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasonOf(both.find((r) => r.status === 'rejected')!)).toBe('ALREADY_DECIDED');
    expect(await failure(api('purchasing-payBill', { billId: first.billId, paidOn: TODAY, reference: 'U1' }, seniorC))).toBe('INVALID_INPUT');
    expect((await refusal(api('purchasing-cancelBill', { billId: first.billId, reason: 'Wrong' }, seniorC))).reason).toBe('ALREADY_DECIDED');
    // One recorded by mistake is cancelled: what it billed can be billed again.
    await api('purchasing-cancelBill', { billId: flagged.billId, reason: 'Entered twice' }, seniorC);
    expect((await order(po.orderId)).lines[0].billedQty).toBe(2);
    expect((await order(po.orderId)).billedMinor).toBe(45000);

    const bills = await ask<{ bills: { billId: string; status: string }[] }>('purchasing-bills', { branchId: cen, view: 'ALL' }, librarian);
    expect(bills.bills.map((b) => b.status).sort()).toEqual(['CANCELLED', 'PAID']);
    expect(await failure(ask('purchasing-bills', { branchId: cen }, seniorN))).toBe('FORBIDDEN');

    // The reports: the order still open with what is to come, and the spend per vendor (cancelled bills taken off).
    const month = TODAY.slice(0, 7);
    const report = await ask<{
      openOrders: { number: string; status: string }[];
      pendingDeliveries: { lineId: string; toCome: number }[];
      spend: { byVendor: { name: string; billedMinor: number; paidMinor: number; unpaidMinor: number; count: number }[] };
    }>('purchasing-report', { from: month, to: month }, finance);
    expect(report.openOrders).toMatchObject([{ number: po.number, status: 'PARTLY_RECEIVED' }]);
    expect(report.pendingDeliveries.map((d) => [d.lineId, d.toCome])).toEqual([['L1', 2], ['L2', 10]]);
    expect(report.spend.byVendor).toEqual([expect.objectContaining({ name: 'Lotus Book Distributors', billedMinor: 45000, paidMinor: 45000, unpaidMinor: 0, count: 1 })]);
    expect((await ask<{ openOrders: unknown[] }>('purchasing-report', { branchId: nth, from: month, to: month }, seniorN)).openOrders).toEqual([]);
    expect(await failure(ask('purchasing-report', { branchId: cen, from: month, to: month }, seniorN))).toBe('FORBIDDEN');
    expect(await auditEntries(org, 'purchase.billPaid')).toHaveLength(1);
    expect(await auditEntries(org, 'purchase.billCancel')).toHaveLength(1);
  });
});
