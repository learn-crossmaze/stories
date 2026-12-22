// Check-in kiosks (docs/HRMS.md §8, "Check-in kiosk"): the console's side (Organisation → Devices, a person's own PIN, staff
// card codes) through the API, and the kiosk page's own calls (/api/kiosk, with the kiosk's key; no one signed in).
import { ApiError, call, command } from './api';
import { currentPosition, type Position } from './attendance';

export type SleepMode = 'HOURS' | 'NEVER';
export type KioskStatus = 'WAITING' | 'ACTIVE' | 'REVOKED';

export interface Kiosk {
  kioskId: string;
  name: string;
  branchId: string;
  status: KioskStatus;
  sleep: SleepMode;
  createdAt: string | null;
  createdByEmail: string | null;
  /** Waiting to be paired: when its pairing link stops working. */
  pairExpiresAt: string | null;
  pairedAt: string | null;
  lastSeenAt: string | null;
  lastPunchAt: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  asleep: boolean;
  asleepUntil: string | null;
  /** In use, awake, and not heard from for 15 minutes. */
  quiet: boolean;
  /** Card scans it kept offline that StoryMaze then refused for good (those who look after it were told), and the last one's time. */
  refusedScans: number;
  lastRefusedAt: string | null;
}

export const listKiosks = async (orgId: string, branchId?: string) => (await call<{ kiosks: Kiosk[] }>('kiosk-list', { orgId, ...(branchId ? { branchId } : {}) })).kiosks;

/** Where this device keeps its kiosk key (only on a device paired as a kiosk). */
export const KIOSK_KEY_STORE = 'stories.kioskKey';

/** 32 random bytes, base64url: the secret part of a kiosk's key, made on the tablet when it pairs and never shown. */
export function newKioskSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return base64url(bytes);
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export interface PairLink {
  orgId: string;
  kioskId: string;
  token: string;
  expiresAt: string;
}

/** A kiosk waiting to be paired: a tablet opens its link (or scans its QR code) within 30 minutes. */
export const createKiosk = (orgId: string, branchId: string, name: string, sleep: SleepMode) => command<{ kioskId: string; pairExpiresAt: string }>('kiosk-create', { orgId, branchId, name, sleep });
export const kioskPairLink = (orgId: string, kioskId: string) => call<PairLink>('kiosk-pairLink', { orgId, kioskId });
/** A new pairing link: the tablet paired before stops working at once. */
export const pairKioskAgain = (orgId: string, kioskId: string) => command('kiosk-pairAgain', { orgId, kioskId });
/** The link a tablet opens to pair: the kiosk page, with what it pairs with after the # (never sent to a server by the browser). */
export const pairUrl = (link: Pick<PairLink, 'orgId' | 'kioskId' | 'token'>, origin = window.location.origin) => `${origin}/kiosk#pair=${link.orgId}.${link.kioskId}.${link.token}`;

export const updateKiosk = (orgId: string, kioskId: string, name: string, sleep: SleepMode) => command('kiosk-update', { orgId, kioskId, name, sleep });
export const moveKiosk = (orgId: string, kioskId: string, branchId: string) => command('kiosk-move', { orgId, kioskId, branchId });
export const revokeKiosk = (orgId: string, kioskId: string, reason: string) => command('kiosk-revoke', { orgId, kioskId, reason });
export const deleteKiosk = (orgId: string, kioskId: string, reason: string) => command('kiosk-delete', { orgId, kioskId, reason });
export const setKioskPin = (orgId: string, pin: string) => command('kiosk-setPin', { orgId, pin });
export const myKioskPin = (orgId: string) => call<{ hasPin: boolean; setAt: number | null; lockedUntil: number | null; cardCode: string | null }>('kiosk-myPin', { orgId });
/** Card codes for everyone at the branch without one, or a new one for one person (their old card stops working). */
export const giveCardCodes = (orgId: string, branchId: string, employeeId?: string) => command<{ issued: number }>('kiosk-cardCodes', { orgId, branchId, ...(employeeId ? { employeeId } : {}) });
/** Card codes for staff about to have their ID cards printed who have none yet (nobody's code changes): `codes` by person. */
export const cardCodesFor = (orgId: string, employeeIds: string[]) => command<{ issued: number; codes: Record<string, string> }>('kiosk-cardCodesFor', { orgId, employeeIds });
/** At most this many people at once (the server's limit). */
export const CARDS_AT_ONCE = 100;
const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];

