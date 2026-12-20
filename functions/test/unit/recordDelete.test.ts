import type { DocumentReference, QuerySnapshot, Transaction } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { MAX_DELETE_WRITES, RecordDelete, sameNumber } from '../../src/core/recordDelete.js';

// What every delete of a record added by mistake shares (core/recordDelete.ts): the plan it shows, the refusals, the
// typed number, and that it writes only once nothing refuses it. The emulator suite (recordDelete.test.ts) runs the
// member, employee and copy deletes themselves.
const ref = (path: string) => ({ path }) as unknown as DocumentReference;
const found = (n: number) => ({ size: n, docs: Array.from({ length: n }, (_, i) => ({ ref: ref(`x/${i}`) })) }) as unknown as QuerySnapshot;

function fakeTx() {
  const done: string[] = [];
  const tx = {
    delete: (r: DocumentReference) => done.push(`delete ${r.path}`),
    update: (r: DocumentReference) => done.push(`update ${r.path}`),
  } as unknown as Transaction;
  return { tx, done };
}

describe('deleting a record added by mistake', () => {
  it('compares the number typed without spaces or letter case, every other character counting', () => {
    expect(sameNumber(' cen-m000012 ', 'CEN-M000012')).toBe(true);
    expect(sameNumber('CEN- M000012', 'CEN-M000012')).toBe(true);
    expect(sameNumber('CENM000012', 'CEN-M000012')).toBe(false);
    expect(sameNumber('CEN-M000013', 'CEN-M000012')).toBe(false);
    expect(sameNumber('  ', '')).toBe(false);
  });

  it('plans what goes by kind, with the files and whether the number comes back', () => {
    const d = new RecordDelete('CEN-M000012', 'Asha Rao', 'b1');
    d.remove('member', [ref('orgs/o/members/m')])
      .remove('messages', [ref('a/1')])
      .remove('messages', [ref('b/1')])
      .remove('nothing', [])
      .update('signInLink', ref('users/u/memberships/o'), { employeeId: null })
      .file('hr/o/e/a.pdf')
      .file('not/in/the/register.pdf')
      .file(undefined)
      .numberCounter({ rollsBack: true, commit: () => undefined });
    expect(d.plan()).toEqual({
      number: 'CEN-M000012',
      name: 'Asha Rao',
      branchId: 'b1',
      removes: [
        { key: 'member', count: 1 },
        { key: 'messages', count: 2 },
        { key: 'signInLink', count: 1 },
      ],
      files: ['hr/o/e/a.pdf'],
      numberReused: true,
      blockers: [],
    });
  });

  it('writes nothing while anything refuses it, and answers with the first refusal', () => {
    const { tx, done } = fakeTx();
    const d = new RecordDelete('C1', 'A copy', 'b1')
      .remove('copy', [ref('orgs/o/copies/c')])
      .block('RECORD_IN_USE', 'loans', 1, 'This copy has been lent, so it is kept. Retire it instead.')
      .block('MONEY_MOVED', 'payments', 1, 'Second.');
    expect(() => d.write(tx, 'C1')).toThrow(expect.objectContaining({ code: 'failed-precondition', message: 'This copy has been lent, so it is kept. Retire it instead.' }));
    expect(done).toEqual([]);
  });

  it('writes nothing when the number typed is not the record’s', () => {
    const { tx, done } = fakeTx();
    let rolledBack = false;
    const d = new RecordDelete('C1', 'A copy', 'b1').remove('copy', [ref('orgs/o/copies/c')]).numberCounter({ rollsBack: true, commit: () => (rolledBack = true) });
    expect(() => d.write(tx, 'C2')).toThrow(expect.objectContaining({ code: 'invalid-argument' }));
    expect(done).toEqual([]);
    expect(rolledBack).toBe(false);
  });

  it('deletes, updates and moves the counter back once confirmed', () => {
    const { tx, done } = fakeTx();
    let rolledBack = false;
    const d = new RecordDelete('E-007', 'Ravi', null)
      .remove('employee', [ref('orgs/o/employees/e')])
      .update('signInLink', ref('users/u/memberships/o'), { employeeId: null })
      .folder('hr/o/e/')
      .numberCounter({ rollsBack: false, commit: () => (rolledBack = true) });
    expect(d.write(tx, 'e-007')).toEqual({ number: 'E-007', numberReused: false, files: [], folders: ['hr/o/e/'] });
    expect(done).toEqual(['delete orgs/o/employees/e', 'update users/u/memberships/o']);
    // The counter decides itself whether it moves (only when the number was the last issued); it is always asked.
    expect(rolledBack).toBe(true);
  });

  it('refuses as too large what one transaction can’t hold, or a query that may have left some out', () => {
    const big = new RecordDelete('C1', 'A copy', 'b1').remove(
      'events',
      Array.from({ length: MAX_DELETE_WRITES + 1 }, (_, i) => ref(`e/${i}`)),
    );
    expect(big.plan().blockers.map((b) => b.reason)).toEqual(['TOO_MANY_LINKED']);
    const full = new RecordDelete('C1', 'A copy', 'b1').removeFound('events', found(200), 200).removeFound('history', found(400), 400);
    expect(full.plan().blockers.map((b) => b.reason)).toEqual(['TOO_MANY_LINKED']);
    expect(full.plan().removes).toEqual([]);
    const fits = new RecordDelete('C1', 'A copy', 'b1').removeFound('events', found(199), 200);
    expect(fits.plan()).toMatchObject({ removes: [{ key: 'events', count: 199 }], blockers: [] });
  });

  it('empties only a folder of one record in the file register', () => {
    const d = new RecordDelete('E-007', 'Ravi', null);
    expect(() => d.folder('hr/o/e/')).not.toThrow();
    expect(() => d.folder('employee-photos/o/e/')).not.toThrow();
    for (const bad of ['hr/o/', 'hr/', 'hr/o/e', 'elsewhere/o/e/', 'hr/../e/']) expect(() => d.folder(bad), bad).toThrow();
  });
});
