import { describe, expect, it } from 'vitest';

import { planRewardsOf, rewardsFor } from '../../src/billing/referrals.js';
import { firstMonth } from '../../src/enquiries/enquiries.js';
import { idsAsText, personOf } from '../../src/enquiries/meta.js';
import { statsDelta } from '../../src/enquiries/model.js';

// The parts of enquiries (docs/ENQUIRIES.md) that need no database: the figures an enquiry adds, the months of the
// overview, refer-a-friend rewards on a plan, and what a Facebook lead's answers say. Synthetic data only.

describe("an enquiry's figures", () => {
  const e = (status: string, owner: string | null = 'u1', source = 'WALK_IN') => ({ source, status, owner: owner ? { uid: owner, name: 'Asha' } : null }) as never;

  it('a new one counts as come in, for its source and for its owner', () => {
    expect(statsDelta(null, e('NEW'))).toEqual({ sources: { WALK_IN: { created: 1 } }, owners: { u1: { assigned: 1 } } });
  });

  it('joining or being lost moves only those counts; nothing that did not change is written', () => {
    expect(statsDelta(e('CONTACTED'), e('JOINED'))).toEqual({ sources: { WALK_IN: { joined: 1 } }, owners: { u1: { joined: 1 } } });
    expect(statsDelta(e('LOST'), e('CONTACTED'))).toEqual({ sources: { WALK_IN: { lost: -1 } }, owners: { u1: { lost: -1 } } });
    expect(statsDelta(e('NEW'), e('CONTACTED'))).toEqual({ sources: {}, owners: {} });
  });

  it('given to someone else, or put down to another source, the counts follow it', () => {
    expect(statsDelta(e('JOINED', 'u1'), e('JOINED', 'u2'))).toEqual({ sources: {}, owners: { u1: { assigned: -1, joined: -1 }, u2: { assigned: 1, joined: 1 } } });
    expect(statsDelta(e('NEW', null), e('NEW', null, 'CALL'))).toEqual({ sources: { WALK_IN: { created: -1 }, CALL: { created: 1 } }, owners: {} });
  });
});

describe('the overview’s months', () => {
  it('counts back from the month of the day given, across a year', () => {
    expect(firstMonth(1, '2026-12-18')).toBe('2026-12');
    expect(firstMonth(3, '2026-12-18')).toBe('2026-10');
    expect(firstMonth(3, '2026-02-01')).toBe('2025-12');
    expect(firstMonth(12, '2026-01-31')).toBe('2025-02');
  });
});

describe('refer-a-friend rewards on a plan', () => {
  it('takes every amount off and every extra day, never more off than the price', () => {
    expect(rewardsFor(30000, [])).toBeNull();
    expect(
      rewardsFor(30000, [
        { id: 'a', terms: { kind: 'DISCOUNT', amountMinor: 5000 } },
        { id: 'b', terms: { kind: 'DAYS', days: 7 } },
        { id: 'c', terms: { kind: 'DISCOUNT', amountMinor: 2500 } },
      ]),
    ).toEqual({ rewardIds: ['a', 'b', 'c'], discountMinor: 7500, bonusDays: 7 });
    expect(rewardsFor(4000, [{ id: 'a', terms: { kind: 'DISCOUNT', amountMinor: 5000 } }])).toEqual({ rewardIds: ['a'], discountMinor: 4000, bonusDays: 0 });
  });

  it('reads what a plan stored, and nothing from what is not one', () => {
    expect(planRewardsOf({ rewardIds: ['a'], discountMinor: 5000, bonusDays: 0 })).toEqual({ rewardIds: ['a'], discountMinor: 5000, bonusDays: 0 });
    expect([planRewardsOf(null), planRewardsOf({ rewardIds: [] }), planRewardsOf('x')]).toEqual([null, null, null]);
  });
});

describe('a Facebook lead', () => {
  it("keeps Meta's long ids exactly, as text", () => {
    const raw = '{"entry":[{"changes":[{"field":"leadgen","value":{"leadgen_id":12345678901234567,"page_id":555,"form_id":98765432109876543,"created_time":1700000000}}]}]}';
    const v = (JSON.parse(idsAsText(raw)) as { entry: { changes: { value: Record<string, unknown> }[] }[] }).entry[0].changes[0].value;
    expect(v).toEqual({ leadgen_id: '12345678901234567', page_id: '555', form_id: '98765432109876543', created_time: 1700000000 });
  });

  it('takes the name, phone and email from the standard questions, and keeps the rest as notes', () => {
    expect(
      personOf({
        platform: 'ig',
        field_data: [
          { name: 'first_name', values: ['Nisha'] },
          { name: 'last_name', values: ['Verma'] },
          { name: 'phone_number', values: ['+919876588888'] },
          { name: 'email', values: ['not an email'] },
          { name: 'which_branch_is_nearest', values: ['North'] },
        ],
      }),
    ).toEqual({ name: 'Nisha Verma', phone: '+919876588888', email: '', notes: 'which branch is nearest: North', platform: 'ig' });
    expect(personOf({}).name).toBe('Facebook lead');
  });
});