/**
 * Staff about to have their ID cards printed, each with their kiosk card code (given first to those who have none),
 * so every printed card works at the kiosk. `mayGive` says where the person printing may give codes (kiosks.manage,
 * with the kiosk module on): the others are printed as they are.
 */
export async function withCardCodes<T extends { id: string; status: string; branchId: string | null; cardCode?: string | null }>(
  orgId: string,
  people: T[],
  mayGive: (branchId: string | null) => boolean,
): Promise<T[]> {
  const ids = people.filter((p) => WORKING.includes(p.status) && mayGive(p.branchId)).map((p) => p.id);
  const codes: Record<string, string> = {};
  try {
    for (let i = 0; i < ids.length; i += CARDS_AT_ONCE) Object.assign(codes, (await cardCodesFor(orgId, ids.slice(i, i + CARDS_AT_ONCE))).codes);
  } catch (e) {
    // Kiosks switched off meanwhile, or the right taken away: the cards are printed as they are.
    if (!(e instanceof ApiError) || !['MODULE_OFF', 'FORBIDDEN'].includes(e.reason ?? '')) throw e;
  }
  return people.map((p) => (codes[p.id] ? { ...p, cardCode: codes[p.id] } : p));
}
/** The photo a kiosk took at a scan (base64 JPEG), while it is kept. */
export const kioskScanPhoto = (orgId: string, scanId: string) => call<{ content: string; contentType: string; fileName: string }>('kiosk-scanPhoto', { orgId, scanId });

/** What a staff card's QR holds: their card code when they have one (the kiosk takes only that), else their employee ID. */
export const staffCardQr = (e: { code: string; cardCode?: string | null }) => (e.cardCode ? `${CARD_PREFIX}${e.cardCode}` : e.code);

// ---------------------------------------------------------------- the kiosk page (/api/kiosk)

export interface KioskState {
  kiosk: { id: string; name: string; branchName: string };
  org: { name: string; shortName: string | null; color: string | null; logoUrl: string | null };
  now: number;
  /** The branch checks where staff check in: each punch sends this device's position. */
  needsPosition?: boolean;
  /** The branch asks for a photo with each card scan. */
  photos?: boolean;
  sleep: { mode: SleepMode; asleep: boolean; until: number | null; wakeMinutes: number };
}

export interface KioskPerson {
  id: string;
  name: string;
  photoUrl: string | null;
  /** Their card's key at this kiosk (`cardKey`), to answer a scan at once, even offline; null without a card code. */
  card: string | null;
  /** Checked in now at this branch. */
  in: boolean;
}

export interface KioskPunched {
  name: string;
  photoUrl: string | null;
  punch: 'IN' | 'OUT';
  at: number;
  late: boolean;
  lateMinutes: number;
  earlyExit?: boolean;
  date: string;
  scanId?: string | null;
  offline?: boolean;
  replayed?: boolean;
}

/** Why someone leaves before their shift ends, as the kiosk asks (functions/src/hr/kioskRules.ts EARLY_REASONS). */
export const EARLY_REASONS = ['UNWELL', 'FAMILY', 'BRANCH_WORK', 'MANAGER_ALLOWED', 'OTHER'] as const;
export type EarlyReason = (typeof EARLY_REASONS)[number];

/**
 * What a staff card holds before its code. Cards printed before the StoryMaze name (2026-12-22) carry
 * `STORIES-STAFF:` and keep working: kiosks and scanners take both (functions/src/hr/kioskRules.ts).
 */
export const CARD_PREFIX = 'STORYMAZE-STAFF:';
/** Every prefix a staff card may carry, the one printed now first. */
export const CARD_PREFIXES = [CARD_PREFIX, 'STORIES-STAFF:'] as const;
/** The prefix a scanned staff card carries, or null when it is not one. */
export const cardPrefixOf = (scanned: string) => CARD_PREFIXES.find((p) => scanned.trim().startsWith(p)) ?? null;
/** What the test card holds: the kiosk shows that the camera read it, and records nothing. */
export const TEST_CARD = 'STORYMAZE-TEST-CARD';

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

