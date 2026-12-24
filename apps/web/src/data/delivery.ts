// Home delivery (functions/src/delivery, docs/DELIVERY.md).
import { call, command } from './api';

export type DeliveryKind = 'DELIVER' | 'PICKUP' | 'EXCHANGE';
export type DeliveryStatus = 'REQUESTED' | 'OUT' | 'RETURNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
export type DeliveryMethod = 'OWN' | 'MANUAL' | 'PORTER';
export interface Geo {
  lat: number;
  lng: number;
}
export interface DeliveryAddress {
  line1: string;
  line2: string;
  landmark: string;
  city: string;
  state: string;
  postalCode: string;
  geo: Geo | null;
  /** The Google place chosen in address search (the server checks it again); null when typed. */
  placeId?: string | null;
  /** The location was checked with Google Maps on the server (never set by a browser). */
  checked?: boolean;
}
export interface Item {
  loanId: string;
  copyId: string;
  copyCode: string;
  bookTitle: string;
}

export interface Delivery {
  id: string;
  branchId: string;
  memberId: string;
  memberCode: string;
  memberName: string;
  phone: string | null;
  kind: DeliveryKind;
  status: DeliveryStatus;
  address: DeliveryAddress;
  date: string;
  slot: string | null;
  note: string;
  holdIds: string[];
  holdTitles?: string[];
  collectLoanIds: string[];
  collectTitles?: string[];
  sent: Item[];
  collected: Item[];
  fee: { amountMinor: number; status: 'FREE' | 'DUE' | 'PAID'; paymentId?: string | null; method?: string | null; basis?: FeeBasis };
  /** The handover code, where the branch asks for one (the code itself is shown only to the member). */
  handover?: { status: HandoverStatus; tries: number; triesLeft: number } | null;
  /** A fee taken in cash at the door where the branch keeps a cash book: with the rider until handed in at the counter. */
  feeCash?: { status: 'WITH_RIDER' | 'HANDED_IN'; amountMinor: number; with: { uid: string | null; name: string } } | null;
  method: DeliveryMethod | null;
  rider: { uid: string; name: string; phone: string | null } | null;
  courier: { name: string; reference: string; trackingUrl: string | null } | null;
  provider: {
    key: string;
    orderId: string | null;
    status: string;
    raw: string | null;
    trackingUrl: string | null;
    fareMinor: number | null;
    partner: { name: string | null; phone: string | null; vehicleNumber: string | null } | null;
    error: string | null;
    syncedAt?: string;
  } | null;
  outcome: 'DELIVERED' | 'FAILED' | null;
  failReason: string | null;
  handedTo?: string | null;
  cancelReason?: string | null;
  requestedBy: 'MEMBER' | 'STAFF';
  /** Paid shop orders going out with the visit, and whether each was handed over at the door (null until reported). */
  shopOrders?: ShopOnVisit[];
  requestedAt: string;
  dispatchedAt?: string;
  closedAt?: string;
}

export interface ShopOnVisit {
  orderId: string;
  number: string;
  items: string;
  outcome: 'DELIVERED' | 'NOT_DELIVERED' | null;
}

export type HandoverStatus = 'WAITING' | 'VERIFIED' | 'LOCKED' | 'CONFIRMED';
/** How a visit's fee was worked out: by road distance, or the flat fee (and why, where the branch charges by distance). */
export type FeeBasis = { kind: 'DISTANCE'; km: number; upToKm: number } | { kind: 'FLAT'; why: 'NO_BANDS' | 'MAPS_OFF' | 'MAPS_FAILED' | 'NO_LOCATION' | 'UNCHECKED' };
export interface FeeBand {
  upToKm: number;
  feeMinor: number;
}

export interface DeliverySettings {
  enabled: boolean;
  feeMinor: number;
  /** Fees by road distance from the branch (empty: the flat fee). */
  feeBands: FeeBand[];
  /** Ask the member for a 4-digit code at the door (own riders only). */
  handoverCode: boolean;
  pincodes: string[];
  slots: string[];
  location: Geo | null;
  methods: { OWN: boolean; MANUAL: boolean };
  couriers: Partial<Record<string, { enabled: boolean; environment: 'LIVE' | 'TEST'; hasKey: boolean }>>;
}
export interface SettingsView {
  settings: DeliverySettings;
  couriers: { key: string; label: string; kinds: string[] }[];
  riders: { uid: string; name: string; delivery: boolean }[];
  webhook: string | null;
  /** A saved courier key or the webhook token can no longer be read (saved under another server key): save the keys again. */
  secretsUnreadable: boolean;
  canConfigure: boolean;
  /** Google Maps is on for this branch (a key saved by a Super Admin and Delivery maps On). */
  maps?: boolean;
}
export interface MemberLoan {
  loanId: string;
  copyCode: string;
  bookTitle: string;
  deliveryId?: string | null;
}

