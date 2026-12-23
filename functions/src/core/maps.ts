// Google Maps for home delivery (docs/DELIVERY.md §8, docs/DECISIONS.md D72): address search (Places Autocomplete and
// Place Details), a checked location for an address typed without one (Geocoding), road distance from the branch for
// the delivery fee (Routes API) and the order of a rider's run (Routes API, waypoint optimisation).
//
// One key for every organization, saved by a Super Admin under Master control → Maps (platform/maps), sealed with the
// sealing key (core/secrets.ts) and never sent to a browser: every call goes through the server, outside any
// transaction (D24). Maps is off until a key is saved and switched on, and at a branch until the organization switches
// the Delivery maps module on there. Everything that uses it has a way that works without it: the branch's flat fee,
// the address as typed, and the run in nearest-next order (`nearestNextOrder`). A call that fails is never the reason
// a booking fails. Errors are written for staff and never carry the key.
import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { db } from './firebase.js';
import { moduleStateAt } from './modules.js';
import { cachedDoc } from './readCache.js';
import { readSecret, SealedValueError } from './secrets.js';

export const mapsSettingsRef = () => db.doc('platform/maps');

export interface LatLng {
  lat: number;
  lng: number;
}

/** A suggestion while someone types an address. */
export interface PlaceSuggestion {
  placeId: string;
  main: string;
  secondary: string;
}

/** An address Google found, in the shape of a StoryMaze address, with its checked location. */
export interface PlaceAddress {
  placeId: string | null;
  formatted: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
  geo: LatLng;
}

/** Google refused or could not be reached; the message is safe to show staff (it never carries the key). */
export class MapsError extends Error {
  override name = 'MapsError';
}

// ------------------------------------------------------------------ transport (tests give their own)

export interface MapsReply {
  status: number;
  body: string;
}
export type MapsTransport = (url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string }) => Promise<MapsReply>;

const TIMEOUT_MS = 8_000;

const httpFetch: MapsTransport = async (url, init) => {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: res.status, body: await res.text() };
};

let transport: MapsTransport = httpFetch;
/** Tests answer Google's calls themselves (null: the real one again). */
export function setMapsTransport(t: MapsTransport | null) {
  transport = t ?? httpFetch;
}

async function ask<T>(what: string, url: string, init: Parameters<MapsTransport>[1]): Promise<T> {
  let reply: MapsReply;
  try {
    reply = await transport(url, init);
  } catch {
    throw new MapsError(`Google Maps did not answer (${what}).`);
  }
  if (reply.status < 200 || reply.status >= 300) throw new MapsError(`Google Maps refused the request (${what}, HTTP ${reply.status}).`);
  try {
    return JSON.parse(reply.body) as T;
  } catch {
    throw new MapsError(`Google Maps sent an answer StoryMaze can't read (${what}).`);
  }
}

// ------------------------------------------------------------------ the key

export interface MapsSettings {
  enabled: boolean;
}

export const mapsSettingsOf = (snap: DocumentSnapshot): MapsSettings => ({ enabled: snap.get('enabled') === true });

/** The key, when Maps is switched on and a key is saved and opens; null otherwise (a key that no longer opens is logged). */
export function keyOf(snap: DocumentSnapshot): string | null {
  if (!snap.exists || !mapsSettingsOf(snap).enabled) return null;
  try {
    return readSecret(snap, 'apiKey');
  } catch (e) {
    if (!(e instanceof SealedValueError)) throw e;
    logger.warn('maps: the saved key does not open; Maps is treated as off until it is entered again');
    return null;
  }
}

/** The Maps client for a branch: null where Maps is off (no key, switched off, or the module off at the branch). */
export async function mapsFor(orgId: string, branchId: string): Promise<GoogleMaps | null> {
  const [snap, state] = await Promise.all([cachedDoc(mapsSettingsRef()), moduleStateAt(orgId, 'deliveryMaps', branchId)]);
  if (state !== 'ON') return null;
  const key = keyOf(snap);
  return key ? new GoogleMaps(key) : null;
}

// ------------------------------------------------------------------ Google's APIs

type Component = { longText?: string; types?: string[] };

