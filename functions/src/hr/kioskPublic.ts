// The check-in kiosk's own calls (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D57): the kiosk page
// (app.storiesforall.in/kiosk) has no one signed in, only the kiosk's key, which it sends in the X-Kiosk-Key header.
// GET /api/kiosk says what the page shows (the branch, the time, whether it sleeps); GET /api/kiosk?part=roster lists
// the names it offers (first names and photos only); POST /api/kiosk checks someone in or out. They reach the `kiosk`
// function through a Hosting rewrite (functions/src/index.ts), which is bound to the sealing key: the kiosk's key is
// kept sealed and PINs as keyed digests (core/secrets.ts).
//
// Anyone can call it. A key that isn't even well formed is refused before anything is read. Every other try counts
// against an hourly limit per visitor and one on everyone together within the organization the key names (once that
// organization is known to exist, so made-up ones write nothing), before the key itself is looked at; and per kiosk
// once it is. A visitor's address can be forged, so the organization's cap is what bounds a flood of made-up keys:
// it can hold up only that organization's kiosks for the rest of the hour, never another's (a cap on every caller of
// every organization together would let one flood stop them all). A key that is wrong in any way gets one answer
// (KIOSK_OFF), and the page forgets it; an organization that isn't active gets another (ORG_INACTIVE), which the page
// shows but keeps its key for when it is active again.
import { logger } from 'firebase-functions';
import type { Request } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { brandingOf, publicBranding } from '../core/branding.js';
import { AppError } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { take, visitorKey } from '../core/limits.js';
import { cachedModules, moduleOffError, stateAt } from '../core/modules.js';
import { cachedDoc, remember } from '../core/readCache.js';
import { id } from '../core/schemas.js';
import { businessDate, type Weekday } from './attendanceRules.js';
import { attendanceConfigRef, rulesFrom } from './attendanceLimits.js';
import { branchArea, position } from './attendancePlaces.js';
import { holidayApplies } from './common.js';
import { keyMatches, kioskOff, kioskPunch, kioskRoster, kiosksCol } from './kiosk.js';
import { cardCodeOf, type DayOpen, parseKioskKey, PIN, sleepNow, type SleepMode, WAKE_MINUTES } from './kioskRules.js';
import { calendarCol, calendarKindOf } from './policyStore.js';

/**
 * Tries per clock hour: from one place (a branch's tablets share its address), by everyone together within one
 * organization (a kiosk asks some 15 times an hour, plus its punches: room for a hundred busy kiosks), and by one
 * kiosk. Far above real use.
 */
export const KIOSK_LIMITS = { perVisitor: 2000, perOrg: 20_000, perKiosk: 1200 } as const;
/** The counter of the cap on everyone together within an organization. */
export const kioskOrgKey = (orgId: string) => `kiosk:org:${orgId}`;
/** The kiosk's last-seen time is written at most this often. */
export const SEEN_EVERY_MS = 5 * 60_000;
/** Holidays are looked up this far ahead (for when the kiosk wakes next), and remembered this long per instance. */
const HOLIDAY_DAYS = 15;
const HOLIDAYS_MS = 10 * 60_000;

type Res = { status: (n: number) => Res; set: (k: string, v: string) => Res; json: (b: unknown) => void; send: (b?: unknown) => void };

const STATUS: Partial<Record<string, number>> = { KIOSK_OFF: 401, RATE_LIMITED: 429, NOT_FOUND: 404, INVALID_INPUT: 400 };
const orgInactive = () => new AppError('ORG_INACTIVE', 'Check-in here is paused for now. Ask a manager.');
const refuse = (res: Res, e: AppError) => res.status(STATUS[e.reason] ?? 409).json({ ok: false, reason: e.reason, error: e.message });

// The kiosk's position comes with every punch where the branch checks where staff check in (`needsPosition`).
const where = { position: position.nullable().optional() };
const punchBody = z.union([z.strictObject({ employeeId: id, pin: z.string().regex(PIN), ...where }), z.strictObject({ card: z.string().max(100), ...where })]);

const parseBody = (req: Request): unknown => {
  const b = req.body as unknown;
  if (typeof b === 'string') return JSON.parse(b) as unknown;
  if (Buffer.isBuffer(b)) return JSON.parse(b.toString('utf8')) as unknown;
  return b;
};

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
  return { orgId: key.orgId, org, kiosk, branchId };
}

/**
 * The branch's days off and extra days from today for two weeks, remembered a while per instance (every kiosk asks
 * every few minutes): the organization's holidays there, as the branch's own calendar changes them (D61).
 */
