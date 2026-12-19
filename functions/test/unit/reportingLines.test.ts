import { describe, expect, it } from 'vitest';

import { decidesAt, LINE_DEFAULTS, lineDue, lineSettingsOf, lineStage, lineTimes, nextOf } from '../../src/hr/approvalLine.js';
import { makesLoop, noticeDaysFor, noticeSettingsOf, NOTICE_DEFAULT_DAYS } from '../../src/hr/model.js';
import { addDays, exitChecklist, exitOpen } from '../../src/hr/resignations.js';
import { applicationKeys, emailKey, phoneKey } from '../../src/hiring/model.js';
import type { Membership } from '../../src/core/rbac.js';

// Reporting lines, resignations and hiring (docs/HRMS.md §15–16, docs/HIRING.md; docs/DECISIONS.md D64–D66).
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 19, 4, 30); // 10 am in India

describe('reporting line timing', () => {
  it('escalates after the hours set, with the reminder that many hours before', () => {
    expect(lineTimes(T0, { escalateAfterHours: 24, remindBeforeHours: 4 })).toEqual({ escalateAtMs: T0 + 24 * HOUR, remindAtMs: T0 + 20 * HOUR });
    // No reminder: none asked for, or not before the escalation.
    expect(lineTimes(T0, { escalateAfterHours: 24, remindBeforeHours: 0 }).remindAtMs).toBeNull();
    expect(lineTimes(T0, { escalateAfterHours: 4, remindBeforeHours: 4 }).remindAtMs).toBeNull();
  });

  it('keeps a request with the manager until its hours pass, whether or not the job has run', () => {
    const line = { escalateAt: T0 + 24 * HOUR };
    expect(lineStage(line, T0)).toBe('MANAGER');
    expect(lineStage(line, T0 + 24 * HOUR - 1)).toBe('MANAGER');
    expect(lineStage(line, T0 + 24 * HOUR)).toBe('OPEN');
    // A request made without a line (setting off, no manager) is open from the start.
    expect(lineStage(null, T0)).toBe('OPEN');
  });

  it('tells the job to remind once, then to escalate once', () => {
    const fresh = { escalateAt: T0 + 24 * HOUR, remindAt: T0 + 20 * HOUR, reminded: false, escalated: false };
    expect(lineDue(fresh, T0 + 19 * HOUR)).toBeNull();
    expect(lineDue(fresh, T0 + 20 * HOUR)).toBe('REMIND');
    expect(nextOf(fresh)).toBe(T0 + 20 * HOUR);
    const reminded = { ...fresh, reminded: true };
    expect(lineDue(reminded, T0 + 21 * HOUR)).toBeNull();
    expect(nextOf(reminded)).toBe(T0 + 24 * HOUR);
    expect(lineDue(reminded, T0 + 24 * HOUR)).toBe('ESCALATE');
    // A job that ran late escalates straight away (no reminder after the time has passed).
    expect(lineDue(fresh, T0 + 30 * HOUR)).toBe('ESCALATE');
    const done = { ...reminded, escalated: true };
    expect(lineDue(done, T0 + 40 * HOUR)).toBeNull();
    expect(nextOf(done)).toBeNull();
  });

  it('reads the setting, off until HR switches it on, and distrusts values outside the limits', () => {
    expect(lineSettingsOf(undefined)).toEqual(LINE_DEFAULTS);
    expect(LINE_DEFAULTS.on).toBe(false);
    expect(lineSettingsOf({ approvalLine: { on: true, escalateAfterHours: 48, remindBeforeHours: 6 } })).toEqual({ on: true, escalateAfterHours: 48, remindBeforeHours: 6 });
    expect(lineSettingsOf({ approvalLine: { on: true, escalateAfterHours: 0, remindBeforeHours: 2.5 } })).toEqual({ on: true, escalateAfterHours: 24, remindBeforeHours: 4 });
    expect(lineSettingsOf({ approvalLine: { on: 'yes', escalateAfterHours: 3, remindBeforeHours: 5 } })).toEqual({ on: false, escalateAfterHours: 3, remindBeforeHours: 0 });
  });

  it('lets a manager decide only with the permission at the person’s branch', () => {
    const m = (roles: string[], branchIds: string[], status = 'ACTIVE') => ({ roles, branchIds, status, orgType: 'CORPORATE' }) as unknown as Membership;
    expect(decidesAt(m(['SENIOR_LIBRARIAN'], ['b1']), 'leave.approve', 'b1')).toBe(true);
    expect(decidesAt(m(['SENIOR_LIBRARIAN'], ['b1']), 'leave.approve', 'b2')).toBe(false);
    expect(decidesAt(m(['SENIOR_LIBRARIAN'], ['b1']), 'leave.approve', null)).toBe(false);
    expect(decidesAt(m(['LIBRARIAN'], ['b1']), 'leave.approve', 'b1')).toBe(false);
    expect(decidesAt(m(['SENIOR_LIBRARIAN'], ['b1'], 'REVOKED'), 'leave.approve', 'b1')).toBe(false);
    expect(decidesAt(null, 'leave.approve', 'b1')).toBe(false);
  });
});

