// Delivery maps, partner terms and member letters: the parts that need no emulator (docs/DELIVERY.md §8–§9,
// docs/PARTNERS.md, docs/MEMBER_LETTERS.md).
import { afterEach, describe, expect, it } from 'vitest';

import { GoogleMaps, MapsError, nearestNextOrder, setMapsTransport, straightMeters } from '../../src/core/maps.js';
import { partnerCode, partnerOff, type PartnerTerms } from '../../src/core/partners.js';
import { handedOver, handoverCode, handoverHash, newHandover } from '../../src/delivery/handover.js';
import { feeFor } from '../../src/delivery/model.js';
import { fill, unknownPlaceholders, usedPlaceholders } from '../../src/memberLetters/model.js';
import { featuredLines } from '../../src/memberLetters/pdf.js';
import { shortName } from '../../src/memberLetters/verify.js';

const BANDS = [
  { upToKm: 8, feeMinor: 6000 },
  { upToKm: 3, feeMinor: 3000 },
];

describe('delivery fee by distance', () => {
  it('is the flat fee without bands, whatever the distance', () => {
    expect(feeFor({ feeMinor: 5000, feeBands: [] }, 2)).toEqual({ feeMinor: 5000, basis: { kind: 'FLAT', why: 'NO_BANDS' } });
  });
  it('falls back to the flat fee, saying why, when the distance is not known', () => {
    expect(feeFor({ feeMinor: 5000, feeBands: BANDS }, null)).toEqual({ feeMinor: 5000, basis: { kind: 'FLAT', why: 'MAPS_OFF' } });
    expect(feeFor({ feeMinor: 5000, feeBands: BANDS }, null, 'MAPS_FAILED').basis).toEqual({ kind: 'FLAT', why: 'MAPS_FAILED' });
  });
  it('takes the first band the distance falls in, bands in any order', () => {
    expect(feeFor({ feeMinor: 5000, feeBands: BANDS }, 2.04)).toEqual({ feeMinor: 3000, basis: { kind: 'DISTANCE', km: 2, upToKm: 3 } });
    expect(feeFor({ feeMinor: 5000, feeBands: BANDS }, 3)).toMatchObject({ feeMinor: 3000 });
    expect(feeFor({ feeMinor: 5000, feeBands: BANDS }, 3.01)).toMatchObject({ feeMinor: 6000, basis: { upToKm: 8 } });
  });
  it('charges the last band beyond it (the PIN code list decides who is too far)', () => {
    expect(feeFor({ feeMinor: 5000, feeBands: BANDS }, 12.36)).toEqual({ feeMinor: 6000, basis: { kind: 'DISTANCE', km: 12.4, upToKm: null } });
  });
});

describe('route order without Google', () => {
  const branch = { lat: 12.97, lng: 77.59 };
  it('measures straight-line distance', () => {
    expect(straightMeters(branch, branch)).toBe(0);
    // One degree of latitude is about 111 km.
    expect(Math.round(straightMeters({ lat: 12, lng: 77 }, { lat: 13, lng: 77 }) / 1000)).toBe(111);
  });
  it('visits the nearest stop not yet visited each time', () => {
    const far = { lat: 13.07, lng: 77.59 };
    const near = { lat: 12.98, lng: 77.59 };
    const middle = { lat: 13.02, lng: 77.59 };
    expect(nearestNextOrder(branch, [far, near, middle])).toEqual([1, 2, 0]);
    expect(nearestNextOrder(branch, [])).toEqual([]);
  });
});

