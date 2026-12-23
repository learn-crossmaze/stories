import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import * as plans from '../../src/billing/plans.js';
import * as subs from '../../src/billing/subscriptions.js';
import * as catalog from '../../src/catalogue/books.js';
import { db } from '../../src/core/firebase.js';
import { setMapsTransport, type MapsTransport } from '../../src/core/maps.js';
import { isSealed } from '../../src/core/secrets.js';
import { handoverCode } from '../../src/delivery/handover.js';
import * as handover from '../../src/delivery/handover.js';
import * as dmaps from '../../src/delivery/maps.js';
import * as dmember from '../../src/delivery/member.js';
import { istDate } from '../../src/delivery/model.js';
import * as orders from '../../src/delivery/orders.js';
import * as dsettings from '../../src/delivery/settings.js';
import * as copies from '../../src/inventory/copies.js';
import * as me from '../../src/members/me.js';
import * as members from '../../src/members/members.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import * as platformMaps from '../../src/platform/maps.js';
import { address, auditEntries, call, contact, createUser, failure, resetEmulators, type TestUser } from './helpers.js';

// Delivery maps and the handover code (docs/DELIVERY.md §8–§9): Google is never reached here; a fake answers in its
// place (core/maps.ts `setMapsTransport`), or fails, and every use of it has a way that works without it.

let sa: TestUser, bm: TestUser, lib: TestUser, northLib: TestUser, rider: TestUser, rider2: TestUser;
let org: string, central: string, north: string, plan: string, authorId: string;

const BRANCH_AT = { lat: 12.975, lng: 77.6 };
const PLACE = 'ChIJ_test_place_0001';
const SESSION = 'session-0001';
const home = { ...address, landmark: '' };
const get = async (p: string) => (await db.doc(`orgs/${org}/${p}`).get()).data()!;

async function grant(u: TestUser, roles: string[], branchIds: string[]) {
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
}
const settings = (extra: Record<string, unknown> = {}) =>
  call(dsettings.saveSettings, bm, {
    orgId: org,
    branchId: central,
    enabled: true,
    feeMinor: 5000,
    pincodes: [],
    slots: ['10:00–13:00'],
    location: BRANCH_AT,
    methods: { OWN: true, MANUAL: true },
    couriers: {},
    ...extra,
  });
const saveMaps = (input: Record<string, unknown>, by = sa, requestId?: string) => call(platformMaps.saveSettings, by, input, requestId);

async function member(fullName: string, email?: string) {
  const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const { memberId } = await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName, dob: '1990-05-01', phone, address, ...(email ? { email } : {}) });
  const { subscriptionId, amountDue } = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, lib, { orgId: org, memberId, planId: plan });
  await call(subs.recordOfflinePayment, lib, { orgId: org, subscriptionId, method: 'OFFLINE_CASH', amountMinor: amountDue.totalMinor });
  return memberId;
}
async function copy(title: string) {
  const { bookId } = await call<{ bookId: string }>(catalog.create, sa, {
    title,
    isbn: '',
    authorIds: [authorId],
    language: 'en',
    genres: ['FICTION'],
    ageGroup: 'ADULTS',
    readingLevel: 'INTERMEDIATE',
  });
  return (await call<{ codes: string[] }>(copies.acquire, lib, { orgId: org, branchId: central, bookId, quantity: 1, acquisitionCostMinor: 30000 })).codes[0];
}
const book = (memberId: string, addr: Record<string, unknown> = home, by = lib) =>
  call<{ deliveryId: string; feeMinor: number; feeBasis: unknown; locationChecked: boolean }>(orders.create, by, {
    orgId: org,
    branchId: central,
    memberId,
    kind: 'DELIVER',
    date: istDate(1),
    slot: '10:00–13:00',
    address: addr,
    note: 'Two thrillers please',
  });

/**
 * A fake Google: Places (autocomplete and details), Geocoding and Routes, answering from `road` (metres by road to
 * any address) and recording each call. `fail` makes every call fail as a timeout would.
 */