async function calendarAhead(orgId: string, branchId: string, today: string): Promise<(day: string) => DayOpen> {
  const last = new Date(Date.parse(`${today}T12:00:00Z`) + HOLIDAY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const [holidays, own] = await Promise.all([
    remember(
      `kiosk-holidays:${orgId}:${today}`,
      async () => {
        const snap = await db.collection(`orgs/${orgId}/holidays`).where('date', '>=', today).where('date', '<=', last).get();
        return snap.docs.map((h) => ({ date: h.id, branchIds: (h.get('branchIds') as string[] | undefined) ?? [] }));
      },
      HOLIDAYS_MS,
    ),
    remember(
      `kiosk-calendar:${orgId}:${branchId}:${today}`,
      async () => {
        const snap = await calendarCol(orgId).where('branchId', '==', branchId).where('date', '>=', today).where('date', '<=', last).get();
        return snap.docs.map((c) => ({ date: c.get('date') as string, kind: calendarKindOf(c) }));
      },
      HOLIDAYS_MS,
    ),
  ]);
  const closed = new Set(holidays.filter((h) => holidayApplies(h.branchIds, branchId)).map((h) => h.date));
  const changed = new Map(own.map((c) => [c.date, c.kind]));
  return (d) => {
    const kind = changed.get(d);
    if (kind === 'HOLIDAY') return 'CLOSED';
    if (kind === 'WORKING_DAY' || kind === 'HALF_DAY') return 'OPEN';
    return closed.has(d) ? 'CLOSED' : null;
  };
}

/** GET: what the page shows, or (part=roster) the names it offers. */
async function show(req: Request, res: Res) {
  const { orgId, org, kiosk, branchId } = await kioskOf(req);
  const now = Date.now();
  const today = businessDate(now);
  if (req.query.part === 'roster') return res.status(200).json({ ok: true, people: await kioskRoster(orgId, branchId, today) });
  const [branch, calendar] = await Promise.all([db.doc(`orgs/${orgId}/branches/${branchId}`).get(), calendarAhead(orgId, branchId, today)]);
  const mode = (kiosk.get('sleep') as SleepMode | undefined) ?? 'HOURS';
  const hours = {
    operatingHours: (branch.get('operatingHours') as { day: Weekday; open: string; close: string }[] | undefined) ?? [],
    weeklyOffs: (branch.get('weeklyOffs') as Weekday[] | undefined) ?? [],
  };
  const sleep = sleepNow(mode, hours, now, calendar);
  // Whether the page sends its position with each punch (the branch checks where staff check in).
  const needsPosition = !!branchArea(rulesFrom(await cachedDoc(attendanceConfigRef(orgId)), branchId), branch);
  const seen = kiosk.get('lastSeenAt') as FirebaseFirestore.Timestamp | null | undefined;
  if (!seen || now - seen.toMillis() > SEEN_EVERY_MS) {
    await kiosk.ref
      .update({ lastSeenAt: new Date(now) })
      .catch((e: unknown) => logger.warn('kiosk: could not note it was seen', { kioskId: kiosk.id, error: e instanceof Error ? e.message : String(e) }));
  }
  return res.status(200).json({
    ok: true,
    kiosk: { name: kiosk.get('name') as string, branchName: (branch.get('name') as string | undefined) ?? '' },
    org: { name: String(org.get('name') ?? ''), ...publicBranding(brandingOf(org)) },
    now,
    needsPosition,
    sleep: { mode, asleep: sleep.asleep, until: sleep.until, wakeMinutes: WAKE_MINUTES },
  });
}

/** POST: someone checks in or out, by name and PIN or by their staff card. */
async function punch(req: Request, res: Res) {
  let body: z.infer<typeof punchBody>;
  try {
    const parsed = punchBody.safeParse(parseBody(req));
    if (!parsed.success) return refuse(res, new AppError('INVALID_INPUT', 'Choose your name and enter your PIN, or scan your staff card.'));
    body = parsed.data;
  } catch {
    return refuse(res, new AppError('INVALID_INPUT', 'Choose your name and enter your PIN, or scan your staff card.'));
  }
  const { orgId, kiosk } = await kioskOf(req);
  let proof: Parameters<typeof kioskPunch>[2];
  if ('card' in body) {
    const card = cardCodeOf(body.card);
    if (!card) throw new AppError('CARD_UNKNOWN');
    proof = { card };
  } else proof = { employeeId: body.employeeId, pin: body.pin };
  const done = await kioskPunch(orgId, kiosk.id, proof, Date.now(), body.position);
  return res.status(200).json({
    ok: true,
    name: done.name,
    photoUrl: done.photoUrl,
    punch: done.punch,
    at: done.punch === 'IN' ? done.checkIn : done.checkOut,
    late: done.late,
    lateMinutes: done.lateMinutes,
    date: done.date,
  });
}

/** GET and POST /api/kiosk. */
export async function handleKioskPublic(req: Request, res: Res) {
  res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
  try {
    if (req.method === 'POST') return await punch(req, res);
    if (req.method === 'GET') return await show(req, res);
    return res.status(405).set('Allow', 'GET, POST').send('method not allowed');
  } catch (e) {
    if (e instanceof AppError) return refuse(res, e);
    logger.error('kiosk: call failed', { error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    return res.status(503).json({ ok: false, reason: 'INTERNAL', error: 'Something went wrong. Please try again in a moment.' });
  }
}