async function kioskFetch<T>(key: string | null, init: RequestInit & { query?: string } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${KIOSK_URL}${init.query ?? ''}`, {
      ...init,
      headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'X-Kiosk-Key': key } : {}) },
      cache: 'no-store',
    });
  } catch {
    throw new KioskError('', 'NETWORK');
  }
  const body = (await res.json().catch(() => null)) as ({ ok: boolean; reason?: string; error?: string } & T) | null;
  if (!res.ok || !body?.ok) throw new KioskError(body?.error ?? '', body?.reason ?? (res.status >= 500 ? 'INTERNAL' : 'REFUSED'));
  return body;
}

/** The parts of a kiosk key: `orgId.kioskId.secret`. */
export function keyParts(key: string): { orgId: string; kioskId: string; secret: string } | null {
  const [orgId, kioskId, secret, ...rest] = key.split('.');
  return orgId && kioskId && secret && !rest.length ? { orgId, kioskId, secret } : null;
}

/** What a pairing link carries after `#pair=`, from the link itself or the QR code that holds it. */
export function pairFrom(text: string): string | null {
  const at = text.indexOf('#pair=');
  const pair = (at >= 0 ? text.slice(at + 6) : text).trim();
  return pair.split('.').length === 3 && pair.length <= 200 ? pair : null;
}

/**
 * Where the tablet keeps a pairing it has not had an answer to (its link and the secret it made), so that a lost answer
 * is asked again with the same secret: StoryMaze takes that as the same tablet (a replay), never a second one.
 */
export const KIOSK_PAIRING_STORE = 'storymaze.kioskPairing';

/** The pairing waiting for an answer, if any. */
export function pendingPairing(): { pair: string; secret: string } | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KIOSK_PAIRING_STORE) ?? 'null') as { pair?: unknown; secret?: unknown } | null;
    return typeof kept?.pair === 'string' && typeof kept.secret === 'string' ? { pair: kept.pair, secret: kept.secret } : null;
  } catch {
    return null;
  }
}

/** A refusal that may pass if asked again: no connection, StoryMaze busy. */
const askAgainLater = (e: unknown) => e instanceof KioskError && ['NETWORK', 'INTERNAL', 'RATE_LIMITED'].includes(e.reason);

/**
 * Pairs this tablet with a kiosk waiting for it: the secret is made here and never leaves but in this call; the key is
 * kept on this device only. The secret is kept with the link until StoryMaze answers, so a pairing whose answer was
 * lost is asked again with the same one. Where the branch checks where staff check in, the server asks for the
 * tablet's position (LOCATION_NEEDED) and it is sent again with it.
 */
export async function pairThisDevice(pair: string, noPosition: string): Promise<string> {
  const pending = pendingPairing();
  const secret = pending?.pair === pair ? pending.secret : newKioskSecret();
  try {
    localStorage.setItem(KIOSK_PAIRING_STORE, JSON.stringify({ pair, secret }));
  } catch {
    /* no storage: a lost answer means pairing again from the Devices page */
  }
  const send = (position?: Position) =>
    kioskFetch<{ orgId: string; kioskId: string }>(null, { method: 'POST', query: '?part=pair', body: JSON.stringify({ pair, secret, ...(position ? { position } : {}) }) });
  let done: { orgId: string; kioskId: string };
  try {
    try {
      done = await send();
    } catch (e) {
      if (!(e instanceof KioskError) || e.reason !== 'LOCATION_NEEDED') throw e;
      const position = await currentPosition();
      if (!position) throw new KioskError(noPosition, 'LOCATION_NEEDED');
      done = await send(position);
    }
  } catch (e) {
    // Refused for good (a link used, run out or replaced): nothing to ask again.
    if (!askAgainLater(e)) localStorage.removeItem(KIOSK_PAIRING_STORE);
    throw e;
  }
  const key = `${done.orgId}.${done.kioskId}.${secret}`;
  localStorage.setItem(KIOSK_KEY_STORE, key);
  localStorage.removeItem(KIOSK_PAIRING_STORE);
  return key;
}

