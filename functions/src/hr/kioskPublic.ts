// The check-in kiosk's own calls (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D57, D140): the kiosk page
// (app.storymaze.in/kiosk) has no one signed in, only the kiosk's key, which it sends in the X-Kiosk-Key header.
// GET /api/kiosk says what the page shows (the branch, the time, whether it sleeps, whether it takes a photo at each
// scan); GET /api/kiosk?part=roster lists the names it offers (first names and photos, each card's key and whether
// the person is checked in, so it can answer a scan at once); POST /api/kiosk checks someone in or out (a card scan,
// live or kept while offline, or a name and PIN); POST ?part=reason keeps the reason for leaving early; POST
// ?part=pair pairs a new tablet from its pairing link (no key yet). They reach the `kiosk` function through a Hosting
// rewrite (functions/src/index.ts), which is bound to the sealing key: the kiosk's key is kept sealed and PINs as
// keyed digests (core/secrets.ts).
//
// Anyone can call it. A key that isn't even well formed is refused before anything is read. Every other try counts
// against an hourly limit per visitor and one on everyone together within the organization the key names (once that
// organization is known to exist, so made-up ones write nothing), before the key itself is looked at; and per kiosk
// once it is. A visitor's address can be forged, so the organization's cap is what bounds a flood of made-up keys:
// it can hold up only that organization's kiosks for the rest of the hour, never another's (a cap on every caller of
// every organization together would let one flood stop them all). A key that is wrong in any way gets one answer
// (KIOSK_OFF), and the page forgets it; an organization that isn't active gets another (ORG_INACTIVE), which the page
// shows but keeps its key for when it is active again. Pairing tries have their own, smaller limits.
import { logger } from 'firebase-functions';
import type { Request } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { brandingOf, publicBranding } from '../core/branding.js';
import { AppError } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { take, visitorKey } from '../core/limits.js';
import { cachedModules, moduleOffError, stateAt } from '../core/modules.js';
import { cachedDoc } from '../core/readCache.js';
import { id } from '../core/schemas.js';
import { ms } from './attendance.js';
import { businessDate } from './attendanceRules.js';
import { attendanceConfigRef, rulesFrom } from './attendanceLimits.js';
import { branchArea, position } from './attendancePlaces.js';
import { kioskSleep } from './kioskCalendar.js';
import { pairKiosk } from './kioskPair.js';
import {
  cardCodeOf,
  couldBeOffline,
  EARLY_REASONS,
  KIOSK_SECRET,
  parseKioskKey,
  PIN,
  SCAN_ID,
  SCAN_PHOTO_MAX_BYTES,
  SCAN_SIG,
  SCAN_TRY_LATER,
  scanTime,
  type SleepMode,
  WAKE_MINUTES,
} from './kioskRules.js';
import { giveEarlyReason, keepScanPhoto, kioskPunch, kioskRoster, noteContact, noteRefusedScan, scanSigned } from './kioskScans.js';
import { keyMatches, kioskOff, kiosksCol } from './kioskStore.js';

/**
 * Tries per clock hour: from one place (a branch's tablets share its address), by everyone together within one
 * organization (a kiosk asks some 15 times an hour, plus its punches: room for a hundred busy kiosks), and by one
 * kiosk. Far above real use.
 */
export const KIOSK_LIMITS = { perVisitor: 2000, perOrg: 20_000, perKiosk: 1200 } as const;
/** Pairing tries per clock hour: from one place, and within one organization. A tablet pairs once. */
export const PAIR_LIMITS = { perVisitor: 30, perOrg: 300 } as const;
/** The counter of the cap on everyone together within an organization. */
export const kioskOrgKey = (orgId: string) => `kiosk:org:${orgId}`;

type Res = { status: (n: number) => Res; set: (k: string, v: string) => Res; json: (b: unknown) => void; send: (b?: unknown) => void };

const STATUS: Partial<Record<string, number>> = { KIOSK_OFF: 401, PAIR_LINK_OFF: 410, RATE_LIMITED: 429, NOT_FOUND: 404, INVALID_INPUT: 400 };
const orgInactive = () => new AppError('ORG_INACTIVE', 'Check-in here is paused for now. Ask a manager.');
const refuse = (res: Res, e: AppError) => res.status(STATUS[e.reason] ?? 409).json({ ok: false, reason: e.reason, error: e.message });

