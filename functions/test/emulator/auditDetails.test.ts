import { FieldValue } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';

import { recordAudit, recordAuditNow } from '../../src/core/audit.js';
import { db } from '../../src/core/firebase.js';
import { moveAuditDetails } from '../../src/tools/auditDetails.js';
import { resetEmulators } from './helpers.js';

// An audit entry's details (before and after) live beside its line, for those who may open that kind of record
// (core/audit.ts, firestore.rules); the one-off move takes them off the lines written before (tools/auditDetails.ts).
const ctx = { actorUid: 'u-hr', actorEmail: 'hr@stories.test', requestId: 'req-1' };
const line = (org: string, id: string) => db.doc(`orgs/${org}/auditLogs/${id}`);
const details = (org: string, id: string) => db.doc(`orgs/${org}/auditDetails/${id}`);
const data = async (ref: FirebaseFirestore.DocumentReference) => (await ref.get()).data();

beforeEach(resetEmulators);

describe('writing an audit entry', () => {
  it('keeps what changed off the line, beside it, with who may read it; the platform log keeps it on the line', async () => {
    await db.runTransaction(async (tx) => {
      recordAudit(tx, ctx, 'o1', { action: 'salary.save', entityType: 'employee', entityId: 'e1', branchId: 'cen', after: { effectiveFrom: '2026-10', monthlyGross: 34000 }, reason: 'Increment' });
      recordAudit(tx, ctx, 'o1', { action: 'member.revealAadhaar', entityType: 'member', entityId: 'm1', branchId: 'cen', memberId: 'm1' });
      recordAudit(tx, ctx, 'o1', { action: 'branch.update', entityType: 'branch', entityId: 'cen', branchId: 'cen', before: { name: 'Centre' }, after: { name: 'Central' } });
      recordAudit(tx, ctx, null, { action: 'book.update', entityType: 'book', entityId: 'b1', before: { title: 'Kidnaped' }, after: { title: 'Kidnapped' } });
    });
    await recordAuditNow(ctx, 'o1', { action: 'payroll.prepare', entityType: 'payrollRun', entityId: 'run1', branchId: 'cen', after: { month: '2026-10', net: 123456 } });

    const lines = (await db.collection('orgs/o1/auditLogs').get()).docs;
    const byAction = Object.fromEntries(lines.map((d) => [d.get('action') as string, d]));
    for (const d of lines) {
      expect(Object.keys(d.data())).not.toContain('before');
      expect(Object.keys(d.data())).not.toContain('after');
    }
    expect(byAction['salary.save'].data()).toMatchObject({ actorEmail: 'hr@stories.test', entityId: 'e1', branchId: 'cen', reason: 'Increment', hasDetails: true });
    expect(JSON.stringify(byAction['salary.save'].data())).not.toContain('34000');
    expect(await data(details('o1', byAction['salary.save'].id))).toEqual({
      branchId: 'cen',
      need: 'salary.view',
      before: null,
      after: { effectiveFrom: '2026-10', monthlyGross: 34000 },
    });
    expect(byAction['member.revealAadhaar'].get('hasDetails')).toBe(false);
    expect((await details('o1', byAction['member.revealAadhaar'].id).get()).exists).toBe(false);
    expect(await data(details('o1', byAction['branch.update'].id))).toMatchObject({ need: null, after: { name: 'Central' } });
    expect(await data(details('o1', byAction['payroll.prepare'].id))).toMatchObject({ branchId: 'cen', need: 'salary.view', after: { net: 123456 } });
    expect((await db.collection('orgs/o1/auditDetails').get()).size).toBe(3);

    const platform = (await db.collection('platformAuditLogs').get()).docs.map((d) => d.data());
    expect(platform).toEqual([expect.objectContaining({ action: 'book.update', before: { title: 'Kidnaped' }, after: { title: 'Kidnapped' } })]);
  });
});

