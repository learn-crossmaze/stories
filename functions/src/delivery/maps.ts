import { logger } from 'firebase-functions';
import { z } from 'zod';

import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { type GoogleMaps, type LatLng, MapsError, mapsFor, MAX_ROUTE_STOPS, nearestNextOrder, type PlaceAddress, straightMeters } from '../core/maps.js';
import { type Actor, coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { ME_LIMITS } from '../members/limits.js';
import { requireOwnerOf } from '../members/me.js';
import type { Member } from '../members/model.js';
import { branchRef, type Delivery, deliveriesCol, type DeliveryAddress, type FeeBasis, placeId, settingsOf } from './model.js';

// Google Maps in home delivery (docs/DELIVERY.md §8): address search for the booking forms, the checked location and
// road distance of a booking (its `prepare` step, before the transaction, D24), and the rider's run in route order.
// Google is reached only through core/maps.ts, with the key the server keeps; each of these falls back to what
// StoryMaze did before when Maps is off at the branch or Google fails.

/** A session token from the browser: one per search, shared by its suggestions and the place chosen (one billed session). */
const sessionToken = z.string().regex(/^[\w-]{8,64}$/, 'must be a search session');
const searchText = z.string().trim().min(3, 'Type at least 3 letters of the address.').max(200);

/** Hourly limits on address search by staff (each try is a call Google bills). */
export const SEARCH_LIMITS = { search: { perUser: 300 }, place: { perUser: 120 }, run: { perUser: 30 } } as const;

/** The client for a branch, or MAPS_OFF (the forms show search only where it is on). */
async function mapsOrOff(orgId: string, branchId: string): Promise<GoogleMaps> {
  const maps = await mapsFor(orgId, branchId);
  if (!maps) throw errors.conflict('MAPS_OFF');
  return maps;
}

/** Google's refusal in plain words for the form (the address can always be typed instead). */
function asked<T>(run: () => Promise<T>): Promise<T> {
  return run().catch((e: unknown) => {
    if (e instanceof MapsError) {
      logger.warn('maps: a search failed', { error: e.message });
      throw errors.conflict('MAPS_ERROR');
    }
    throw e;
  });
}

async function branchSpot(orgId: string, branchId: string): Promise<LatLng | null> {
  const branch = await branchRef(orgId, branchId).get();
  return branch.exists ? settingsOf(branch).location : null;
}

/** Suggestions for what is typed, near the branch. */
async function search(actor: Actor, orgId: string, branchId: string, text: string, session: string) {
  actor.assertDecided();
  const [maps, near] = await Promise.all([mapsOrOff(orgId, branchId), branchSpot(orgId, branchId)]);
  return { suggestions: await asked(() => maps.suggest(text, session, near)) };
}

/** The chosen suggestion as an address with its location, to fill the form. */
async function place(actor: Actor, orgId: string, branchId: string, id: string, session: string): Promise<{ address: PlaceAddress }> {
  actor.assertDecided();
  const maps = await mapsOrOff(orgId, branchId);
  return { address: await asked(() => maps.place(id, session)) };
}

export const searchAddress = query(
  'deliveries-searchAddress',
  z.strictObject({ orgId: id, branchId: id, text: searchText, sessionToken }),
  async ({ actor, input }) => {
    await actor.require('delivery.manage', input.orgId, input.branchId);
    return search(actor, input.orgId, input.branchId, input.text, input.sessionToken);
  },
  { limit: SEARCH_LIMITS.search },
);

export const placeAddress = query(
  'deliveries-placeAddress',
  z.strictObject({ orgId: id, branchId: id, placeId, sessionToken }),
  async ({ actor, input }) => {
    await actor.require('delivery.manage', input.orgId, input.branchId);
    return place(actor, input.orgId, input.branchId, input.placeId, input.sessionToken);
  },
  { limit: SEARCH_LIMITS.place },
);

/** The member's home branch, once the caller is known to be the member or their guardian. */
async function memberBranch(actor: Actor, orgId: string, memberId: string) {
  await requireOwnerOf(actor, orgId, memberId);
  const m = await db.doc(`orgs/${orgId}/members/${memberId}`).get();
  return (m.data() as Member).homeBranchId;
}

export const searchAddressForMember = query(
  'me-searchAddress',
  z.strictObject({ orgId: id, memberId: id, text: searchText, sessionToken }),
  async ({ actor, input }) => search(actor, input.orgId, await memberBranch(actor, input.orgId, input.memberId), input.text, input.sessionToken),
  { limit: ME_LIMITS.searchAddress },
);

export const placeAddressForMember = query(
  'me-placeAddress',
  z.strictObject({ orgId: id, memberId: id, placeId, sessionToken }),
  async ({ actor, input }) => place(actor, input.orgId, await memberBranch(actor, input.orgId, input.memberId), input.placeId, input.sessionToken),
  { limit: ME_LIMITS.placeAddress },
);

// ------------------------------------------------------------------ a booking's location and distance

/** What a booking's `prepare` step found: the address with its location as checked, and the road distance from the branch. */
export interface PreparedPlace {
  address: DeliveryAddress;
  km: number | null;
  /** Why no distance was found where the branch has fee bands (null: it was, or the branch has none). */
  why: Exclude<FeeBasis, { kind: 'DISTANCE' }>['why'] | null;
}

const sameLines = (a: DeliveryAddress, b: Partial<DeliveryAddress> | null | undefined) =>
  !!b && a.line1 === b.line1 && a.line2 === (b.line2 ?? '') && a.city === b.city && a.postalCode === b.postalCode;

const plainText = (s: string | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
/** The lines the browser sent are Google's place as chosen (the form drops the place once a line is edited). */
const linesOfPlace = (a: DeliveryAddress, p: PlaceAddress) => (['line1', 'line2', 'city', 'state', 'postalCode'] as const).every((k) => plainText(a[k]) === plainText(p[k]));

/**
 * How far a pin from the browser may be from Google's location for the typed lines and still be kept (it is often
 * the exact gate, which couriers like). Further than this, Google's location replaces it.
 */
export const PIN_KEPT_WITHIN_M = 300;

/**
 * Checks a booking's location and measures it from the branch, before the transaction (it calls Google). The caller
 * has decided who is asking. Where Maps is on at the branch:
 * - a place chosen in address search, its lines unchanged: its location from Google (checked); a place sent with
 *   other lines is not trusted for them, and the lines are looked up as typed;
 * - the member's saved address again, already checked: kept, with no call;
 * - an address typed, with or without a pin: Google's location for the lines, when it finds the building or street
 *   (checked). A pin near that location is kept (it is often more exact); one further away is replaced.
 * Then, where the branch charges by distance, the road distance from the branch, only ever to a checked location:
 * a pin Google could not confirm is kept for the rider but never sets the fee (the browser would set its own).
 * Nothing here ever refuses a booking: where Google fails, the address stays as typed and the branch's flat fee applies.
 */
export async function prepareBooking(orgId: string, branchId: string, input: DeliveryAddress, saved: Partial<DeliveryAddress> | null | undefined): Promise<PreparedPlace> {
  const [branch, maps] = await Promise.all([branchRef(orgId, branchId).get(), mapsFor(orgId, branchId)]);
  const s = branch.exists ? settingsOf(branch) : null;
  const plain: DeliveryAddress = { ...input, checked: false };
  const bands = !!s?.feeBands.length;
  if (!maps) return { address: plain, km: null, why: bands ? 'MAPS_OFF' : null };
  let address = plain;
  let failed = false;
  try {
    const chosen = input.placeId ? await maps.place(input.placeId, null) : null;
    if (chosen && linesOfPlace(input, chosen)) {
      address = { ...input, geo: chosen.geo, checked: true };
    } else if (!chosen && input.geo && sameLines(input, saved) && saved?.checked && saved.geo?.lat === input.geo.lat && saved.geo.lng === input.geo.lng) {
      address = { ...input, checked: true };
    } else {
      const found = await maps.geocode([input.line1, input.line2, input.city, input.state, input.postalCode].filter(Boolean).join(', '));
      const pin = chosen ? null : input.geo;
      if (found) address = { ...input, placeId: null, geo: pin && straightMeters(pin, found.geo) <= PIN_KEPT_WITHIN_M ? pin : found.geo, checked: true };
      else address = { ...plain, placeId: null };
    }
  } catch (e) {
    if (!(e instanceof MapsError)) throw e;
    logger.warn('maps: the booking address could not be checked; kept as typed', { orgId, branchId, error: e.message });
    address = { ...plain, placeId: null };
    failed = true;
  }
  if (!bands) return { address, km: null, why: null };
  if (!s?.location || !address.geo) return { address, km: null, why: 'NO_LOCATION' };
  if (!address.checked) return { address, km: null, why: failed ? 'MAPS_FAILED' : 'UNCHECKED' };
  try {
    return { address, km: (await maps.roadMeters(s.location, address.geo)) / 1000, why: null };
  } catch (e) {
    if (!(e instanceof MapsError)) throw e;
    logger.warn('maps: no road distance for a booking; the flat fee applies', { orgId, branchId, error: e.message });
    return { address, km: null, why: 'MAPS_FAILED' };
  }
}

// ------------------------------------------------------------------ the rider's run in route order

export interface RunStop {
  deliveryId: string;
  /** Its place on the run, from 1. */
  seq: number;
}

/**
 * An order for visits with locations, from the branch: Google's best order where Maps is on (up to 25 stops), else
 * nearest-next. Visits without a location come last, in the order given.
 */
export async function orderRun(
  start: LatLng | null,
  visits: { id: string; geo: LatLng | null }[],
  maps: GoogleMaps | null,
): Promise<{ ids: string[]; source: 'GOOGLE' | 'NEAREST'; km: number | null; minutes: number | null }> {
  const placed = visits.filter((v): v is { id: string; geo: LatLng } => !!v.geo);
  const unplaced = visits.filter((v) => !v.geo).map((v) => v.id);
  const from = start ?? placed[0]?.geo ?? null;
  if (!from || !placed.length) return { ids: visits.map((v) => v.id), source: 'NEAREST', km: null, minutes: null };
  if (maps && start && placed.length > 1 && placed.length <= MAX_ROUTE_STOPS) {
    try {
      const best = await maps.bestOrder(
        start,
        placed.map((v) => v.geo),
      );
      return { ids: [...best.order.map((i) => placed[i].id), ...unplaced], source: 'GOOGLE', km: Math.round(best.meters / 100) / 10, minutes: Math.round(best.seconds / 60) };
    } catch (e) {
      if (!(e instanceof MapsError)) throw e;
      logger.warn('maps: no route order from Google; nearest-next instead', { error: e.message });
    }
  }
  const order = nearestNextOrder(
    from,
    placed.map((v) => v.geo),
  );
  return { ids: [...order.map((i) => placed[i].id), ...unplaced], source: 'NEAREST', km: null, minutes: null };
}

/**
 * The caller's run (the visits out with them, as `deliveries-mine` lists them) in a sensible order: per branch, from
 * the branch, with Google's route where Maps is on at that branch, else nearest-next.
 */
export const planRun = query(
  'deliveries-planRun',
  z.strictObject({ orgId: id }),
  async ({ actor, input }) => {
    const { perms, branchIds } = await actor.permissions(input.orgId);
    if (!perms.has('delivery.execute') && !perms.has('delivery.manage')) throw errors.forbidden();
    // Only the caller's own run, and it may reach Google: who is asking is settled first.
    actor.assertDecided();
    const snap = await deliveriesCol(input.orgId).where('rider.uid', '==', actor.uid).where('status', '==', 'OUT').limit(50).get();
    const docs = snap.docs.filter((d) => coversBranch(branchIds, d.get('branchId') as string));
    const byBranch = new Map<string, { id: string; geo: LatLng | null }[]>();
    for (const d of docs) {
      const v = d.data() as Delivery;
      byBranch.set(v.branchId, [...(byBranch.get(v.branchId) ?? []), { id: d.id, geo: v.address?.geo ?? null }]);
    }
    const stops: RunStop[] = [];
    const sources = new Set<'GOOGLE' | 'NEAREST'>();
    let km: number | null = null;
    let minutes: number | null = null;
    for (const [branchId, visits] of byBranch) {
      const [start, maps] = await Promise.all([branchSpot(input.orgId, branchId), mapsFor(input.orgId, branchId)]);
      const run = await orderRun(start, visits, maps);
      sources.add(run.source);
      if (run.km !== null) km = (km ?? 0) + run.km;
      if (run.minutes !== null) minutes = (minutes ?? 0) + run.minutes;
      for (const deliveryId of run.ids) stops.push({ deliveryId, seq: stops.length + 1 });
    }
    return { stops, source: sources.has('NEAREST') || !sources.size ? ('NEAREST' as const) : ('GOOGLE' as const), km, minutes };
  },
  { limit: SEARCH_LIMITS.run },
);
