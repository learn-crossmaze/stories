import { describe, expect, it } from 'vitest';

import type { ModuleConfig } from '../../src/core/modules.js';
import { addDays, addMonths, daySpan, mondayOf, monthsUpTo, soFar } from '../../src/insights/figures.js';
import { type MonthFigures, needsAttention, renewalRate } from '../../src/insights/report.js';
import { emailTime, summaryOnFor, summaryTime } from '../../src/insights/summary.js';
import { branchesText, dayText, emailBranchOf, summaryText } from '../../src/insights/summaryEmail.js';
import { NO_TARGETS } from '../../src/insights/targets.js';

// The arithmetic of the overviews, the monthly report and the daily summary (docs/INSIGHTS.md); the emulator suite
// (test/emulator/insights.test.ts) counts real documents.

const empty: MonthFigures = { members: null, lending: null, payments: null, deliveries: null, attendance: null };
const month = (over: Partial<MonthFigures>): MonthFigures => ({ ...empty, ...over });
const keys = (a: { key: string }[]) => a.map((x) => x.key);

describe('dates in India', () => {
  it('moves months and days across year ends, and finds a week’s Monday', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(monthsUpTo('2027-02', 3)).toEqual(['2026-12', '2027-01', '2027-02']);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    // 18 December 2026 is a Friday; a Monday is its own week's.
    expect(mondayOf('2026-12-18')).toBe('2026-12-14');
    expect(mondayOf('2026-12-14')).toBe('2026-12-14');
    expect(mondayOf('2026-12-20')).toBe('2026-12-14');
  });

  it('counts a day and a month from midnight India time, the current month only up to now', () => {
    expect(daySpan('2026-12-18')).toEqual({ from: new Date('2026-12-17T18:30:00Z'), to: new Date('2026-12-18T18:30:00Z') });
    const now = new Date('2026-12-18T06:00:00Z');
    expect(soFar('2026-12', now)).toEqual({ from: new Date('2026-11-30T18:30:00Z'), to: now });
    expect(soFar('2026-11', now)).toEqual({ from: new Date('2026-10-31T18:30:00Z'), to: new Date('2026-11-30T18:30:00Z') });
    expect(summaryTime('2026-12-18')).toEqual(new Date('2026-12-18T04:30:00Z'));
  });
});

describe('the monthly report’s "Needs attention"', () => {
  const targets = { newMembers: 10, renewalRate: 80, issues: 100 };

  it('says what fell short of a target or fell from the month before, once the month is over', () => {
    const now = month({ members: { joined: 4, renewalsDue: 10, renewed: 7 }, lending: { issued: 60, returned: 50, exchanges: 0 }, payments: { payments: 3, amountMinor: 70_000 } });
    const before = month({ members: { joined: 8, renewalsDue: 5, renewed: 5 }, lending: { issued: 90, returned: 80, exchanges: 0 }, payments: { payments: 4, amountMinor: 100_000 } });
    const out = needsAttention(now, before, targets, true);
    expect(keys(out)).toEqual(['lapsed', 'renewalRate', 'newMembersBelowTarget', 'joinedDown', 'issuesBelowTarget', 'issuesDown', 'paymentsDown']);
    expect(out[0]).toEqual({ key: 'lapsed', value: 3 });
    expect(out[1]).toEqual({ key: 'renewalRate', value: 70, target: 80 });
  });

  it('judges a month still running only on what is already true (lapsed terms, the renewal rate, lateness)', () => {
    const now = month({
      members: { joined: 0, renewalsDue: 4, renewed: 4 },
      lending: { issued: 1, returned: 0, exchanges: 0 },
      attendance: { finalized: false, people: null, presentDays: 20, lateDays: 6, leaveDays: 0, absentDays: 0 },
    });
    const before = month({ lending: { issued: 500, returned: 0, exchanges: 0 }, attendance: { finalized: true, people: 5, presentDays: 100, lateDays: 2, leaveDays: 0, absentDays: 0 } });
    expect(keys(needsAttention(now, before, targets, false))).toEqual(['lateUp']);
    // Over: below target, down from before, and attendance never finalized.
    expect(keys(needsAttention(now, before, targets, true))).toEqual(['newMembersBelowTarget', 'issuesBelowTarget', 'issuesDown', 'lateUp', 'attendanceNotFinalized']);
  });

  it('leaves out small numbers, missing targets and parts the viewer may not see', () => {
    const now = month({ members: { joined: 2, renewalsDue: 0, renewed: 0 }, lending: { issued: 5, returned: 0, exchanges: 0 } });
    const before = month({ members: { joined: 4, renewalsDue: 0, renewed: 0 }, lending: { issued: 9, returned: 0, exchanges: 0 } });
    expect(needsAttention(now, before, NO_TARGETS, true)).toEqual([]);
    expect(needsAttention(empty, empty, targets, true)).toEqual([]);
  });

  it('counts the share renewed in whole percent, and none when nothing ended', () => {
    expect(renewalRate(0, 0)).toBeNull();
    expect(renewalRate(3, 2)).toBe(67);
    // A renewal paid early for a term that ends next month never makes it more than all.
    expect(renewalRate(2, 3)).toBe(100);
  });
});