describe('Google Maps calls', () => {
  afterEach(() => setMapsTransport(null));
  const maps = new GoogleMaps('test-key');

  it('turns a call that does not answer into a plain message without the key', async () => {
    setMapsTransport(async () => {
      throw new Error('ECONNRESET test-key');
    });
    const e = await maps.roadMeters({ lat: 1, lng: 1 }, { lat: 2, lng: 2 }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(MapsError);
    expect((e as Error).message).toBe('Google Maps did not answer (road distance).');
    expect((e as Error).message).not.toContain('test-key');
  });
  it('refuses an answer that is not a success or is not JSON', async () => {
    setMapsTransport(async () => ({ status: 403, body: '{}' }));
    await expect(maps.suggest('MG Road', 'tok', null)).rejects.toThrow('HTTP 403');
    setMapsTransport(async () => ({ status: 200, body: '<html>' }));
    await expect(maps.suggest('MG Road', 'tok', null)).rejects.toThrow("can't read");
  });
  it('sends the key in a header to Places and Routes, and reads the suggestions', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    setMapsTransport(async (url, init) => {
      seen.push({ url, headers: init.headers });
      return {
        status: 200,
        body: JSON.stringify({
          suggestions: [
            { placePrediction: { placeId: 'ChIJabcdefghij', structuredFormat: { mainText: { text: '12 MG Road' }, secondaryText: { text: 'Bengaluru' } } } },
            { placePrediction: { placeId: 'bad id!' } },
          ],
        }),
      };
    });
    expect(await maps.suggest('12 MG', 'tok', { lat: 12.9, lng: 77.5 })).toEqual([{ placeId: 'ChIJabcdefghij', main: '12 MG Road', secondary: 'Bengaluru' }]);
    expect(seen[0].headers['X-Goog-Api-Key']).toBe('test-key');
    expect(seen[0].url).not.toContain('test-key');
  });
  it('gives no checked location for an address Google places only roughly', async () => {
    const answer = (extra: object) =>
      setMapsTransport(async () => ({
        status: 200,
        body: JSON.stringify({
          status: 'OK',
          results: [
            {
              place_id: 'ChIJabcdefghij',
              formatted_address: '12 MG Road, Bengaluru',
              geometry: { location: { lat: 12.97, lng: 77.6 }, location_type: 'ROOFTOP' },
              address_components: [{ long_name: '560001', types: ['postal_code'] }],
              ...extra,
            },
          ],
        }),
      }));
    answer({});
    expect(await maps.geocode('12 MG Road')).toMatchObject({ geo: { lat: 12.97, lng: 77.6 }, postalCode: '560001', line1: '12 MG Road' });
    answer({ geometry: { location: { lat: 12.97, lng: 77.6 }, location_type: 'APPROXIMATE' } });
    expect(await maps.geocode('Bengaluru')).toBeNull();
    answer({ partial_match: true });
    expect(await maps.geocode('12 MG Rd')).toBeNull();
    setMapsTransport(async () => ({ status: 200, body: JSON.stringify({ status: 'ZERO_RESULTS', results: [] }) }));
    expect(await maps.geocode('nowhere')).toBeNull();
    setMapsTransport(async () => ({ status: 200, body: JSON.stringify({ status: 'REQUEST_DENIED' }) }));
    await expect(maps.geocode('12 MG Road')).rejects.toBeInstanceOf(MapsError);
  });
  it("keeps the given order when Google's order is not a full one", async () => {
    const stops = [
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
      { lat: 3, lng: 3 },
    ];
    setMapsTransport(async () => ({ status: 200, body: JSON.stringify({ routes: [{ distanceMeters: 9000, duration: '1200s', optimizedIntermediateWaypointIndex: [2, 0, 1] }] }) }));
    expect(await maps.bestOrder({ lat: 0, lng: 0 }, stops)).toEqual({ order: [2, 0, 1], meters: 9000, seconds: 1200 });
    setMapsTransport(async () => ({ status: 200, body: JSON.stringify({ routes: [{ distanceMeters: 9000, optimizedIntermediateWaypointIndex: [2, 2, 1] }] }) }));
    expect((await maps.bestOrder({ lat: 0, lng: 0 }, stops)).order).toEqual([0, 1, 2]);
    await expect(
      maps.bestOrder(
        { lat: 0, lng: 0 },
        Array.from({ length: 26 }, () => stops[0]),
      ),
    ).rejects.toThrow('at most 25');
  });
});