// The kiosk's position comes with every punch where the branch checks where staff check in (`needsPosition`).
const where = { position: position.nullable().optional() };
/**
 * A card scan: what the card held, and (from 2026-12-22) the scan's own id, its time, its signature, its photo, and
 * whether it comes from the kiosk's queue (the kiosk answered it offline, so a refusal for good is noted and told).
 */
const cardScan = z.strictObject({
  card: z.string().max(100),
  scanId: z.string().regex(SCAN_ID).optional(),
  at: z.number().int().positive().optional(),
  sentAt: z.number().int().positive().optional(),
  sig: z.string().regex(SCAN_SIG).optional(),
  queued: z.literal(true).optional(),
  photo: z
    .string()
    .max(Math.ceil((SCAN_PHOTO_MAX_BYTES * 4) / 3) + 4)
    .regex(/^[a-z0-9+/]+={0,2}$/i)
    .optional(),
  ...where,
});
// A PIN punch may carry its own id too (from 2026-12-22): sent twice, it counts once, and a reason for leaving early can
// follow it. It needs no signature: the PIN is the proof, and it is checked online only, at the server's time.
const punchBody = z.union([z.strictObject({ employeeId: id, pin: z.string().regex(PIN), scanId: z.string().regex(SCAN_ID).optional(), ...where }), cardScan]);
const reasonBody = z.strictObject({ scanId: z.string().regex(SCAN_ID), reason: z.enum(EARLY_REASONS), note: z.string().trim().max(200).optional() });
const pairBody = z.strictObject({ pair: z.string().max(200), secret: z.string().regex(KIOSK_SECRET), ...where });

const parseBody = (req: Request): unknown => {
  const b = req.body as unknown;
  if (typeof b === 'string') return JSON.parse(b) as unknown;
  if (Buffer.isBuffer(b)) return JSON.parse(b.toString('utf8')) as unknown;
  return b;
};

