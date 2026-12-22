import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { LIVE_SCAN_MS, OFFLINE_MAX_MS, SCAN_ID, SCAN_SIG, scanMessage, scanTime } from '../../src/hr/kioskRules.js';

/**
 * When a card scan kept offline counts (docs/HRMS.md §8; docs/DECISIONS.md D140): the tablet's time of the scan,
 * corrected by its clock, never older than a day, never before the kiosk was paired, never scanned after it was sent.
 */
describe('scanTime', () => {
  const now = Date.parse('2026-12-22T10:00:00Z');

  it('sent within a minute: live, at the server’s time', () => {
    expect(scanTime({ at: now - 5_000, sentAt: now - 4_000, now, pairedAt: null })).toEqual({ at: now, offline: false });
    expect(scanTime({ at: now - LIVE_SCAN_MS, sentAt: now, now, pairedAt: null })).toEqual({ at: now, offline: false });
  });

  it('kept offline: at the time it was made, by the server’s clock', () => {
    expect(scanTime({ at: now - 3_600_000, sentAt: now, now, pairedAt: null })).toEqual({ at: now - 3_600_000, offline: true });
  });

  it('a tablet whose clock is wrong: corrected by how far it was out when it sent the scan', () => {
    // Its clock is two hours behind: it scanned at its 06:00 and sent at its 08:00 (the server's 10:00).
    const behind = 2 * 3_600_000;
    expect(scanTime({ at: now - behind - 2 * 3_600_000, sentAt: now - behind, now, pairedAt: null })).toEqual({ at: now - 2 * 3_600_000, offline: true });
    // Ahead by a day: a scan sent at once is still live, at the server's time.
    expect(scanTime({ at: now + 86_400_000, sentAt: now + 86_400_000, now, pairedAt: null })).toEqual({ at: now, offline: false });
  });

  it('older than a day, before the kiosk was paired, or scanned after it was sent: refused', () => {
    expect(scanTime({ at: now - OFFLINE_MAX_MS - 60_000, sentAt: now, now, pairedAt: null })).toBe('TOO_OLD');
    expect(scanTime({ at: now - 3_600_000, sentAt: now, now, pairedAt: now - 1_800_000 })).toBe('TOO_OLD');
    expect(scanTime({ at: now + 60_000, sentAt: now, now, pairedAt: null })).toBe('TOO_OLD');
    expect(scanTime({ at: Number.NaN, sentAt: now, now, pairedAt: null })).toBe('TOO_OLD');
  });

  it('never in the future of the server', () => {
    // Scanned a moment after its own send time (the clock stepped back): within the slack, taken as now.
    expect(scanTime({ at: now - 10 * 60_000 + 4_000, sentAt: now - 10 * 60_000, now, pairedAt: null })).toEqual({ at: now, offline: false });
  });
});

describe('what a kiosk signs', () => {
  it('one field per line, and a signature the server checks the same way', () => {
    expect(scanMessage('k1', 'scan-0001', 'STORIES-STAFF:ABCDEFGHJKLM', 1)).toBe('k1\nscan-0001\nSTORIES-STAFF:ABCDEFGHJKLM\n1');
    const sig = createHmac('sha256', 'secret')
      .update(scanMessage('k1', 'scan-0001', 'X', 1))
      .digest('base64url');
    expect(sig).toMatch(SCAN_SIG);
    expect(SCAN_ID.test('0f8fad5b-d9cb-469f-a165-70867728950e')).toBe(true);
    // No underscore: a scan's record id is `{kioskId}_{scanId}`.
    expect(SCAN_ID.test('scan_0001')).toBe(false);
    expect(SCAN_ID.test('short')).toBe(false);
  });
});