describe('handover code', () => {
  it('is 4 digits, the same each time for a visit, and checked by its keyed hash', () => {
    const code = handoverCode('d1', 'nonce');
    expect(code).toMatch(/^\d{4}$/);
    expect(handoverCode('d1', 'nonce')).toBe(code);
    expect(handoverHash('d1', code)).not.toBe(handoverHash('d2', code));
    const h = newHandover('d1');
    expect(h).toMatchObject({ status: 'WAITING', tries: 0 });
    expect(h.hash).toBe(handoverHash('d1', handoverCode('d1', h.nonce)));
    expect(JSON.stringify(h)).not.toContain(`"${handoverCode('d1', h.nonce)}"`);
  });
  it('lets a visit count as delivered only once the code is given or confirmed', () => {
    expect(handedOver(null)).toBe(true);
    expect(handedOver({ status: 'WAITING', nonce: 'n', hash: 'h', tries: 0 })).toBe(false);
    expect(handedOver({ status: 'LOCKED', nonce: 'n', hash: 'h', tries: 5 })).toBe(false);
    expect(handedOver({ status: 'VERIFIED', nonce: 'n', hash: 'h', tries: 1 })).toBe(true);
    expect(handedOver({ status: 'CONFIRMED', nonce: 'n', hash: 'h', tries: 5 })).toBe(true);
  });
});

describe('partner terms', () => {
  const terms = (t: Partial<PartnerTerms>): PartnerTerms => ({ discountBps: 0, planIds: [], specialPrices: [], billTo: 'MEMBER', ...t });
  it('takes the discount off every plan, or only the plans named', () => {
    expect(partnerOff(terms({ discountBps: 1000 }), 'p1', 'MONTHLY', 50000)).toBe(5000);
    expect(partnerOff(terms({ discountBps: 1000, planIds: ['p2'] }), 'p1', 'MONTHLY', 50000)).toBe(0);
    expect(partnerOff(terms({ discountBps: 1000, planIds: ['p1'] }), 'p1', 'MONTHLY', 50000)).toBe(5000);
  });
  it('uses a special price in place of the discount, never below nothing', () => {
    const t = terms({ discountBps: 1000, specialPrices: [{ planId: 'p1', duration: 'YEARLY', priceMinor: 400000 }] });
    expect(partnerOff(t, 'p1', 'YEARLY', 500000)).toBe(100000);
    expect(partnerOff(t, 'p1', 'MONTHLY', 50000)).toBe(5000);
    expect(partnerOff(terms({ specialPrices: [{ planId: 'p1', duration: 'YEARLY', priceMinor: 600000 }] }), 'p1', 'YEARLY', 500000)).toBe(0);
  });
  it('never takes off more than the price', () => {
    expect(partnerOff(terms({ discountBps: 10000 }), 'p1', 'MONTHLY', 50000)).toBe(50000);
  });
  it('reads a code as members type it', () => {
    expect(partnerCode.parse(' greenwood24 ')).toBe('GREENWOOD24');
    expect(partnerCode.safeParse('ab').success).toBe(false);
    expect(partnerCode.safeParse('GREEN-WOOD').success).toBe(false);
  });
});

describe('member letters', () => {
  it('fills placeholders, leaving unknown or missing ones empty', () => {
    expect(fill('Dear {{ member_name }}, member {{member_number}}{{plan_name}}.', { member_name: 'Asha Rao', member_number: 'M-0001' })).toBe('Dear Asha Rao, member M-0001.');
    expect(usedPlaceholders('{{a_b}} {{a_b}} {{member_name}}')).toEqual(['a_b', 'member_name']);
    expect(unknownPlaceholders('{{member_name}} {{shoe_size}} {{Bad}}')).toEqual(['shoe_size']);
  });
  it('features a line that is a placeholder alone (a name on a certificate)', () => {
    expect(featuredLines('This certifies that\n{{member_name}}\nhas read {{books_read}} books\n  {{ challenge_name }}  ')).toEqual([1, 3]);
  });
  it('names the member on the public page by first name and initial only', () => {
    expect(shortName('Asha Rao')).toBe('Asha R.');
    expect(shortName('  Asha   devi  rao ')).toBe('Asha R.');
    expect(shortName('Asha')).toBe('Asha');
    expect(shortName('')).toBe('');
  });
});