describe('moving the details off old audit entries (one-off)', () => {
  // A line as the code wrote it before the details moved: everything on one document.
  const old = (action: string, branchId: string | null, before: unknown, after: unknown) => ({
    actorUid: 'u-lib',
    actorEmail: 'lib@stories.test',
    requestId: null,
    action,
    entityType: 'x',
    entityId: 'e1',
    branchId,
    memberId: null,
    before,
    after,
    reason: null,
    at: FieldValue.serverTimestamp(),
  });

  beforeEach(async () => {
    await db.doc('orgs/o1').set({ name: 'Stories Corporate' });
    await line('o1', 'a-salary').set(old('salary.save', 'cen', { monthlyGross: 30000 }, { monthlyGross: 32000 }));
    await line('o1', 'a-member').set(old('member.update', 'cen', { phone: '+919800000001' }, { phone: '+919800000002' }));
    await line('o1', 'a-setting').set(old('branch.update', null, null, { name: 'Central' }));
    await line('o1', 'a-empty').set(old('member.revealAadhaar', 'cen', null, null));
    await line('o1', 'a-gone').set(old('book.lend', 'cen', null, { copies: ['C-1'] }));
    for (let i = 0; i < 7; i++) await line('o1', `b-${i}`).set(old('circulation.issue', 'nth', null, { titles: [`Book ${i}`] }));
    // Written by the current code: nothing to move.
    await db.runTransaction(async (tx) => recordAudit(tx, ctx, 'o1', { action: 'salary.save', entityType: 'employee', entityId: 'e2', branchId: 'cen', after: { monthlyGross: 50000 } }));
    // An organization whose own document is gone still has its log moved.
    await line('o2', 'c-1').set(old('payment.recordOffline', 'fr1', { status: 'PENDING_PAYMENT' }, { amountMinor: 130000, reference: 'UPI123' }));
    await db
      .collection('platformAuditLogs')
      .doc('p-1')
      .set(old('book.update', null, { title: 'A' }, { title: 'B' }));
  });

  const counts = {
    orgs: 2,
    entries: 14,
    moved: 12,
    cleared: 1,
    done: 1,
    byNeed: { 'salary.view': 1, 'members.view': 8, 'audit.view alone': 1, 'org.manage': 1, 'payments.view': 1 },
    unlisted: { 'book.lend': 1 },
  };

  it('a dry run counts what would move and writes nothing', async () => {
    const log: string[] = [];
    expect(await moveAuditDetails({ apply: false, pageSize: 3, log: (l) => log.push(l) })).toEqual(counts);
    expect(await data(line('o1', 'a-salary'))).toMatchObject({ before: { monthlyGross: 30000 }, after: { monthlyGross: 32000 } });
    expect((await db.collection('orgs/o1/auditDetails').get()).size).toBe(1); // the current code's own
    expect((await db.collection('orgs/o2/auditDetails').get()).size).toBe(0);
    expect(log).toEqual(['orgs/o1: 13 entries; 11 to move, 1 with nothing to move, 1 already done', 'orgs/o2: 1 entries; 1 to move, 0 with nothing to move, 0 already done']);
  });

  it('moves each entry’s details beside it with who may read them, in batches, once', async () => {
    expect(await moveAuditDetails({ apply: true, pageSize: 3 })).toEqual(counts);

    for (const org of ['o1', 'o2']) {
      for (const d of (await db.collection(`orgs/${org}/auditLogs`).get()).docs) {
        expect(Object.keys(d.data()), d.id).not.toContain('before');
        expect(Object.keys(d.data()), d.id).not.toContain('after');
        expect(typeof d.get('hasDetails'), d.id).toBe('boolean');
      }
    }
    expect(await data(line('o1', 'a-salary'))).toMatchObject({ action: 'salary.save', actorEmail: 'lib@stories.test', branchId: 'cen', hasDetails: true });
    expect(await data(details('o1', 'a-salary'))).toEqual({ branchId: 'cen', need: 'salary.view', before: { monthlyGross: 30000 }, after: { monthlyGross: 32000 } });
    expect(await data(details('o1', 'a-member'))).toMatchObject({ need: 'members.view', after: { phone: '+919800000002' } });
    expect(await data(details('o1', 'a-setting'))).toEqual({ branchId: null, need: null, before: null, after: { name: 'Central' } });
    // An action the code no longer records: its details stay with Super Admins.
    expect(await data(details('o1', 'a-gone'))).toMatchObject({ need: 'org.manage' });
    expect(await data(details('o1', 'b-6'))).toMatchObject({ branchId: 'nth', need: 'members.view', after: { titles: ['Book 6'] } });
    expect(await data(line('o1', 'a-empty'))).toMatchObject({ hasDetails: false });
    expect((await details('o1', 'a-empty').get()).exists).toBe(false);
    expect(await data(details('o2', 'c-1'))).toMatchObject({ branchId: 'fr1', need: 'payments.view', after: { reference: 'UPI123' } });
    // The platform log is nobody's to read through the rules: it keeps its details.
    expect(await data(db.doc('platformAuditLogs/p-1'))).toMatchObject({ before: { title: 'A' }, after: { title: 'B' } });

    // Again: nothing left to move, nothing changed.
    const after = (await db.collection('orgs/o1/auditDetails').get()).docs.map((d) => [d.id, d.data()]);
    expect(await moveAuditDetails({ apply: true, pageSize: 3 })).toEqual({ orgs: 2, entries: 14, moved: 0, cleared: 0, done: 14, byNeed: {}, unlisted: {} });
    expect((await db.collection('orgs/o1/auditDetails').get()).docs.map((d) => [d.id, d.data()])).toEqual(after);
  });

  it('refuses a page that would not fit in one batch', async () => {
    await expect(moveAuditDetails({ apply: false, pageSize: 251 })).rejects.toThrow(/pageSize/);
  });
});
