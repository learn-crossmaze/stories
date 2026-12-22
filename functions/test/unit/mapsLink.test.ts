import { describe, expect, it } from 'vitest';

import { isMapsLink } from '../../src/organization/branches.js';

// A branch's map link (2026-12-22, D96) must be one copied from Google Maps: it is opened from the Branches list.
describe('isMapsLink', () => {
  it('accepts Google Maps share links and Google’s /maps pages', () => {
    for (const ok of [
      'https://maps.app.goo.gl/abc',
      'https://g.page/central',
      'https://goo.gl/maps/xyz',
      'https://www.google.com/maps/place/x',
      'https://maps.google.co.in/?q=1',
      'https://google.in/maps',
    ]) {
      expect(isMapsLink(ok), ok).toBe(true);
    }
  });

  it('refuses other sites, look-alike hosts and Google pages that are not maps', () => {
    for (const bad of ['https://example.com/maps/x', 'https://google.evil.test/maps', 'https://maps.google.evil.test/', 'https://goo.gl/abc', 'https://www.google.com/search?q=x', 'not a link']) {
      expect(isMapsLink(bad), bad).toBe(false);
    }
  });
});
