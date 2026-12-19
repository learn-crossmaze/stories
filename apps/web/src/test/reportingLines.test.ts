import { Timestamp } from 'firebase/firestore';
import { describe, expect, it } from 'vitest';

import { buildTree } from '../admin/people/OrgChart';
import type { Employee } from '../data/hr';
import { lineNow, myTurn, type RequestLine } from '../data/resignations';

// Reporting lines (docs/HRMS.md §15; D64): the org chart's tree, and who a waiting request is with.

const person = (id: string, fullName: string, managerId: string | null = null) => ({ id, fullName, managerId }) as Employee;
const names = (nodes: ReturnType<typeof buildTree>): unknown[] => nodes.map((n) => (n.reports.length ? [n.person.fullName, names(n.reports)] : n.person.fullName));

describe('the org chart', () => {
  it('puts each person under their manager, sorted by name, and at the top when their manager isn’t shown', () => {
    const tree = buildTree([person('a', 'Asha'), person('c', 'Chitra', 'a'), person('b', 'Bala', 'a'), person('d', 'Devi', 'b'), person('e', 'Esha', 'gone')]);
    expect(names(tree)).toEqual([['Asha', [['Bala', ['Devi']], 'Chitra']], 'Esha']);
  });

  it('loses nobody to a loop an older record could hold', () => {
    const tree = buildTree([person('a', 'Asha', 'b'), person('b', 'Bala', 'a'), person('c', 'Chitra', 'c'), person('d', 'Devi', 'a')]);
    const all = (nodes: ReturnType<typeof buildTree>): string[] => nodes.flatMap((n) => [n.person.fullName, ...all(n.reports)]);
    expect(all(tree).sort()).toEqual(['Asha', 'Bala', 'Chitra', 'Devi']);
  });
});

describe('a request’s line', () => {
  const line = (inMs: number): RequestLine => ({ managerId: 'e1', managerUid: 'mona', managerName: 'Mona', escalateAt: Timestamp.fromMillis(Date.now() + inMs) });

  it('is with the manager until the hours pass, then open to everyone who approves', () => {
    expect(lineNow(line(3_600_000))).toMatchObject({ withManager: true, managerName: 'Mona' });
    expect(myTurn(line(3_600_000), 'mona')).toBe(true);
    expect(myTurn(line(3_600_000), 'hr')).toBe(false);
    // A Super Admin may always decide (D64), as the server lets them.
    expect(myTurn(line(3_600_000), 'root', true)).toBe(true);
    expect(lineNow(line(-1))).toEqual({ withManager: false });
    expect(myTurn(line(-1), 'hr')).toBe(true);
  });

  it('is open to everyone where there is none', () => {
    expect(myTurn(null, 'hr')).toBe(true);
    expect(myTurn(undefined, undefined)).toBe(true);
  });
});