/** A StoryMaze address from Google's address parts (Places API (New) and Geocoding name them differently). */
function addressFrom(placeId: string | null, formatted: string, parts: { text: string; types: string[] }[], geo: LatLng): PlaceAddress {
  const pick = (...types: string[]) => parts.find((p) => types.some((t) => p.types.includes(t)))?.text ?? '';
  const street = [pick('premise', 'subpremise'), pick('street_number'), pick('route')].filter(Boolean).join(', ');
  const area = pick('sublocality_level_1', 'sublocality', 'neighborhood');
  const city = pick('locality') || pick('administrative_area_level_3', 'administrative_area_level_2');
  // The first part of the formatted address names the building or street when Google has no parts for it.
  const line1 = (street || formatted.split(',')[0] || '').trim().slice(0, 120);
  return {
    placeId,
    formatted: formatted.slice(0, 300),
    line1,
    line2: (area && area !== line1 ? area : '').slice(0, 120),
    city: city.slice(0, 60),
    state: pick('administrative_area_level_1').slice(0, 60),
    postalCode: pick('postal_code').replace(/\s/g, '').slice(0, 6),
    geo,
  };
}

const PLACE_ID = /^[\w-]{10,300}$/;
const secondsOf = (d: string | undefined) => (d ? Number(d.replace(/s$/, '')) || 0 : 0);
const waypoint = (p: LatLng) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });

export class GoogleMaps {
  constructor(private readonly key: string) {}