describe('who gets a daily summary', () => {
  it('follows the switch at their branches; with every branch, anywhere it is On', () => {
    const offAtOrg = { states: { dailySummary: 'OFF' as const }, branches: { nth: { dailySummary: 'ON' as const } } };
    expect(summaryOnFor(offAtOrg, ['cen'])).toBe(false);
    expect(summaryOnFor(offAtOrg, ['nth'])).toBe(true);
    expect(summaryOnFor(offAtOrg, ['*'])).toBe(true);
    expect(summaryOnFor({ states: { dailySummary: 'OFF' }, branches: {} }, ['*'])).toBe(false);
    // Nobody has stored anything: the standard state (Off on the live project, On in the emulators this runs beside).
    const none: ModuleConfig = { states: {}, branches: {} };
    expect(summaryOnFor(none, ['cen'])).toBe(summaryOnFor(none, ['*']));
    expect(summaryOnFor(offAtOrg, [])).toBe(false);
  });
});

describe('the daily summary by email', () => {
  it('goes out at 11 am India time, an hour after the summary shows, and names the day as people read it', () => {
    expect(summaryTime('2026-12-18')).toEqual(new Date('2026-12-18T04:30:00Z'));
    expect(emailTime('2026-12-18')).toEqual(new Date('2026-12-18T05:30:00Z'));
    expect(dayText('2026-12-18')).toBe('18 Dec 2026');
    expect(dayText('2027-01-01')).toBe('1 Jan 2027');
  });

  it('words each line as the console does, money in rupees, and says when a part has nothing', () => {
    const text = summaryText({
      waiting: [
        { key: 'leave', count: 2 },
        { key: 'holds', count: 1 },
        { key: 'renewals', count: 3 },
      ],
      happened: [
        { key: 'issued', count: 1 },
        { key: 'received', count: 3, amountMinor: 420_050 },
      ],
    });
    expect(text).toBe(
      [
        'Waiting for you:',
        '- 2 leave requests to decide',
        '- 1 book held for a member to collect',
        '- 3 members to renew in the next 15 days',
        '',
        'Yesterday:',
        '- 1 book issued',
        '- 3 payments received, ₹4,200.50',
      ].join('\n'),
    );
    expect(
      summaryText({
        waiting: [],
        happened: [
          { key: 'joined', count: 1 },
          { key: 'received', count: 1, amountMinor: 130_000 },
        ],
      }),
    ).toBe('Nothing is waiting for you.\n\nYesterday:\n- 1 new member\n- 1 payment received, ₹1,300');
    expect(summaryText({ waiting: [{ key: 'deposits', count: 1 }], happened: [] })).toBe('Waiting for you:\n- 1 deposit change to approve\n\nNothing to report from yesterday.');
    // A line a newer server wrote is left out, as the console leaves it out.
    expect(summaryText({ waiting: [{ key: 'unknown' as never, count: 4 }], happened: [] })).toBe('Nothing is waiting for you.\n\nNothing to report from yesterday.');
  });

  it('is about the first of the person’s branches where it is wanted (with every branch, the organization first); and names their branches', async () => {
    const every = ['cen', 'nth', 'sth'];
    const at =
      (...wanted: (string | null)[]) =>
      async (b: string | null) =>
        wanted.includes(b);
    // Wanted for the organization (and so at every branch that follows it).
    const everywhere = at(null, 'cen', 'nth', 'sth');
    expect(await emailBranchOf(['cen'], every, everywhere)).toBe('cen');
    expect(await emailBranchOf(['nth', 'cen'], every, everywhere)).toBe('nth');
    expect(await emailBranchOf(['*'], every, everywhere)).toBeNull();
    // Tried at North only: those who work there, with other branches or with every branch, get it about North.
    expect(await emailBranchOf(['cen'], every, at('nth'))).toBeUndefined();
    expect(await emailBranchOf(['cen', 'nth'], every, at('nth'))).toBe('nth');
    expect(await emailBranchOf(['*'], every, at('nth'))).toBe('nth');
    // Wanted nowhere, or no branches at all: no email.
    expect(await emailBranchOf(['*'], every, at())).toBeUndefined();
    expect(await emailBranchOf([], every, everywhere)).toBeUndefined();
    const names = new Map([
      ['cen', 'Central'],
      ['nth', 'North'],
      ['sth', 'South'],
      ['est', 'East'],
    ]);
    expect(branchesText(['cen'], names)).toBe('Central');
    expect(branchesText(['cen', 'nth'], names)).toBe('Central and North');
    expect(branchesText(['cen', 'nth', 'sth'], names)).toBe('Central, North and South');
    expect(branchesText(['cen', 'nth', 'sth', 'est'], names)).toBe('Central, North and 2 more branches');
    expect(branchesText(['*'], names)).toBe('All branches');
    // A branch since deleted is left out.
    expect(branchesText(['gone', 'nth'], names)).toBe('North');
    expect(branchesText(['gone'], names)).toBe('Your branches');
  });
});
