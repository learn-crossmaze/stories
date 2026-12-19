// Check-in kiosks (docs/HRMS.md §8, "Check-in kiosk"): the console's side (the Kiosks page, a person's own PIN, staff
// card codes) through the API, and the kiosk page's own calls (/api/kiosk, with the kiosk's key; no one signed in).
import { call, command } from './api';

export type SleepMode = 'HOURS' | 'NEVER';

export interface Kiosk {
  kioskId: string;
  name: string;
  branchId: string;
  status: 'ACTIVE' | 'REVOKED';
  sleep: SleepMode;
  createdAt: string | null;
  createdByEmail: string | null;
  lastSeenAt: string | null;
  lastPunchAt: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
}

export const listKiosks = async (orgId: string, branchId?: string) => (await call<{ kiosks: Kiosk[] }>('kiosk-list', { orgId, ...(branchId ? { branchId } : {}) })).kiosks;

/** Where this device keeps its kiosk key (only on a device turned into a kiosk). */
export const KIOSK_KEY_STORE = 'stories.kioskKey';

/** 32 random bytes, base64url: the secret part of a new kiosk's key, made on this device and never shown. */
export function newKioskSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Turns this device into a kiosk for a branch: the key is kept on this device only. */
export async function makeThisDeviceAKiosk(orgId: string, branchId: string, name: string, sleep: SleepMode): Promise<string> {
  const secret = newKioskSecret();
  const { kioskId } = await command<{ kioskId: string }>('kiosk-create', { orgId, branchId, name, secret, sleep });
  const key = `${orgId}.${kioskId}.${secret}`;
  localStorage.setItem(KIOSK_KEY_STORE, key);
  return key;
}

export const updateKiosk = (orgId: string, kioskId: string, name: string, sleep: SleepMode) => command('kiosk-update', { orgId, kioskId, name, sleep });
export const revokeKiosk = (orgId: string, kioskId: string, reason: string) => command('kiosk-revoke', { orgId, kioskId, reason });
export const setKioskPin = (orgId: string, pin: string) => command('kiosk-setPin', { orgId, pin });
export const myKioskPin = (orgId: string) => call<{ hasPin: boolean; setAt: number | null; lockedUntil: number | null; cardCode: string | null }>('kiosk-myPin', { orgId });
/** Card codes for everyone at the branch without one, or a new one for one person (their old card stops working). */
export const giveCardCodes = (orgId: string, branchId: string, employeeId?: string) => command<{ issued: number }>('kiosk-cardCodes', { orgId, branchId, ...(employeeId ? { employeeId } : {}) });

/** What a staff card's QR holds: their card code when they have one (the kiosk takes only that), else their employee ID. */
export const staffCardQr = (e: { code: string; cardCode?: string | null }) => (e.cardCode ? `STORIES-STAFF:${e.cardCode}` : e.code);

// ---------------------------------------------------------------- the kiosk page (/api/kiosk)

export interface KioskState {
  kiosk: { name: string; branchName: string };
  org: { name: string; shortName: string | null; color: string | null; logoUrl: string | null };
  now: number;
  sleep: { mode: SleepMode; asleep: boolean; until: number | null; wakeMinutes: number };
}

export interface KioskPerson {
  id: string;
  name: string;
  photoUrl: string | null;
}

export interface KioskPunched {
  name: string;
  photoUrl: string | null;
  punch: 'IN' | 'OUT';
  at: number;
  late: boolean;
  lateMinutes: number;
  date: string;
}

/** A refusal from /api/kiosk: its reason (KIOSK_OFF means the key no longer works) and what to tell people. */
export class KioskError extends Error {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super(message);
  }
}

const KIOSK_URL = '/api/kiosk';

async function kioskFetch<T>(key: string, init: RequestInit & { query?: string } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${KIOSK_URL}${init.query ?? ''}`, { ...init, headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), 'X-Kiosk-Key': key }, cache: 'no-store' });
  } catch {
    throw new KioskError('', 'NETWORK');
  }
  const body = (await res.json().catch(() => null)) as ({ ok: boolean; reason?: string; error?: string } & T) | null;
  if (!res.ok || !body?.ok) throw new KioskError(body?.error ?? '', body?.reason ?? 'INTERNAL');
  return body;
}

export const kioskState = (key: string) => kioskFetch<KioskState>(key);
export const kioskRoster = async (key: string) => (await kioskFetch<{ people: KioskPerson[] }>(key, { query: '?part=roster' })).people;
export const kioskPunch = (key: string, proof: { employeeId: string; pin: string } | { card: string }) => kioskFetch<KioskPunched>(key, { method: 'POST', body: JSON.stringify(proof) });