export const kioskState = (key: string) => kioskFetch<KioskState>(key);
export const kioskRoster = async (key: string) => (await kioskFetch<{ people: KioskPerson[] }>(key, { query: '?part=roster' })).people;

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/** A card's key at this kiosk, as the roster lists it: SHA-256 of `kioskId:code`, hex (the code itself is never listed). */
export async function cardKey(kioskId: string, scanned: string): Promise<string | null> {
  const text = scanned.trim();
  const prefix = cardPrefixOf(text);
  if (!prefix) return null;
  const code = text.slice(prefix.length).toUpperCase();
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${kioskId}:${code}`)));
}

/** A scan's signature: HMAC-SHA256 of its id, card and time with the kiosk's secret (functions/src/hr/kioskRules.ts `scanMessage`). */
export async function signScan(key: string, scanId: string, card: string, at: number): Promise<string> {
  const parts = keyParts(key);
  if (!parts) throw new KioskError('', 'KIOSK_OFF');
  const hmac = await crypto.subtle.importKey('raw', new TextEncoder().encode(parts.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode(`${parts.kioskId}\n${scanId}\n${card}\n${at}`));
  return base64url(new Uint8Array(sig));
}

/** A card scan as the kiosk keeps it until StoryMaze has it: signed when it was made. */
export interface SignedScan {
  scanId: string;
  card: string;
  at: number;
  sig: string;
  photo?: string;
}

/** A card scan, signed now, with its own id (so it counts once however often it is sent). */
export async function newScan(key: string, card: string, at = Date.now()): Promise<SignedScan> {
  const scanId = crypto.randomUUID();
  return { scanId, card, at, sig: await signScan(key, scanId, card, at) };
}

/** A punch by name and PIN (online only); with `withPosition`, the device's position goes with it (a tablet stays put, so a recent one will do). */
export async function kioskPinPunch(key: string, employeeId: string, pin: string, withPosition = false) {
  const position = withPosition ? await currentPosition(10_000, 10 * 60_000) : undefined;
  return kioskFetch<KioskPunched>(key, { method: 'POST', body: JSON.stringify({ employeeId, pin, scanId: crypto.randomUUID(), ...(position !== undefined ? { position } : {}) }) });
}

/**
 * Sends a signed card scan (now, or later from the queue: `sentAt` lets StoryMaze correct the tablet's clock, and
 * `queued` says the kiosk answered it offline, so a refusal for good is noted and the branch told). Where StoryMaze
 * asks for the tablet's position (LOCATION_NEEDED) and it wasn't sent, it is sent again with it.
 */
export async function sendScan(key: string, scan: SignedScan, withPosition = false, queued = false): Promise<KioskPunched> {
  const position = withPosition ? await currentPosition(10_000, 10 * 60_000) : undefined;
  try {
    return await kioskFetch<KioskPunched>(key, {
      method: 'POST',
      body: JSON.stringify({ ...scan, sentAt: Date.now(), ...(queued ? { queued: true } : {}), ...(position !== undefined ? { position } : {}) }),
    });
  } catch (e) {
    if (withPosition || !(e instanceof KioskError) || e.reason !== 'LOCATION_NEEDED') throw e;
    return sendScan(key, scan, true, queued);
  }
}

/** The reason someone gave for leaving early, for the check-out that scan made. */
export const giveEarlyReason = (key: string, scanId: string, reason: EarlyReason) => kioskFetch<{ ok: true }>(key, { method: 'POST', query: '?part=reason', body: JSON.stringify({ scanId, reason }) });

// ---------------------------------------------------------------- scans kept while the internet is down

/** Where the kiosk keeps card scans StoryMaze has not had yet (this device only). */
export const KIOSK_QUEUE_STORE = 'storymaze.kioskQueue';
/** At most this many scans wait (a day at a busy branch); the oldest go first when it is full. */
const QUEUE_MAX = 500;

export function queuedScans(): SignedScan[] {
  try {
    const list = JSON.parse(localStorage.getItem(KIOSK_QUEUE_STORE) ?? '[]') as unknown;
    return Array.isArray(list) ? (list as SignedScan[]) : [];
  } catch {
    return [];
  }
}

function keepQueue(list: SignedScan[]) {
  try {
    if (list.length) localStorage.setItem(KIOSK_QUEUE_STORE, JSON.stringify(list.slice(-QUEUE_MAX)));
    else localStorage.removeItem(KIOSK_QUEUE_STORE);
  } catch {
    // Full storage: try once more without photos (the scans matter more than their pictures).
    try {
      localStorage.setItem(KIOSK_QUEUE_STORE, JSON.stringify(list.slice(-QUEUE_MAX).map(({ photo: _photo, ...scan }) => scan)));
    } catch {
      /* nothing more to do: the scan was answered, and the person can check in by PIN later */
    }
  }
}

export function queueScan(scan: SignedScan) {
  keepQueue([...queuedScans().filter((s) => s.scanId !== scan.scanId), scan]);
}

/** A live scan kept to send later (answered from the list of names): no connection, or StoryMaze busy. */
export const sendLater = askAgainLater;

/**
 * Refusals that say nothing of the scan itself: every waiting scan waits (no connection, StoryMaze busy, the kiosk's
 * place, its organization paused).
 */
const ALL_WAIT = ['NETWORK', 'RATE_LIMITED', 'LOCATION_NEEDED', 'KIOSK_AWAY', 'ORG_INACTIVE'];
/**
 * Refusals that may pass for this scan (StoryMaze's trouble, a module switched off for the person): it waits, with the
 * person's later scans; the others go on. The rest are final (functions/src/hr/kioskRules.ts SCAN_TRY_LATER): the scan
 * is dropped, and StoryMaze has noted it and told the branch.
 */
const ONE_WAITS = ['INTERNAL', 'BUSY', 'MODULE_OFF'];
/** This many scans in a row waiting for their own reason: it is likely everyone's, so the round stops. */
const WAITING_IN_A_ROW = 3;

/** A refusal that sending again won't change (the scan is dropped); anything else keeps it. */
export const finalRefusal = (e: unknown) => e instanceof KioskError && !['KIOSK_OFF', ...ALL_WAIT, ...ONE_WAITS].includes(e.reason);

/** Whether a scan of this card waits to be sent (a new scan of it goes behind, so the person's scans arrive in order). */
export const cardWaiting = (card: string) => queuedScans().some((s) => s.card === card);

/**
 * Sends the scans kept while offline, oldest first, including any kept while it runs. A scan refused for a reason of
 * its own waits, with the same person's later scans, and the others go on; a refusal that concerns every scan (no
 * connection, the kiosk's place) ends the round. Each goes once: a scan StoryMaze already has answers as before and is
 * dropped, as is one refused for good (`onRefused`). Returns how many are still waiting.
 */
export async function flushQueue(key: string, withPosition = false, onRefused?: (scan: SignedScan, e: KioskError) => void): Promise<number> {
  const tried = new Set<string>();
  const held = new Set<string>();
  let waitingInARow = 0;
  for (;;) {
    const scan = queuedScans().find((s) => !tried.has(s.scanId) && !held.has(s.card));
    if (!scan) break;
    tried.add(scan.scanId);
    try {
      await sendScan(key, scan, withPosition, true);
      waitingInARow = 0;
    } catch (e) {
      if (!(e instanceof KioskError) || e.reason === 'KIOSK_OFF') throw e;
      if (ALL_WAIT.includes(e.reason)) break;
      if (ONE_WAITS.includes(e.reason)) {
        held.add(scan.card);
        if (++waitingInARow >= WAITING_IN_A_ROW) break;
        continue;
      }
      onRefused?.(scan, e);
    }
    keepQueue(queuedScans().filter((s) => s.scanId !== scan.scanId));
  }
  return queuedScans().length;
}

// ---------------------------------------------------------------- what the kiosk starts with when it has no internet

/** The kiosk's list of names and what it last showed (this device only), so it can start and answer cards offline. */
export const KIOSK_ROSTER_STORE = 'storymaze.kioskRoster';
export const KIOSK_STATE_STORE = 'storymaze.kioskState';

/** What was kept under `store`, or null. */
export function kept<T>(store: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(store) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

/** Keeps `value` under `store` (full storage: the kiosk carries on without it). */
export function keep(store: string, value: unknown) {
  try {
    localStorage.setItem(store, JSON.stringify(value));
  } catch {
    /* nothing more to do */
  }
}