describe('no loops in the reporting lines', () => {
  const chart = (pairs: Record<string, string | null>) => async (e: string) => pairs[e] ?? null;

  it('refuses a manager who reports to the person, directly or through others', async () => {
    // a <- b <- c: c reports to b, b to a.
    const lines = chart({ a: null, b: 'a', c: 'b' });
    expect(await makesLoop('a', 'b', lines)).toBe(true);
    expect(await makesLoop('a', 'c', lines)).toBe(true);
    expect(await makesLoop('c', 'a', lines)).toBe(false);
    expect(await makesLoop('d', 'c', lines)).toBe(false);
  });

  it('stops on a loop among others, and on a chain too long to be real', async () => {
    expect(await makesLoop('x', 'p', chart({ p: 'q', q: 'p' }))).toBe(false);
    const long: Record<string, string> = {};
    for (let i = 0; i < 100; i++) long[`e${i}`] = `e${i + 1}`;
    expect(await makesLoop('x', 'e0', chart(long), 60)).toBe(true);
  });
});

describe('notice periods and the exit checklist', () => {
  it('takes the job title’s own notice, else the organization’s, else 30 days', () => {
    expect(noticeSettingsOf(undefined)).toEqual({ defaultDays: NOTICE_DEFAULT_DAYS, byDesignation: {} });
    const s = noticeSettingsOf({ noticePeriods: { defaultDays: 45, byDesignation: { d1: 90, d2: -1, d3: 0 } } });
    expect(s).toEqual({ defaultDays: 45, byDesignation: { d1: 90, d3: 0 } });
    expect([noticeDaysFor(s, 'd1'), noticeDaysFor(s, 'd2'), noticeDaysFor(s, 'd3'), noticeDaysFor(s, null)]).toEqual([90, 45, 0, 45]);
  });

  it('counts days across months and years', () => {
    expect(addDays('2026-12-19', 30)).toBe('2027-01-18');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('needs every exit item done before the offboarding completes', () => {
    const items = exitChecklist();
    expect(items.map((i) => i.key)).toEqual(['handover', 'documents', 'settlement']);
    expect(exitOpen(items)).toHaveLength(3);
    expect(exitOpen(items.map((i) => ({ ...i, done: true })))).toEqual([]);
  });
});

describe('the same candidate twice', () => {
  it('compares phone numbers by their last ten digits, and emails without case', () => {
    expect([phoneKey('+91 98450 12345'), phoneKey('098450 12345'), phoneKey('9845012345'), phoneKey('123')]).toEqual(['9845012345', '9845012345', '9845012345', null]);
    expect(emailKey('Lata@Example.com')).toBe(emailKey('lata@example.com '));
    expect(emailKey('')).toBeNull();
    const k = applicationKeys('o1', '+91 98450 12345', 'lata@example.com');
    expect(k.phone).toBe('o1_p_9845012345');
    expect(k.email).toMatch(/^o1_e_[0-9a-f]{32}$/);
    // The key document's name holds nothing of the email.
    expect(k.email).not.toContain('lata');
  });
});
