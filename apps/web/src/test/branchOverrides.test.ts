import { describe, expect, it } from 'vitest';

import { sourceOf } from '../admin/components/override';
import { type Shift, timingsAt } from '../data/attendance';
import { type LeaveType, typesAt } from '../data/leave';
import { branchState, STATE_CODES, stateName } from '../shared/states';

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

  it("uses a branch's own timings for a shift, else the shift's, as the server does", () => {
    const evening = { start: '14:00', end: '22:00', breakMinutes: 30, graceMinutes: 10, halfDayMinutes: 240, fullDayMinutes: 540 };
    const shift = {
      id: 's1',
      name: 'Morning',
      status: 'ACTIVE',
      start: '09:30',
      end: '18:00',
      breakMinutes: 30,
      graceMinutes: 10,
      halfDayMinutes: 240,
      fullDayMinutes: 480,
      branches: { b2: evening },
    } as Shift;
    expect(timingsAt(shift, 'b2')).toEqual(evening);
    expect(timingsAt(shift, 'b1')).toMatchObject({ start: '09:30', end: '18:00', fullDayMinutes: 480 });
    // Head office staff have no branch.
    expect(timingsAt(shift, null)).toMatchObject({ start: '09:30', end: '18:00' });
    expect(timingsAt({ ...shift, branches: undefined }, 'b2')).toMatchObject({ start: '09:30' });
  });

  it('names every state and union territory a branch can be in', () => {
    expect(STATE_CODES).toHaveLength(36);
    expect(stateName('MH')).toBe('Maharashtra');
    expect(stateName('KA')).toBe('Karnataka');
    expect(stateName(null)).toBe('');
  });

  it('places a branch in the state chosen for it, else the one its address names, as payroll does', () => {
    expect(branchState({ stateCode: 'MH', address: { state: 'Karnataka' } })).toBe('MH');
    expect(branchState({ address: { state: ' tamil nadu ' } })).toBe('TN');
    expect(branchState({ stateCode: null, address: { state: 'KA' } })).toBe('');
    expect(branchState(undefined)).toBe('');
  });
});