function fakeGoogle(opts: { road?: number; fail?: boolean; order?: number[]; geocodeFinds?: boolean } = {}) {
  const calls: { url: string; key: string | undefined; body: Record<string, unknown> }[] = [];
  const t: MapsTransport = async (url, init) => {
    const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ url, key: init.headers['X-Goog-Api-Key'] ?? new URL(url).searchParams.get('key') ?? undefined, body });
    if (opts.fail) throw new Error('timeout');
    const json = (v: unknown) => ({ status: 200, body: JSON.stringify(v) });
    if (url.includes('places:autocomplete')) {
      return json({ suggestions: [{ placePrediction: { placeId: PLACE, structuredFormat: { mainText: { text: '12 MG Road' }, secondaryText: { text: 'Bengaluru, Karnataka' } } } }] });
    }
    if (url.includes('/v1/places/')) {
      return json({
        formattedAddress: '12, MG Road, Shanthala Nagar, Bengaluru, Karnataka 560001, India',
        location: { latitude: 12.9752, longitude: 77.6069 },
        addressComponents: [
          { longText: '12', types: ['street_number'] },
          { longText: 'MG Road', types: ['route'] },
          { longText: 'Shanthala Nagar', types: ['sublocality_level_1'] },
          { longText: 'Bengaluru', types: ['locality'] },
          { longText: 'Karnataka', types: ['administrative_area_level_1'] },
          { longText: '560001', types: ['postal_code'] },
        ],
      });
    }
    if (url.includes('geocode')) {
      if (opts.geocodeFinds === false) return json({ status: 'ZERO_RESULTS', results: [] });
      return json({
        status: 'OK',
        results: [{ place_id: PLACE, formatted_address: '12, MG Road, Bengaluru', geometry: { location: { lat: 12.9752, lng: 77.6069 }, location_type: 'ROOFTOP' }, address_components: [] }],
      });
    }
    if (url.includes('computeRoutes')) {
      const stops = (body.intermediates as unknown[] | undefined)?.length ?? 0;
      return json({ routes: [{ distanceMeters: opts.road ?? 4200, duration: '900s', ...(stops ? { optimizedIntermediateWaypointIndex: opts.order ?? [...Array(stops).keys()] } : {}) }] });
    }
    return { status: 404, body: '{}' };
  };
  setMapsTransport(t);
  return calls;
}

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [bm, lib, northLib, rider, rider2] = await Promise.all(['bm', 'lib', 'northlib', 'rider', 'rider2'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await grant(bm, ['SENIOR_LIBRARIAN'], [central]);
  await grant(lib, ['LIBRARIAN'], [central]);
  await grant(northLib, ['LIBRARIAN'], [north]);
  await grant(rider, ['DELIVERY_PERSON'], [central]);
  await grant(rider2, ['DELIVERY_PERSON'], [central]);
  authorId = (await call<{ id: string }>(catalog.authors.create, sa, { name: 'Ruskin Bond' })).id;
  plan = (
    await call<{ planId: string }>(plans.create, sa, {
      orgId: org,
      name: 'Home Two',
      options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
      depositMinor: 0,
      maxSimultaneousBooks: 2,
      audiences: ['CHILDREN', 'TEENS', 'ADULTS'],
      deliveryEligible: true,
    })
  ).planId;
});
afterEach(() => setMapsTransport(null));