export const OPEN: DeliveryStatus[] = ['REQUESTED', 'OUT', 'RETURNING'];
const at = (orgId: string, branchId: string) => ({ orgId, branchId });

export const deliverySettings = (orgId: string, branchId: string) => call<SettingsView>('deliveries-settings', at(orgId, branchId));
export const saveDeliverySettings = (
  orgId: string,
  branchId: string,
  s: Omit<DeliverySettings, 'couriers'> & { couriers: Record<string, { enabled: boolean; environment: 'LIVE' | 'TEST'; apiKey: string }> },
) => command('deliveries-saveSettings', { ...at(orgId, branchId), ...s });
/** The branch's open visits. `closed` is empty unless asked for: what closed in the last 14 days is read only for the Done tab. */
export const listDeliveries = (orgId: string, branchId: string, closed = false) =>
  call<{ open: Delivery[]; closed: Delivery[] }>('deliveries-list', closed ? { ...at(orgId, branchId), closed: true } : at(orgId, branchId));
/** Every branch's open visits ("All branches", D181), for those who manage deliveries at every branch. */
export const everyDelivery = (orgId: string) => call<{ open: Delivery[] }>('deliveries-list', { orgId, branchId: null }).then((r) => r.open);

const counting = new Map<string, Promise<{ requested: number; returning: number }>>();
/**
 * How many visits wait to be dispatched and how many bags wait to be received at the branch. Callers that ask at
 * the same moment (the menu and the dashboard) share one request; nothing is kept once it has answered, so the
 * next call counts afresh.
 */
export function deliveryCounts(orgId: string, branchId: string): Promise<{ requested: number; returning: number }> {
  const key = `${orgId}/${branchId}`;
  let pending = counting.get(key);
  if (!pending) {
    pending = call<{ requested: number; returning: number }>('deliveries-counts', at(orgId, branchId)).finally(() => counting.delete(key));
    counting.set(key, pending);
  }
  return pending;
}
/** A reserved book that is ready for the member at the delivery's branch. */
export interface ReadyHold {
  reservationId: string;
  bookTitle: string;
  copyCode: string | null;
}
export const getDelivery = (orgId: string, deliveryId: string) => call<{ delivery: Delivery; memberLoans: MemberLoan[]; holds: ReadyHold[] }>('deliveries-get', { orgId, deliveryId });
export const myDeliveries = (orgId: string) => call<{ deliveries: (Delivery & { memberLoans: MemberLoan[] })[] }>('deliveries-mine', { orgId });

export interface RequestInput {
  branchId: string;
  memberId: string;
  kind: DeliveryKind;
  date: string;
  slot: string | null;
  address: DeliveryAddress;
  note: string;
  holdIds: string[];
  collectLoanIds: string[];
}
export interface Booked {
  deliveryId: string;
  feeMinor?: number;
  feeBasis?: FeeBasis;
  locationChecked?: boolean;
}
export const createDelivery = (orgId: string, r: RequestInput) => command<Booked>('deliveries-create', { orgId, ...r });
export const requestDelivery = (orgId: string, r: RequestInput) => command<Booked>('me-requestDelivery', { orgId, ...r });

// ------------------------------------------------------------------ Google Maps (docs/DELIVERY.md §8)

export interface PlaceSuggestion {
  placeId: string;
  main: string;
  secondary: string;
}
export interface PlaceAddress {
  placeId: string | null;
  formatted: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
  geo: Geo;
}
/** Where address search asks: staff at a branch, or the member for their own home branch. */
export type SearchScope = { kind: 'STAFF'; orgId: string; branchId: string } | { kind: 'MEMBER'; orgId: string; memberId: string };
export const searchAddress = (s: SearchScope, text: string, sessionToken: string) =>
  s.kind === 'STAFF'
    ? call<{ suggestions: PlaceSuggestion[] }>('deliveries-searchAddress', { orgId: s.orgId, branchId: s.branchId, text, sessionToken })
    : call<{ suggestions: PlaceSuggestion[] }>('me-searchAddress', { orgId: s.orgId, memberId: s.memberId, text, sessionToken });
export const placeAddress = (s: SearchScope, placeId: string, sessionToken: string) =>
  s.kind === 'STAFF'
    ? call<{ address: PlaceAddress }>('deliveries-placeAddress', { orgId: s.orgId, branchId: s.branchId, placeId, sessionToken })
    : call<{ address: PlaceAddress }>('me-placeAddress', { orgId: s.orgId, memberId: s.memberId, placeId, sessionToken });
