import { describe, expect, it } from 'vitest';

import { levelOf, moduleLevels } from '../admin/control/roleLevels';
import { addressLine, branchMapLink, isMapsLink } from '../data/org';
import { AREAS, type Permission } from '../generated/rbac';

// Organisation → Roles shows what a role gives module by module (2026-12-22, D96); Branches links each to its map.
const area = (key: string) => AREAS.find((a) => a.key === key)!;

describe('module levels', () => {
  it('sums up a role’s permissions in each area as None, View, Full or Custom', () => {
    const circulation = area('circulation');
    const all = Object.keys(circulation.permissions) as Permission[];
    expect(levelOf(circulation, new Set())).toBe('NONE');
    expect(levelOf(circulation, new Set(all))).toBe('FULL');
    expect(levelOf(circulation, new Set(['loans.issue']))).toBe('CUSTOM');
    expect(levelOf(area('collection'), new Set(['books.view']))).toBe('VIEW');
  });

  it('lists only the areas the role gives something in, marking those with a sensitive permission', () => {
    const levels = moduleLevels(['books.view', 'salary.view', 'loans.issue']);
    expect(levels.map((l) => l.key)).toEqual(expect.arrayContaining(['collection', 'circulation']));
    expect(levels.find((l) => l.key === 'collection')).toMatchObject({ level: 'VIEW', sensitive: false });
    expect(levels.find((l) => l.sensitive)).toBeTruthy();
    expect(levels.some((l) => l.key === 'members')).toBe(false);
  });
});

describe('branch map links', () => {
  it('accepts links copied from Google Maps only', () => {
    expect(isMapsLink('https://maps.app.goo.gl/abc')).toBe(true);
    expect(isMapsLink('https://www.google.com/maps/place/x')).toBe(true);
    expect(isMapsLink('https://maps.google.co.in/?q=1')).toBe(true);
    expect(isMapsLink('https://goo.gl/maps/xyz')).toBe(true);
    expect(isMapsLink('http://maps.app.goo.gl/abc')).toBe(false);
    expect(isMapsLink('https://example.com/maps/x')).toBe(false);
    expect(isMapsLink('https://google.evil.test/maps')).toBe(false);
    expect(isMapsLink('not a link')).toBe(false);
  });

  it('opens the saved link, else the check-in place, else the address', () => {
    const address = { line1: '12 MG Road', line2: '', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001' };
    expect(addressLine(address)).toBe('12 MG Road, Bengaluru, 560001');
    expect(branchMapLink({ mapUrl: 'https://maps.app.goo.gl/abc', address })).toBe('https://maps.app.goo.gl/abc');
    expect(branchMapLink({ checkInArea: { lat: 1, lng: 2, radiusM: 50 }, address })).toBe('https://www.google.com/maps/search/?api=1&query=1,2');
    expect(branchMapLink({ address })).toBe('https://www.google.com/maps/search/?api=1&query=12%20MG%20Road%2C%20Bengaluru%2C%20560001');
  });
});
