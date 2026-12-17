import { describe, expect, it } from 'vitest';

import { sourceOf } from '../admin/components/override';
import { type LeaveType, typesAt } from '../data/leave';
import { STATE_CODES, stateName } from '../shared/states';

// Settings a branch may keep of its own (docs/DECISIONS.md D31): where a value comes from, and which leave types
// someone at a branch may apply for.
describe('branch settings', () => {
  it('says a value comes from the branch only when the branch set one', () => {
    expect(sourceOf(undefined)).toBe('org');
    expect(sourceOf(null)).toBe('org');
    expect(sourceOf(0)).toBe('branch');
    expect(sourceOf(['CL'])).toBe('branch');
  });

  it('offers the leave types a branch uses, and every type where it has no list of its own', () => {
    const types = [{ id: 'CL' }, { id: 'SL' }, { id: 'EL' }] as LeaveType[];
    const byBranch = { b1: ['SL', 'EL'] };
    expect(typesAt(types, byBranch, 'b1').map((x) => x.id)).toEqual(['SL', 'EL']);
    expect(typesAt(types, byBranch, 'b2').map((x) => x.id)).toEqual(['CL', 'SL', 'EL']);
    // Head office staff have no branch.
    expect(typesAt(types, byBranch, null)).toHaveLength(3);
  });

  it('names every state and union territory a branch can be in', () => {
    expect(STATE_CODES).toHaveLength(36);
    expect(stateName('MH')).toBe('Maharashtra');
    expect(stateName('KA')).toBe('Karnataka');
    expect(stateName(null)).toBe('');
  });
});