describe('the Maps key', () => {
  it('only a Super Admin saves it; it is sealed, never shown, and the change is audited once', async () => {
    expect(await failure(saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' }, bm))).toBe('FORBIDDEN');
    expect(await failure(call(platformMaps.settings, bm, {}, null))).toBe('FORBIDDEN');
    // Switching on without a key is refused in plain words.
    expect(await failure(saveMaps({ enabled: true }))).toBe('INVALID_INPUT');
    expect(await failure(saveMaps({ enabled: true, apiKey: 'not a key!' }))).toBe('INVALID_INPUT');

    const requestId = randomUUID();
    expect(await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' }, sa, requestId)).toEqual({ enabled: true, hasApiKey: true });
    // A replay answers the same and changes nothing more.
    expect(await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' }, sa, requestId)).toEqual({ enabled: true, hasApiKey: true });
    const stored = await db.doc('platform/maps').get();
    expect(isSealed(stored.get('apiKey'))).toBe(true);
    expect(JSON.stringify(stored.data())).not.toContain('AIzaTestKey_0123456789');
    const view = await call<Record<string, unknown>>(platformMaps.settings, sa, {}, null);
    expect(view).toMatchObject({ enabled: true, hasApiKey: true, keyUnreadable: false });
    expect(JSON.stringify(view)).not.toContain('AIzaTestKey');

    // Left blank, the saved key is kept (switching off keeps it too).
    await saveMaps({ enabled: false });
    expect(await call(platformMaps.settings, sa, {}, null)).toMatchObject({ enabled: false, hasApiKey: true });
    const audit = (await db.collection('platformAuditLogs').where('action', '==', 'maps.settings').get()).docs.map((d) => d.data());
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain('AIzaTestKey');
    expect(audit.map((a) => a.after)).toEqual(
      expect.arrayContaining([
        { enabled: true, keyChanged: true },
        { enabled: false, keyChanged: false },
      ]),
    );
  });

  it('a Super Admin tries the key, and learns in plain words when Google refuses it', async () => {
    expect(await failure(call(platformMaps.testMaps, sa, { text: 'MG Road, Bengaluru' }, null))).toBe('MAPS_OFF');
    await saveMaps({ enabled: false, apiKey: 'AIzaTestKey_0123456789' });
    const calls = fakeGoogle();
    expect(await call(platformMaps.testMaps, sa, { text: 'MG Road, Bengaluru' }, null)).toEqual({ found: true, formatted: '12, MG Road, Bengaluru' });
    expect(calls[0].key).toBe('AIzaTestKey_0123456789');
    fakeGoogle({ fail: true });
    expect(await failure(call(platformMaps.testMaps, sa, { text: 'MG Road, Bengaluru' }, null))).toBe('MAPS_ERROR');
    expect(await failure(call(platformMaps.testMaps, bm, { text: 'MG Road, Bengaluru' }, null))).toBe('FORBIDDEN');
  });
});

describe('address search', () => {
  it('is off until the key is saved and on, and the module is on at the branch', async () => {
    await settings();
    const calls = fakeGoogle();
    const search = (by = lib, branchId = central) => call(dmaps.searchAddress, by, { orgId: org, branchId, text: '12 MG', sessionToken: SESSION }, null);
    expect(await failure(search())).toBe('MAPS_OFF');
    await saveMaps({ enabled: false, apiKey: 'AIzaTestKey_0123456789' });
    expect(await failure(search())).toBe('MAPS_OFF');
    await saveMaps({ enabled: true });
    expect(await search()).toEqual({ suggestions: [{ placeId: PLACE, main: '12 MG Road', secondary: 'Bengaluru, Karnataka' }] });
    // Searches near the branch.
    expect(calls.at(-1)!.body).toMatchObject({ includedRegionCodes: ['in'], locationBias: { circle: { center: { latitude: BRANCH_AT.lat } } } });
    await call(modules.set, sa, { orgId: org, branchId: central, states: { deliveryMaps: 'OFF' } });
    expect(await failure(search())).toBe('MAPS_OFF');
  });

  it('needs delivery.manage at the branch; a rider and another branch are refused', async () => {
    fakeGoogle();
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    expect(await failure(call(dmaps.searchAddress, rider, { orgId: org, branchId: central, text: '12 MG', sessionToken: SESSION }, null))).toBe('FORBIDDEN');
    expect(await failure(call(dmaps.searchAddress, northLib, { orgId: org, branchId: central, text: '12 MG', sessionToken: SESSION }, null))).toBe('FORBIDDEN');
    expect(await failure(call(dmaps.searchAddress, lib, { orgId: org, branchId: central, text: 'MG', sessionToken: SESSION }, null))).toBe('INVALID_INPUT');
    const { address: found } = await call<{ address: Record<string, unknown> }>(dmaps.placeAddress, lib, { orgId: org, branchId: central, placeId: PLACE, sessionToken: SESSION }, null);
    expect(found).toMatchObject({ line1: '12, MG Road', line2: 'Shanthala Nagar', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001', geo: { lat: 12.9752, lng: 77.6069 } });
  });

  it('Google failing gives a plain refusal, and the address can still be typed', async () => {
    fakeGoogle({ fail: true });
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    expect(await failure(call(dmaps.searchAddress, lib, { orgId: org, branchId: central, text: '12 MG', sessionToken: SESSION }, null))).toBe('MAPS_ERROR');
  });

  it('members search near their home branch, only for their own membership', async () => {
    fakeGoogle();
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    const memberId = await member('Asha Rao', 'asha@stories.test');
    const asha = await createUser('asha@stories.test');
    const stranger = await createUser('stranger@stories.test');
    await call(me.overview, asha, {}, null);
    expect(await call(dmaps.searchAddressForMember, asha, { orgId: org, memberId, text: '12 MG', sessionToken: SESSION }, null)).toMatchObject({ suggestions: [{ placeId: PLACE }] });
    expect(await failure(call(dmaps.searchAddressForMember, stranger, { orgId: org, memberId, text: '12 MG', sessionToken: SESSION }, null))).toBe('FORBIDDEN');
  });
});

describe('fee by distance and the checked location', () => {
  const bands = [
    { upToKm: 3, feeMinor: 3000 },
    { upToKm: 8, feeMinor: 6000 },
  ];

  it('Maps off: the flat fee, saying why, and the address as typed', async () => {
    await settings({ feeBands: bands });
    const memberId = await member('Asha Rao');
    const r = await book(memberId);
    expect(r).toMatchObject({ feeMinor: 5000, feeBasis: { kind: 'FLAT', why: 'MAPS_OFF' }, locationChecked: false });
    expect((await get(`deliveries/${r.deliveryId}`)).address).toMatchObject({ checked: false, geo: null });
  });

  it('Maps on: a typed address gets a checked location, and the fee is from its road distance', async () => {
    await settings({ feeBands: bands });
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    const calls = fakeGoogle({ road: 4200 });
    const memberId = await member('Asha Rao');
    const r = await book(memberId);
    expect(r).toMatchObject({ feeMinor: 6000, feeBasis: { kind: 'DISTANCE', km: 4.2, upToKm: 8 }, locationChecked: true });
    const d = await get(`deliveries/${r.deliveryId}`);
    expect(d.address).toMatchObject({ checked: true, geo: { lat: 12.9752, lng: 77.6069 } });
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual(['maps.googleapis.com', 'routes.googleapis.com']);
    const [entry] = await auditEntries(org, 'delivery.request');
    expect(entry.after).toMatchObject({ locationChecked: true, fee: 6000, feeBasis: { kind: 'DISTANCE' } });

    // The member's saved address, already checked, is not looked up again: only the distance is measured.
    await call(orders.cancel, lib, { orgId: org, deliveryId: r.deliveryId, reason: 'Booked twice by mistake' });
    const before = calls.length;
    const again = await book(memberId, { ...home, geo: d.address.geo });
    expect(again).toMatchObject({ locationChecked: true });
    expect(calls.slice(before).map((c) => new URL(c.url).hostname)).toEqual(['routes.googleapis.com']);
  });

  // The place as the search form fills it in (Google's lines for PLACE, core/maps.ts `addressFrom`).
  const chosenPlace = { line1: '12, MG Road', line2: 'Shanthala Nagar', landmark: '', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001', placeId: PLACE };
  const GOOGLE_AT = { lat: 12.9752, lng: 77.6069 };
  const routeTo = (calls: { url: string; body: Record<string, unknown> }[]) =>
    calls.filter((c) => c.url.includes('computeRoutes')).map((c) => (c.body.destination as { location: { latLng: { latitude: number; longitude: number } } }).location.latLng);

  it('a place chosen in search takes its location from Google, never from the browser', async () => {
    await settings({ feeBands: bands });
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    const calls = fakeGoogle({ road: 1500 });
    const memberId = await member('Asha Rao');
    const r = await book(memberId, { ...chosenPlace, geo: { lat: 1, lng: 1 } });
    expect(r).toMatchObject({ feeMinor: 3000, locationChecked: true });
    expect((await get(`deliveries/${r.deliveryId}`)).address).toMatchObject({ geo: GOOGLE_AT, placeId: PLACE, line1: '12, MG Road' });
    expect(calls.some((c) => c.url.includes('geocode'))).toBe(false);
    expect(routeTo(calls)).toEqual([{ latitude: GOOGLE_AT.lat, longitude: GOOGLE_AT.lng }]);
  });

  it('a place sent with other lines is not trusted for them: the typed lines are looked up', async () => {
    await settings({ feeBands: bands });
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    // A place next to the branch, with a far address typed in its lines: Google can't place the lines, so the flat fee.
    const calls = fakeGoogle({ road: 1500, geocodeFinds: false });
    const memberId = await member('Asha Rao');
    const far = { ...chosenPlace, line1: '88 Far Away Layout', line2: '', geo: BRANCH_AT };
    const r = await book(memberId, far);
    expect(r).toMatchObject({ feeMinor: 5000, feeBasis: { kind: 'FLAT', why: 'UNCHECKED' }, locationChecked: false });
    expect((await get(`deliveries/${r.deliveryId}`)).address).toMatchObject({ checked: false, placeId: null, line1: '88 Far Away Layout' });
    expect(calls.some((c) => c.url.includes('geocode'))).toBe(true);
    expect(routeTo(calls)).toEqual([]);
  });

  it('a pin from the browser never sets the fee: a pin at the branch with a far address pays the flat fee', async () => {
    await settings({ feeBands: bands });
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    const calls = fakeGoogle({ road: 1500, geocodeFinds: false });
    const memberId = await member('Asha Rao');
    const r = await book(memberId, { ...home, line1: '88 Far Away Layout', geo: BRANCH_AT });
    expect(r).toMatchObject({ feeMinor: 5000, feeBasis: { kind: 'FLAT', why: 'UNCHECKED' }, locationChecked: false });
    // Kept for the rider, unchecked; and nothing was measured from it.
    expect((await get(`deliveries/${r.deliveryId}`)).address).toMatchObject({ checked: false, geo: BRANCH_AT });
    expect(routeTo(calls)).toEqual([]);
    const [entry] = await auditEntries(org, 'delivery.request');
    expect(entry.after).toMatchObject({ locationChecked: false, fee: 5000, feeBasis: { kind: 'FLAT', why: 'UNCHECKED' } });
  });

  it("a pin is checked against Google's location for the typed lines: kept when near, replaced when far", async () => {
    await settings({ feeBands: bands });
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    const calls = fakeGoogle({ road: 4200 });
    // At the branch, about 750 m from where Google places the lines: replaced, and the distance is from Google's.
    const m1 = await member('Asha Rao');
    const far = await book(m1, { ...home, geo: BRANCH_AT });
    expect(far).toMatchObject({ feeMinor: 6000, feeBasis: { kind: 'DISTANCE' }, locationChecked: true });
    expect((await get(`deliveries/${far.deliveryId}`)).address.geo).toEqual(GOOGLE_AT);
    // At the gate, a few metres away: kept as the member set it.
    const gate = { lat: 12.9753, lng: 77.607 };
    const m2 = await member('Ravi Kumar');
    const near = await book(m2, { ...home, geo: gate });
    expect(near).toMatchObject({ locationChecked: true });
    expect((await get(`deliveries/${near.deliveryId}`)).address.geo).toEqual(gate);
    expect(routeTo(calls)).toEqual([
      { latitude: GOOGLE_AT.lat, longitude: GOOGLE_AT.lng },
      { latitude: gate.lat, longitude: gate.lng },
    ]);
  });

  it('Google failing: the booking still goes through, with the flat fee and the address unchecked', async () => {
    await settings({ feeBands: bands });
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    fakeGoogle({ fail: true });
    const memberId = await member('Asha Rao');
    const r = await book(memberId);
    expect(r).toMatchObject({ feeMinor: 5000, feeBasis: { kind: 'FLAT', why: 'NO_LOCATION' }, locationChecked: false });
    // A pin dropped by hand is kept for the rider but can't be checked, so it sets no distance.
    const m2 = await member('Ravi Kumar');
    const pinned = await book(m2, { ...home, geo: { lat: 12.98, lng: 77.61 } });
    expect(pinned).toMatchObject({ feeMinor: 5000, feeBasis: { kind: 'FLAT', why: 'MAPS_FAILED' }, locationChecked: false });
  });

  it('a member books with the distance fee too', async () => {
    await settings({ feeBands: bands });
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    fakeGoogle({ road: 2000 });
    const memberId = await member('Asha Rao', 'asha@stories.test');
    const asha = await createUser('asha@stories.test');
    await call(me.overview, asha, {}, null);
    const r = await call<{ feeMinor: number }>(dmember.requestDelivery, asha, {
      orgId: org,
      branchId: central,
      memberId,
      kind: 'DELIVER',
      date: istDate(1),
      slot: '10:00–13:00',
      address: home,
      note: 'Two thrillers please',
    });
    expect(r.feeMinor).toBe(3000);
  });

  it("a member's booking at another branch is refused before any call to Google", async () => {
    await settings({ feeBands: bands });
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    const calls = fakeGoogle({ road: 2000 });
    const memberId = await member('Asha Rao', 'asha@stories.test');
    const asha = await createUser('asha@stories.test');
    await call(me.overview, asha, {}, null);
    const before = calls.length;
    const refused = call(dmember.requestDelivery, asha, {
      orgId: org,
      branchId: north,
      memberId,
      kind: 'DELIVER',
      date: istDate(1),
      slot: '10:00–13:00',
      address: home,
      note: '',
    });
    expect(await failure(refused)).toBe('INVALID_INPUT');
    expect(calls.length).toBe(before);
  });

  it('bands need the branch location', async () => {
    expect(await failure(settings({ feeBands: bands, location: null }))).toBe('INVALID_INPUT');
  });
});

describe("the rider's run in route order", () => {
  // Visits out with a rider, written as dispatch leaves them (the run only reads them).
  async function out(riderUid: string, geo: { lat: number; lng: number } | null, branchId = central) {
    const ref = db.collection(`orgs/${org}/deliveries`).doc();
    await ref.set({ branchId, memberId: 'm', status: 'OUT', rider: { uid: riderUid, name: 'Rider' }, address: { ...home, geo }, date: istDate(0) });
    return ref.id;
  }

  it('nearest-next while Maps is off; visits without a location last', async () => {
    await settings();
    const far = await out(rider.uid, { lat: 13.07, lng: 77.6 });
    const none = await out(rider.uid, null);
    const near = await out(rider.uid, { lat: 12.98, lng: 77.6 });
    await out(rider2.uid, { lat: 12.976, lng: 77.6 });
    const run = await call<{ stops: { deliveryId: string; seq: number }[]; source: string }>(dmaps.planRun, rider, { orgId: org }, null);
    expect(run).toMatchObject({ source: 'NEAREST' });
    expect(run.stops).toEqual([
      { deliveryId: near, seq: 1 },
      { deliveryId: far, seq: 2 },
      { deliveryId: none, seq: 3 },
    ]);
  });

  it("Google's order where Maps is on, and nearest-next again when Google fails", async () => {
    await settings();
    await saveMaps({ enabled: true, apiKey: 'AIzaTestKey_0123456789' });
    const a = await out(rider.uid, { lat: 12.98, lng: 77.6 });
    const b = await out(rider.uid, { lat: 13.07, lng: 77.6 });
    const c = await out(rider.uid, { lat: 13.0, lng: 77.6 });
    // Google gets the visits as the query lists them (by id) and here answers with them backwards.
    fakeGoogle({ order: [2, 1, 0] });
    const run = await call<{ stops: { deliveryId: string }[]; source: string; km: number; minutes: number }>(dmaps.planRun, rider, { orgId: org }, null);
    expect(run).toMatchObject({ source: 'GOOGLE', km: 4.2, minutes: 15 });
    expect(run.stops.map((s) => s.deliveryId)).toEqual([a, b, c].sort().reverse());
    fakeGoogle({ fail: true });
    const fallback = await call<{ stops: { deliveryId: string }[]; source: string }>(dmaps.planRun, rider, { orgId: org }, null);
    expect(fallback.source).toBe('NEAREST');
    expect(fallback.stops.map((s) => s.deliveryId)).toEqual([a, c, b]);
  });

  it('only for those who deliver or manage deliveries', async () => {
    const nobody = await createUser('nobody@stories.test');
    expect(await failure(call(dmaps.planRun, nobody, { orgId: org }, null))).toBe('FORBIDDEN');
  });
});

describe('handover code', () => {
  async function outWithCode(name: string, email?: string) {
    const memberId = await member(name, email);
    const barcode = await copy(`Book for ${name}`);
    const { deliveryId } = await book(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'OWN', riderUid: rider.uid, barcodes: [barcode] });
    const d = await get(`deliveries/${deliveryId}`);
    const right = handoverCode(deliveryId, d.handover.nonce);
    const wrong = String((Number(right) + 1) % 10_000).padStart(4, '0');
    return { memberId, deliveryId, right, wrong };
  }
  const check = (deliveryId: string, code: string, by = rider, requestId?: string) =>
    call<{ ok: boolean; status: string; triesLeft: number }>(handover.checkCode, by, { orgId: org, deliveryId, code }, requestId);
  const deliver = (deliveryId: string, by = rider) => call(orders.report, by, { orgId: org, deliveryId, outcome: 'DELIVERED', handedTo: 'Asha' });

  it('is asked for only where the branch turns it on, and only for its own riders', async () => {
    await settings({ feeMinor: 0 });
    const memberId = await member('Asha Rao');
    const barcode = await copy('The Blue Umbrella');
    const { deliveryId } = await book(memberId);
    await call(orders.dispatch, lib, { orgId: org, deliveryId, method: 'OWN', riderUid: rider.uid, barcodes: [barcode] });
    expect((await get(`deliveries/${deliveryId}`)).handover ?? null).toBeNull();
    expect(await failure(check(deliveryId, '1234'))).toBe('NO_HANDOVER_CODE');
    await deliver(deliveryId);
  });

  it('the member sees the code; the rider enters it before the visit counts as delivered', async () => {
    await settings({ feeMinor: 0, handoverCode: true });
    const { memberId, deliveryId, right, wrong } = await outWithCode('Asha Rao', 'asha@stories.test');
    const d = await get(`deliveries/${deliveryId}`);
    expect(d.handover).toMatchObject({ status: 'WAITING', tries: 0 });
    // Stored hashed: the code itself is nowhere on the visit.
    expect(JSON.stringify(d)).not.toContain(`"${right}"`);

    const asha = await createUser('asha@stories.test');
    await call(me.overview, asha, {}, null);
    expect(await call(handover.codeForMember, asha, { orgId: org, deliveryId }, null)).toEqual({ code: right, status: 'WAITING' });
    const stranger = await createUser('stranger@stories.test');
    expect(await failure(call(handover.codeForMember, stranger, { orgId: org, deliveryId }, null))).toBe('FORBIDDEN');

    expect(await failure(deliver(deliveryId))).toBe('HANDOVER_NEEDED');
    expect(await failure(check(deliveryId, '12a4'))).toBe('INVALID_INPUT');
    // Another rider, and staff of another branch, may not try.
    expect(await failure(check(deliveryId, right, rider2))).toBe('FORBIDDEN');
    expect(await failure(check(deliveryId, right, northLib))).toBe('FORBIDDEN');

    // A wrong try is counted, and a replay of it is not counted again.
    const once = randomUUID();
    expect(await check(deliveryId, wrong, rider, once)).toEqual({ ok: false, status: 'WAITING', triesLeft: 4 });
    expect(await check(deliveryId, wrong, rider, once)).toEqual({ ok: false, status: 'WAITING', triesLeft: 4 });
    expect(await check(deliveryId, right)).toEqual({ ok: true, status: 'VERIFIED', triesLeft: 4 });
    expect(await call(handover.codeForMember, asha, { orgId: org, deliveryId }, null)).toEqual({ code: null, status: 'VERIFIED' });
    await deliver(deliveryId);
    expect(await get(`deliveries/${deliveryId}`)).toMatchObject({ status: 'COMPLETED', handover: { status: 'VERIFIED', verifiedBy: rider.uid } });
    // Wrong state: the visit is no longer out.
    expect(await failure(check(deliveryId, right))).toBe('NOT_OUT');
    const audit = await auditEntries(org, 'delivery.handover');
    expect(audit.map((a) => a.after)).toEqual(
      expect.arrayContaining([
        { status: 'WAITING', tries: 1, codeRight: false },
        { status: 'VERIFIED', tries: 1, codeRight: true },
      ]),
    );
    expect(JSON.stringify(audit)).not.toContain(`"${right}"`);
    expect(memberId).toBeTruthy();
  });

  it('locks after five wrong tries; a manager confirms the handover with a reason', async () => {
    await settings({ feeMinor: 0, handoverCode: true });
    const { deliveryId, right, wrong } = await outWithCode('Ravi Kumar');
    for (let i = 4; i >= 1; i--) expect(await check(deliveryId, wrong)).toMatchObject({ ok: false, status: 'WAITING', triesLeft: i });
    expect(await check(deliveryId, wrong)).toEqual({ ok: false, status: 'LOCKED', triesLeft: 0 });
    // Even the right code is refused now.
    expect(await failure(check(deliveryId, right))).toBe('HANDOVER_LOCKED');
    expect(await failure(deliver(deliveryId))).toBe('HANDOVER_LOCKED');

    const confirm = (by: TestUser, reason = 'Member showed ID at the door, app would not open') => call(handover.confirmHandover, by, { orgId: org, deliveryId, reason });
    expect(await failure(confirm(rider))).toBe('FORBIDDEN');
    expect(await failure(confirm(northLib))).toBe('FORBIDDEN');
    expect(await failure(confirm(lib, ''))).toBe('INVALID_INPUT');
    expect(await confirm(lib)).toEqual({ status: 'CONFIRMED' });
    expect(await confirm(lib)).toEqual({ status: 'CONFIRMED' });
    await deliver(deliveryId);
    const [entry] = await auditEntries(org, 'delivery.handoverConfirmed');
    expect(entry).toMatchObject({ actorUid: lib.uid, reason: 'Member showed ID at the door, app would not open', after: { status: 'CONFIRMED' } });
    expect(await auditEntries(org, 'delivery.handoverConfirmed')).toHaveLength(1);
  });

  it('two tries at once are both counted', async () => {
    await settings({ feeMinor: 0, handoverCode: true });
    const { deliveryId, wrong } = await outWithCode('Meera Iyer');
    await Promise.all([check(deliveryId, wrong), check(deliveryId, wrong)]);
    expect((await get(`deliveries/${deliveryId}`)).handover).toMatchObject({ status: 'WAITING', tries: 2 });
  });
});