/** The body as `schema` wants it, or a refusal in the kiosk's words. */
function bodyOf<T extends z.ZodType>(req: Request, schema: T, words: string): z.infer<T> {
  let raw: unknown;
  try {
    raw = parseBody(req);
  } catch {
    throw new AppError('INVALID_INPUT', words);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new AppError('INVALID_INPUT', words);
  return parsed.data;
}

/** The kiosk the request's key opens (counted against the limits), or a refusal. */
async function kioskOf(req: Request) {
  const header = req.headers['x-kiosk-key'];
  const key = parseKioskKey(Array.isArray(header) ? header[0] : header);
  if (!key) throw kioskOff();
  const [org, kiosk] = await db.getAll(db.doc(`orgs/${key.orgId}`), kiosksCol(key.orgId).doc(key.kioskId));
  if (!org.exists) throw kioskOff();
  if (
    await take([
      { key: `kiosk:visitor:${visitorKey(req, 'kiosk')}`, max: KIOSK_LIMITS.perVisitor },
      { key: kioskOrgKey(key.orgId), max: KIOSK_LIMITS.perOrg },
    ])
  )
    throw new AppError('RATE_LIMITED');
  if (!keyMatches(kiosk, key.secret)) throw kioskOff();
  // Only once the key is right: a suspended organization's tablets keep their keys for when it is active again.
  if (org.get('status') !== 'ACTIVE') throw orgInactive();
  if (await take([{ key: `kiosk:${key.kioskId}`, max: KIOSK_LIMITS.perKiosk }])) throw new AppError('RATE_LIMITED');
  const branchId = kiosk.get('branchId') as string;
  const state = stateAt(await cachedModules(key.orgId), 'kiosk', branchId);
  if (state !== 'ON') throw moduleOffError('kiosk', state, true);
  // Every call with a right key is the kiosk heard from: its last-seen time, and the gaps when it was out of touch.
  const gaps = await noteContact(kiosk);
  return { orgId: key.orgId, org, kiosk, branchId, gaps };
}

/** GET: what the page shows, or (part=roster) the names it offers. */
async function show(req: Request, res: Res) {
  const { orgId, org, kiosk, branchId } = await kioskOf(req);
  const now = Date.now();
  const today = businessDate(now);
  if (req.query.part === 'roster') return res.status(200).json({ ok: true, today, people: await kioskRoster(orgId, kiosk.id, branchId, today) });
  const branch = await db.doc(`orgs/${orgId}/branches/${branchId}`).get();
  const mode = (kiosk.get('sleep') as SleepMode | undefined) ?? 'HOURS';
  const sleep = await kioskSleep(orgId, branch, mode, now, today);
  const rules = rulesFrom(await cachedDoc(attendanceConfigRef(orgId)), branchId);
  // Whether the page sends its position with each punch (the branch checks where staff check in).
  const needsPosition = !!branchArea(rules, branch);
  return res.status(200).json({
    ok: true,
    kiosk: { id: kiosk.id, name: kiosk.get('name') as string, branchName: (branch.get('name') as string | undefined) ?? '' },
    org: { name: String(org.get('name') ?? ''), ...publicBranding(brandingOf(org)) },
    now,
    needsPosition,
    // A photo with each card scan only where the branch asks for one (Settings → Shifts & holidays; off as standard).
    photos: rules.kioskPhotos,
    sleep: { mode, asleep: sleep.asleep, until: sleep.until, wakeMinutes: WAKE_MINUTES },
  });
}

/**
 * POST: someone checks in or out, by name and PIN (online only: a PIN is checked on the server) or by their staff
 * card. A card scan sent with its own id must carry the kiosk's signature; one kept offline is recorded at the time it
 * was scanned, within bounds (kioskRules.ts `scanTime`), only when the kiosk could have been offline then
 * (`couldBeOffline`: a moment ago, or in a gap of its calls), and once only. A scan from the kiosk's queue refused for
 * good is noted and the branch told (`noteRefusedScan`): the person was told "checked in" at the time.
 */
async function punch(req: Request, res: Res) {
  const body = bodyOf(req, punchBody, 'Choose your name and enter your PIN, or scan your staff card.');
  const { orgId, kiosk, gaps } = await kioskOf(req);
  const received = Date.now();
  let proof: Parameters<typeof kioskPunch>[2];
  let now = received;
  let scan: Parameters<typeof kioskPunch>[5];
  let photo: Buffer | null = null;
  /** A signed scan from the queue refused for good: noted before the refusal goes back. */
  let refusedFor: ((e: AppError) => Promise<void>) | null = null;
  try {
    if ('card' in body) {
      if (body.scanId) {
        if (body.at === undefined || !body.sig || !scanSigned(kiosk, body.scanId, body.card, body.at, body.sig)) throw new AppError('SCAN_NOT_SIGNED');
        const { scanId, at: deviceAt } = body;
        const sentAt = body.sentAt ?? null;
        if (body.queued) {
          refusedFor = (e) =>
            noteRefusedScan(orgId, kiosk, {
              scanId,
              card: cardCodeOf(body.card),
              // The tablet's time corrected by its clock's error when it sent the scan (as scanTime does).
              at: Math.min(deviceAt + (received - (sentAt ?? deviceAt)), received),
              deviceAt,
              reason: e.reason,
              words: e.message,
            });
        }
        const when = scanTime({ at: deviceAt, sentAt, now, pairedAt: ms(kiosk.get('pairedAt')) });
        if (when === 'TOO_OLD') throw new AppError('SCAN_TOO_OLD');
        // Dated while StoryMaze was hearing from the kiosk: not kept offline, whatever it says (a key copied off the tablet).
        if (when.offline && !couldBeOffline(when.at, received, gaps)) throw new AppError('SCAN_NOT_OFFLINE');
        now = when.at;
        scan = { scanId, deviceAt, offline: when.offline };
        if (body.photo) photo = Buffer.from(body.photo, 'base64');
      }
      const card = cardCodeOf(body.card);
      if (!card) throw new AppError('CARD_UNKNOWN');
      proof = { card };
    } else {
      proof = { employeeId: body.employeeId, pin: body.pin };
      if (body.scanId) scan = { scanId: body.scanId, deviceAt: now, offline: false };
    }
  } catch (e) {
    if (refusedFor && e instanceof AppError && !SCAN_TRY_LATER.includes(e.reason)) await refusedFor(e);
    throw e;
  }
  const done = await kioskPunch(orgId, kiosk.id, proof, now, body.position, scan).catch(async (e: unknown) => {
    if (refusedFor && e instanceof AppError && !SCAN_TRY_LATER.includes(e.reason)) await refusedFor(e);
    throw e;
  });
  // The photo only where the branch asks for one, only a JPEG, and after the punch is recorded (never inside it).
  if (photo && !done.replayed && photo.length <= SCAN_PHOTO_MAX_BYTES && photo[0] === 0xff && photo[1] === 0xd8 && photo[2] === 0xff) {
    if (rulesFrom(await cachedDoc(attendanceConfigRef(orgId)), kiosk.get('branchId') as string).kioskPhotos) await keepScanPhoto(orgId, done, photo);
  }
  return res.status(200).json({
    ok: true,
    name: done.name,
    photoUrl: done.photoUrl,
    punch: done.punch,
    at: done.punch === 'IN' ? done.checkIn : done.checkOut,
    late: done.late,
    lateMinutes: done.lateMinutes,
    earlyExit: done.punch === 'OUT' && done.earlyExit,
    date: done.date,
    scanId: scan?.scanId ?? null,
    offline: scan?.offline ?? false,
    replayed: done.replayed,
  });
}

/** POST ?part=reason: why someone left before their shift ended, for the check-out their scan made. */
async function reason(req: Request, res: Res) {
  const body = bodyOf(req, reasonBody, 'Choose a reason.');
  const { orgId, kiosk } = await kioskOf(req);
  await giveEarlyReason(orgId, kiosk.id, body.scanId, { code: body.reason, note: body.note || null });
  return res.status(200).json({ ok: true });
}

/** POST ?part=pair: a tablet pairs with its link's token and the secret it made (no key yet, so no X-Kiosk-Key). */
async function pair(req: Request, res: Res) {
  const body = bodyOf(req, pairBody, 'Open the pairing link again.');
  const parts = body.pair.split('.');
  const [orgId, kioskId, token] = parts;
  if (parts.length !== 3 || !/^[\w-]{1,64}$/.test(orgId) || !/^[\w-]{1,64}$/.test(kioskId) || !/^[a-f0-9]{64}$/.test(token)) throw new AppError('PAIR_LINK_OFF');
  const org = await db.doc(`orgs/${orgId}`).get();
  if (!org.exists) throw new AppError('PAIR_LINK_OFF');
  if (
    await take([
      { key: `kiosk:pair:visitor:${visitorKey(req, 'kiosk-pair')}`, max: PAIR_LIMITS.perVisitor },
      { key: `kiosk:pair:org:${orgId}`, max: PAIR_LIMITS.perOrg },
    ])
  )
    throw new AppError('RATE_LIMITED');
  if (org.get('status') !== 'ACTIVE') throw orgInactive();
  const done = await pairKiosk({ orgId, kioskId, token }, body.secret, body.position);
  return res.status(200).json({ ok: true, orgId: done.orgId, kioskId: done.kioskId });
}

/** GET and POST /api/kiosk. */
export async function handleKioskPublic(req: Request, res: Res) {
  res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
  try {
    if (req.method === 'POST') {
      if (req.query.part === 'pair') return await pair(req, res);
      if (req.query.part === 'reason') return await reason(req, res);
      return await punch(req, res);
    }
    if (req.method === 'GET') return await show(req, res);
    return res.status(405).set('Allow', 'GET, POST').send('method not allowed');
  } catch (e) {
    if (e instanceof AppError) return refuse(res, e);
    logger.error('kiosk: call failed', { error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    return res.status(503).json({ ok: false, reason: 'INTERNAL', error: 'Something went wrong. Please try again in a moment.' });
  }
}
