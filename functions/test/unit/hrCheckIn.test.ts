import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { earliestDay, rulesFrom, STANDARD_RULES } from '../../src/hr/attendanceLimits.js';
import { atIST } from '../../src/hr/attendanceRules.js';
import { areaOf, distanceText, judgeArea, metresBetween, outsideMessage } from '../../src/hr/checkInArea.js';
import { CARD_PREFIX, cardCodeFrom, cardCodeOf, kioskNames, parseKioskKey, sleepNow, weakPin } from '../../src/hr/kioskRules.js';
import { absenceLook, cellOf, totalsOf } from '../../src/hr/registerRules.js';

/** Where staff check in, the kiosk's rules and the register (docs/HRMS.md §8): the parts that need no database. */

const branch = { lat: 12.9716, lng: 77.5946, radiusM: 100 };
/** A point `m` metres north of the branch (one degree of latitude is about 111,195 m). */
const north = (m: number) => ({ lat: branch.lat + m / 111_195, lng: branch.lng });

describe('the check-in area', () => {
  it('measures metres between two points', () => {
    expect(metresBetween(branch, branch)).toBe(0);
    expect(metresBetween(branch, north(500))).toBeGreaterThanOrEqual(499);
    expect(metresBetween(branch, north(500))).toBeLessThanOrEqual(501);
  });

  it('lets in a phone inside the radius, and one just outside it by no more than its accuracy', () => {
    expect(judgeArea(branch, { ...north(80), accuracy: 10 })).toMatchObject({ inside: true, vague: false });
    expect(judgeArea(branch, { ...north(120), accuracy: 30 })).toMatchObject({ inside: true, slackM: 30 });
    expect(judgeArea(branch, { ...north(140), accuracy: 30 })).toMatchObject({ inside: false });
  });

  it('gives an accuracy larger than the radius at most the radius as slack: a phone that says it may be far off is not let in from far away', () => {
    // 5 km "accuracy": still only the radius again (100 + 100 m).
    expect(judgeArea(branch, { ...north(190), accuracy: 5000 })).toMatchObject({ inside: true, slackM: 100, vague: true });
    expect(judgeArea(branch, { ...north(250), accuracy: 5000 })).toMatchObject({ inside: false, slackM: 100, vague: true });
    // No accuracy (or a nonsense one) gives no slack.
    expect(judgeArea(branch, { ...north(120), accuracy: Number.NaN })).toMatchObject({ inside: false, slackM: 0 });
  });

  it('says why in plain words, and how to get a better fix when the phone was vague', () => {
    const near = judgeArea(branch, { ...north(420), accuracy: 15 });
    expect(outsideMessage('Central', near, 100, 15, 'IN')).toBe("You're about 420 m from Central. Checking in works within 100 m of the branch. Move closer and try again.");
    const vague = judgeArea(branch, { ...north(2300), accuracy: 800 });
    expect(outsideMessage('Central', vague, 100, 800, 'OUT')).toMatch(/^You're about 2\.3 km from Central\. Checking out works within 100 m .* to within about 800 m: turn on precise location/);
    expect(distanceText(999)).toBe('999 m');
    expect(distanceText(1250)).toBe('1.3 km');
  });

  it('reads a stored area only when it is whole', () => {
    expect(areaOf({ lat: 1, lng: 2, radiusM: 50, setBy: 'u' })).toEqual({ lat: 1, lng: 2, radiusM: 50 });
    expect(areaOf({ lat: 1, lng: 2 })).toBeNull();
    expect(areaOf(null)).toBeNull();
  });
});

/** A settings document as Firestore gives it (only what rulesFrom reads). */
const cfg = (data: Record<string, unknown> | null) => ({ exists: data !== null, get: (k: string) => data?.[k] }) as unknown as DocumentSnapshot;

describe('the attendance rules and limits', () => {
  it('are off and unlimited as standard, so nothing changes until an organization chooses', () => {
    expect(rulesFrom(cfg(null), 'b1')).toEqual(STANDARD_RULES);
    expect(STANDARD_RULES).toEqual({ checkInArea: false, correctionsPerMonth: null, correctionDaysBack: null, kioskPhotos: false });
  });

  it("use a branch's own value, else the organization's", () => {
    const doc = cfg({ checkInArea: true, correctionsPerMonth: 3, correctionDaysBack: 7, branches: { b1: { correctionsPerMonth: 5, checkInArea: false, kioskPhotos: true } } });
    expect(rulesFrom(doc, 'b1')).toEqual({ checkInArea: false, correctionsPerMonth: 5, correctionDaysBack: 7, kioskPhotos: true });
    expect(rulesFrom(doc, 'b2')).toEqual({ checkInArea: true, correctionsPerMonth: 3, correctionDaysBack: 7, kioskPhotos: false });
    // Head office has the organization's.
    expect(rulesFrom(doc, null)).toEqual({ checkInArea: true, correctionsPerMonth: 3, correctionDaysBack: 7, kioskPhotos: false });
  });

  it('count days back from today', () => {
    expect(earliestDay({ ...STANDARD_RULES, correctionDaysBack: 7 }, '2026-12-19')).toBe('2026-12-12');
    expect(earliestDay({ ...STANDARD_RULES, correctionDaysBack: 30 }, '2026-03-05')).toBe('2026-02-03');
    expect(earliestDay(STANDARD_RULES, '2026-12-19')).toBeNull();
  });
});

describe('the kiosk', () => {
  const secret = 'A'.repeat(43);

  it("reads a kiosk's key, and nothing else", () => {
    expect(parseKioskKey(`org1.kiosk1.${secret}`)).toEqual({ orgId: 'org1', kioskId: 'kiosk1', secret });
    for (const bad of [undefined, '', 'org1.kiosk1', `org1.kiosk1.${secret}x`, `org/1.kiosk1.${secret}`, `a.b.c.${secret}`, `org1.kiosk1.${'A'.repeat(42)}!`])
      expect(parseKioskKey(bad), String(bad)).toBeNull();
  });

  it('refuses PINs anyone would try first, with a plain reason', () => {
    for (const pin of ['1111', '000000', '1234', '4567', '987654', '6543', '7890', '0987']) expect(weakPin(pin), pin).not.toBeNull();
    for (const pin of ['2580', '1357', '9174', '112358', '1243']) expect(weakPin(pin), pin).toBeNull();
    expect(weakPin('12')).toBe('Use 4 to 6 digits.');
    expect(weakPin('12a4')).toBe('Use 4 to 6 digits.');
  });

  it("makes card codes of 12 letters and digits that can't be mistaken, and reads them only from a staff card's QR", () => {
    const code = cardCodeFrom(new Uint8Array(Array.from({ length: 12 }, (_, i) => i * 21)));
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{12}$/);
    expect(cardCodeOf(`STORIES-STAFF:${code}`)).toBe(code);
    expect(cardCodeOf(`STORIES-STAFF:${code.toLowerCase()}`)).toBe(code);
    expect(cardCodeOf('EMP-0001')).toBeNull();
    expect(cardCodeOf('STORIES-STAFF:SHORT')).toBeNull();
    expect(cardCodeOf(42)).toBeNull();
  });

  // 2026-12-22: new cards carry the StoryMaze prefix; every card printed before it keeps working (docs/HRMS.md §8).
  it('prints new cards with the StoryMaze prefix and still reads every card printed before it', () => {
    const code = 'ABCDEFGH2345';
    expect(CARD_PREFIX).toBe('STORYMAZE-STAFF:');
    expect(cardCodeOf(`STORYMAZE-STAFF:${code}`)).toBe(code);
    expect(cardCodeOf(`  STORYMAZE-STAFF:${code.toLowerCase()} `)).toBe(code);
    expect(cardCodeOf(`STORIES-STAFF:${code}`)).toBe(code);
    // Only those two: another prefix, or none, is not a staff card.
    expect(cardCodeOf(`STORYMAZE:${code}`)).toBeNull();
    expect(cardCodeOf(`OTHER-STAFF:${code}`)).toBeNull();
    expect(cardCodeOf(code)).toBeNull();
    expect(cardCodeOf('STORYMAZE-STAFF:SHORT')).toBeNull();
  });

  it('shows first names only, with an initial for two people of the same first name', () => {
    const names = kioskNames([
      { id: 'a', fullName: 'Asha Kumar' },
      { id: 'b', fullName: 'Asha Rao' },
      { id: 'c', fullName: 'Ravi  Shankar Iyer' },
      { id: 'd', fullName: 'Meena' },
    ]);
    expect([...names.values()]).toEqual(['Asha K.', 'Asha R.', 'Ravi', 'Meena']);
  });

  it("sleeps outside the branch's hours (an hour either side), on its days off and holidays, awake on days its calendar opens, and never without hours", () => {
    // Monday to Saturday 10:00-19:00; Sundays off.
    const hours = { operatingHours: (['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const).map((day) => ({ day, open: '10:00', close: '19:00' })), weeklyOffs: ['SUN' as const] };
    const friday = '2026-12-18';
    expect(sleepNow('HOURS', hours, atIST(friday, '09:05'))).toEqual({ asleep: false, until: null });
    expect(sleepNow('HOURS', hours, atIST(friday, '19:55'))).toEqual({ asleep: false, until: null });
    expect(sleepNow('HOURS', hours, atIST(friday, '08:30'))).toEqual({ asleep: true, until: atIST(friday, '09:00') });
    expect(sleepNow('HOURS', hours, atIST(friday, '22:00'))).toEqual({ asleep: true, until: atIST('2026-12-19', '09:00') });
    // Saturday night sleeps through Sunday (off) to Monday.
    expect(sleepNow('HOURS', hours, atIST('2026-12-19', '21:00'))).toEqual({ asleep: true, until: atIST('2026-12-21', '09:00') });
    // A holiday on Monday: through to Tuesday.
    expect(sleepNow('HOURS', hours, atIST('2026-12-19', '21:00'), (d) => (d === '2026-12-21' ? 'CLOSED' : null))).toEqual({ asleep: true, until: atIST('2026-12-22', '09:00') });
    // The branch's calendar: a Sunday made a working day wakes it (the branch's widest hours), its own holiday doesn't.
    expect(sleepNow('HOURS', hours, atIST('2026-12-19', '21:00'), (d) => (d === '2026-12-20' ? 'OPEN' : null))).toEqual({ asleep: true, until: atIST('2026-12-20', '09:00') });
    expect(sleepNow('HOURS', hours, atIST('2026-12-20', '12:00'), (d) => (d === '2026-12-20' ? 'OPEN' : null))).toEqual({ asleep: false, until: null });
    expect(sleepNow('HOURS', hours, atIST(friday, '12:00'), (d) => (d === friday ? 'CLOSED' : null))).toEqual({ asleep: true, until: atIST('2026-12-19', '09:00') });
    expect(sleepNow('NEVER', hours, atIST(friday, '03:00'))).toEqual({ asleep: false, until: null });
    expect(sleepNow('HOURS', { operatingHours: [], weeklyOffs: [] }, atIST(friday, '03:00'))).toEqual({ asleep: false, until: null });
  });
});

describe('the attendance register', () => {
  const today = '2026-12-19';
  const day = { holiday: false, weeklyOff: false };

  it('gives each day its letter and marks, as finalizing will see it', () => {
    expect(cellOf('2026-12-01', today, { status: 'PRESENT', late: true, source: 'SELF' }, true, day)).toEqual({ c: 'P', late: true });
    expect(cellOf('2026-12-02', today, { status: 'PRESENT', source: 'ADJUSTED', fieldDay: { kind: 'FIELD' } }, true, day)).toEqual({ c: 'P', field: 'F', edited: true });
    // Never checked out on a past day: a half day, as finalizing makes it; today it is still going.
    expect(cellOf('2026-12-03', today, { status: 'IN_PROGRESS' }, true, day)).toEqual({ c: 'H', missed: true });
    expect(cellOf(today, today, { status: 'IN_PROGRESS' }, true, day)).toEqual({ c: 'IN' });
    // Nothing recorded: absent on a working day, the holiday or weekly off it was otherwise; nothing yet today.
    expect(cellOf('2026-12-04', today, undefined, true, day)).toEqual({ c: 'A', none: true });
    expect(cellOf('2026-12-05', today, undefined, true, { holiday: true, weeklyOff: true })).toEqual({ c: 'HO' });
    expect(cellOf('2026-12-06', today, undefined, true, { holiday: false, weeklyOff: true })).toEqual({ c: 'WO' });
    expect(cellOf(today, today, undefined, true, day)).toEqual({ c: 'NONE' });
    expect(cellOf('2026-12-20', today, undefined, true, day)).toEqual({ c: '' });
    expect(cellOf('2026-12-04', today, { status: 'PRESENT' }, false, day)).toEqual({ c: '-' });
    expect(cellOf('2026-12-07', today, { status: 'ON_LEAVE', leave: { half: false, paid: true } }, true, day)).toEqual({ c: 'L' });
  });

  it("adds up each person's month, with the records' own pay and leave", () => {
    const recs = [
      { status: 'PRESENT' as const, late: true, payable: 1 },
      { status: 'HALF_DAY' as const, payable: 0.5 },
      undefined,
      { status: 'ON_LEAVE' as const, leave: { half: false, paid: true }, leaveDays: 1, payable: 1 },
      { status: 'IN_PROGRESS' as const },
      { status: 'WEEKLY_OFF' as const, payable: 1 },
    ];
    const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];
    const cells = days.map((d, i) => cellOf(d, today, recs[i], true, day));
    expect(totalsOf(cells, recs)).toEqual({ present: 1, halfDays: 2, absent: 1, leaveDays: 1, weeklyOffs: 1, holidays: 0, lateDays: 1, latePenaltyDays: 0, missedCheckouts: 1, payableDays: 4 });
  });

  it('looks at absences on Mondays and Fridays and next to holidays and leave', () => {
    // 2026-12-07 is a Monday, 2026-12-11 a Friday.
    const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'];
    const cells = [{ c: 'A' }, { c: 'P' }, { c: 'HO' }, { c: 'A' }, { c: 'A' }, { c: 'L' }] as const;
    expect(absenceLook(days, [...cells])).toEqual({ mondaysFridays: 2, nextToBreaks: 2, flagged: true });
    expect(absenceLook(days.slice(0, 2), [{ c: 'P' }, { c: 'A' }])).toEqual({ mondaysFridays: 0, nextToBreaks: 0, flagged: false });
  });
});