  private json<T>(what: string, url: string, body: unknown, fieldMask?: string) {
    return ask<T>(what, url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': this.key, ...(fieldMask ? { 'X-Goog-FieldMask': fieldMask } : {}) },
      body: JSON.stringify(body),
    });
  }

  /** Places Autocomplete (New), in India, sharing a session with the Place Details that follows (one billed session). */
  async suggest(input: string, sessionToken: string, near: LatLng | null): Promise<PlaceSuggestion[]> {
    const body = await this.json<{
      suggestions?: { placePrediction?: { placeId?: string; text?: { text?: string }; structuredFormat?: { mainText?: { text?: string }; secondaryText?: { text?: string } } } }[];
    }>('address search', 'https://places.googleapis.com/v1/places:autocomplete', {
      input,
      sessionToken,
      includedRegionCodes: ['in'],
      languageCode: 'en',
      ...(near ? { locationBias: { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 30_000 } } } : {}),
    });
    return (body.suggestions ?? [])
      .map((s) => s.placePrediction)
      .filter((p): p is NonNullable<typeof p> & { placeId: string } => !!p?.placeId && PLACE_ID.test(p.placeId))
      .slice(0, 6)
      .map((p) => ({
        placeId: p.placeId,
        main: (p.structuredFormat?.mainText?.text ?? p.text?.text ?? '').slice(0, 200),
        secondary: (p.structuredFormat?.secondaryText?.text ?? '').slice(0, 200),
      }));
  }

  /** Place Details (New): the chosen suggestion's address and location. */
  async place(placeId: string, sessionToken: string | null): Promise<PlaceAddress> {
    if (!PLACE_ID.test(placeId)) throw new MapsError('This place is not one Google knows.');
    const query = sessionToken ? `?sessionToken=${encodeURIComponent(sessionToken)}&languageCode=en` : '?languageCode=en';
    const p = await ask<{ formattedAddress?: string; addressComponents?: Component[]; location?: { latitude?: number; longitude?: number } }>(
      'address details',
      `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}${query}`,
      { method: 'GET', headers: { 'X-Goog-Api-Key': this.key, 'X-Goog-FieldMask': 'id,formattedAddress,addressComponents,location' } },
    );
    if (typeof p.location?.latitude !== 'number' || typeof p.location.longitude !== 'number') throw new MapsError('Google has no location for this place.');
    const parts = (p.addressComponents ?? []).map((c) => ({ text: c.longText ?? '', types: c.types ?? [] }));
    return addressFrom(placeId, p.formattedAddress ?? '', parts, { lat: p.location.latitude, lng: p.location.longitude });
  }

  /**
   * Geocoding: the location of an address typed without one, or null when Google can't place it to a building or
   * street (an answer for the whole city is no checked location). The key goes in the address, as the API asks.
   */
  async geocode(text: string): Promise<PlaceAddress | null> {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?region=in&components=country:IN&address=${encodeURIComponent(text)}&key=${encodeURIComponent(this.key)}`;
    const body = await ask<{
      status?: string;
      results?: {
        place_id?: string;
        formatted_address?: string;
        address_components?: { long_name?: string; types?: string[] }[];
        geometry?: { location?: { lat?: number; lng?: number }; location_type?: string };
        partial_match?: boolean;
      }[];
    }>('address check', url, { method: 'GET', headers: {} });
    if (body.status === 'ZERO_RESULTS') return null;
    if (body.status !== 'OK') throw new MapsError(`Google Maps could not check the address (${String(body.status ?? 'no answer').slice(0, 40)}).`);
    const r = body.results?.[0];
    const at = r?.geometry?.location;
    if (!r || typeof at?.lat !== 'number' || typeof at.lng !== 'number') return null;
    if (r.geometry?.location_type === 'APPROXIMATE' || r.partial_match) return null;
    const parts = (r.address_components ?? []).map((c) => ({ text: c.long_name ?? '', types: c.types ?? [] }));
    return addressFrom(r.place_id && PLACE_ID.test(r.place_id) ? r.place_id : null, r.formatted_address ?? '', parts, { lat: at.lat, lng: at.lng });
  }

  /** The road distance of Google's usual route (no traffic: the same answer at any hour), in metres. */
  async roadMeters(from: LatLng, to: LatLng): Promise<number> {
    const body = await this.json<{ routes?: { distanceMeters?: number }[] }>(
      'road distance',
      'https://routes.googleapis.com/directions/v2:computeRoutes',
      { origin: waypoint(from), destination: waypoint(to), travelMode: 'TWO_WHEELER', routingPreference: 'TRAFFIC_UNAWARE', regionCode: 'IN', units: 'METRIC' },
      'routes.distanceMeters',
    );
    const m = body.routes?.[0]?.distanceMeters;
    if (typeof m !== 'number' || m < 0) throw new MapsError('Google Maps found no road route to this address.');
    return m;
  }

  /**
   * The order to visit `stops` in, starting and ending at `start` (Routes API waypoint optimisation): indexes into
   * `stops`, with the route's length and time.
   */
  async bestOrder(start: LatLng, stops: LatLng[]): Promise<{ order: number[]; meters: number; seconds: number }> {
    if (stops.length > MAX_ROUTE_STOPS) throw new MapsError(`Google plans at most ${MAX_ROUTE_STOPS} stops at a time.`);
    const body = await this.json<{ routes?: { distanceMeters?: number; duration?: string; optimizedIntermediateWaypointIndex?: number[] }[] }>(
      'route order',
      'https://routes.googleapis.com/directions/v2:computeRoutes',
      {
        origin: waypoint(start),
        destination: waypoint(start),
        intermediates: stops.map(waypoint),
        travelMode: 'TWO_WHEELER',
        routingPreference: 'TRAFFIC_UNAWARE',
        optimizeWaypointOrder: stops.length > 1,
        regionCode: 'IN',
        units: 'METRIC',
      },
      'routes.distanceMeters,routes.duration,routes.optimizedIntermediateWaypointIndex',
    );
    const r = body.routes?.[0];
    if (!r) throw new MapsError('Google Maps found no route for these stops.');
    const given = r.optimizedIntermediateWaypointIndex;
    const valid = Array.isArray(given) && given.length === stops.length && [...given].sort((a, b) => a - b).every((v, i) => v === i);
    return { order: valid ? given : stops.map((_, i) => i), meters: r.distanceMeters ?? 0, seconds: secondsOf(r.duration) };
  }
}

/** Most stops Google orders in one request (the Routes API allows 25 intermediate waypoints). */
export const MAX_ROUTE_STOPS = 25;

// ------------------------------------------------------------------ without Google

/** Straight-line distance in metres (haversine). */
export function straightMeters(a: LatLng, b: LatLng): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The order to visit `stops` in without Google: from `start`, always the nearest stop not yet visited (straight-line
 * distance). Good enough for a handful of stops in one part of town, and what the run uses while Maps is off or fails.
 */
export function nearestNextOrder(start: LatLng, stops: LatLng[]): number[] {
  const left = new Set(stops.map((_, i) => i));
  const order: number[] = [];
  let at = start;
  while (left.size) {
    let best = -1;
    let bestM = Infinity;
    for (const i of left) {
      const m = straightMeters(at, stops[i]);
      if (m < bestM) [best, bestM] = [i, m];
    }
    order.push(best);
    left.delete(best);
    at = stops[best];
  }
  return order;
}