/** One search session: its suggestions and the place chosen are billed by Google as one. */
export const newSearchSession = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`).replace(/[^\w-]/g, '');

/** The rider's run in route order. */
export interface RunPlan {
  stops: { deliveryId: string; seq: number }[];
  source: 'GOOGLE' | 'NEAREST';
  km: number | null;
  minutes: number | null;
}
export const planRun = (orgId: string) => call<RunPlan>('deliveries-planRun', { orgId });
export const checkHandoverCode = (orgId: string, deliveryId: string, code: string) =>
  command<{ ok: boolean; status: HandoverStatus; triesLeft: number }>('deliveries-checkCode', { orgId, deliveryId, code });
export const confirmHandover = (orgId: string, deliveryId: string, reason: string) => command<{ status: HandoverStatus }>('deliveries-confirmHandover', { orgId, deliveryId, reason });
export const myHandoverCode = (orgId: string, deliveryId: string) => call<{ code: string | null; status: HandoverStatus | null }>('me-handoverCode', { orgId, deliveryId });
export const cancelMyDelivery = (orgId: string, deliveryId: string) => command('me-cancelDelivery', { orgId, deliveryId });

export const dispatchDelivery = (
  orgId: string,
  deliveryId: string,
  d: { barcodes: string[]; method: DeliveryMethod; riderUid: string | null; courier: { name: string; reference: string; trackingUrl: string } | null; waiveFee: boolean },
) => command<{ book: string | null }>('deliveries-dispatch', { orgId, deliveryId, ...d });
export const quoteCourier = (orgId: string, deliveryId: string, courier: string) =>
  call<{ fares: { vehicle: string; fareMinor: number; etaMinutes: number | null }[] }>('deliveries-quote', { orgId, deliveryId, courier });
export const bookCourier = (orgId: string, deliveryId: string) => call('deliveries-book', { orgId, deliveryId });
export const syncDeliveries = (orgId: string, branchId: string, deliveryId: string | null = null) =>
  call<{ updated: Record<string, string>; failed: number }>('deliveries-sync', { ...at(orgId, branchId), deliveryId });
export const reportDelivery = (
  orgId: string,
  deliveryId: string,
  r: { outcome: 'DELIVERED' | 'FAILED'; collectedLoanIds: string[]; failReason: string; handedTo: string; fee: { method: string; reference: string } | null; shopHanded: string[] },
) => command<{ status: DeliveryStatus }>('deliveries-report', { orgId, deliveryId, ...r });
export const receiveDelivery = (orgId: string, deliveryId: string) => command<{ status: DeliveryStatus; returned: number }>('deliveries-receive', { orgId, deliveryId });
export const cancelDelivery = (orgId: string, deliveryId: string, reason: string) => command('deliveries-cancel', { orgId, deliveryId, reason });
export const recordDeliveryFee = (orgId: string, deliveryId: string, method: string, reference: string) => command('deliveries-recordFee', { orgId, deliveryId, method, reference });

/** Coordinates from "12.97, 77.59" or a Google Maps link (same rules as the server). */
export function coordsFromText(text: string): Geo | null {
  let t = text.trim();
  try {
    t = decodeURIComponent(t);
  } catch {
    // Keep it as typed.
  }
  // Each number is `-?(?:\d+\.\d+|\d+)` (the same as `-?\d+(?:\.\d+)?`, with no quantifier inside another).
  const patterns = [
    /!3d(-?(?:\d+\.\d+|\d+))!4d(-?(?:\d+\.\d+|\d+))/,
    /@(-?(?:\d+\.\d+|\d+)),\s*(-?(?:\d+\.\d+|\d+))/,
    /[?&](?:q|query|ll|destination)=(-?(?:\d+\.\d+|\d+)),\s*(-?(?:\d+\.\d+|\d+))/,
    /^(-?(?:\d+\.\d+|\d+))\s*,\s*(-?(?:\d+\.\d+|\d+))$/,
  ];
  for (const p of patterns) {
    const m = t.match(p);
    if (!m) continue;
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
  }
  return null;
}

/** The device's current position (members and riders share where they are). */
export const currentPosition = () =>
  new Promise<Geo>((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This browser cannot share a location.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: Number(p.coords.latitude.toFixed(6)), lng: Number(p.coords.longitude.toFixed(6)) }),
      () => reject(new Error('Location permission was not given.')),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  });

/** A link that opens the address in Google Maps (pin if known, else the address). */
export const mapsLink = (a: DeliveryAddress) =>
  a.geo
    ? `https://www.google.com/maps/search/?api=1&query=${a.geo.lat},${a.geo.lng}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([a.line1, a.line2, a.landmark, a.city, a.postalCode].filter(Boolean).join(', '))}`;

/** Today and n days ahead in India (YYYY-MM-DD). */
export function istDate(offsetDays = 0, now = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
}
export const oneLine = (a: DeliveryAddress) => [a.line1, a.line2, a.landmark, a.city, a.postalCode].filter(Boolean).join(', ');
