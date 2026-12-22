// What a check-in kiosk records (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D57, D140): the roster it
// answers from, each punch (a card scan or a name and PIN), the reason given for leaving early, and the photo taken at
// a scan where the branch asks for one. Called by the kiosk page's own calls (kioskPublic.ts) with the kiosk's key.
//
// Card scans work offline: the kiosk answers at once from its roster and keeps each scan, signed with its key, until
// it can send it. Every scan has its own id, so one sent twice is a replay (the first answer, nothing written again);
// the server takes the time the card was scanned only within bounds (scanTime: no older than a day, never before the
// kiosk was paired, corrected for a wrong tablet clock), only when the kiosk could have been offline then (a moment ago,
// or in a gap StoryMaze noted in its calls: `noteContact`), and never before a check-in or out already recorded that
// day. A scan from the queue refused for good is noted (`noteRefusedScan`) and the branch is told.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { recordAudit } from '../core/audit.js';
import { AppError, errors, isReason } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { filePath } from '../core/files.js';
import { type Limit, noteFilled, readLimits } from '../core/limits.js';
import { requireModuleAt } from '../core/modules.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { bucket, saveFile } from '../core/storage.js';
import { ensureWorking, ms, punchTarget, type PunchResult, recordRef, writePunch } from './attendance.js';
import { type FieldDayNote, fieldDayOf, fieldDayRef, kioskAtBranch } from './attendancePlaces.js';
import { businessDate } from './attendanceRules.js';
import type { Position } from './checkInArea.js';
import { WORKING } from './common.js';
import { BRANCH_STAFF_MAX, KIOSK_WRONG_PINS_PER_HOUR } from './kiosk.js';
import { CARD_CODE, type EarlyReason, type Gap, gapsAfterCall, kioskNames, PIN_LOCK_MS, PIN_TRIES, REASON_MS, SCAN_PHOTO_DAYS, scanMessage } from './kioskRules.js';
import { kioskOff, kioskScanRef, kioskSecret, kiosksCol, pinDigest, pinRef } from './kioskStore.js';
import { employeesCol } from './model.js';

/**
 * How the kiosk's roster names a card without holding its code: SHA-256 of the kiosk's id and the code. The kiosk works
 * the same out from a card it scans; the codes themselves never leave the server.
 */
export const rosterCardKey = (kioskId: string, code: string) => createHash('sha256').update(`${kioskId}:${code}`).digest('hex');

/**
 * Someone the kiosk lists: those at work at its branch, and those working there today on a field day. Each with
 * their card's key (to answer a scan at once, even offline) and whether they are checked in now at this branch (so
 * the kiosk can say in or out before StoryMaze answers).
 */
export async function kioskRoster(orgId: string, kioskId: string, branchId: string, today: string) {
  const [own, visiting, days] = await Promise.all([
    // Only those at work, in the query: past staff must not fill the read and push current staff off the list.
    employeesCol(orgId)
      .where('branchId', '==', branchId)
      .where('status', 'in', [...WORKING])
      .limit(BRANCH_STAFF_MAX)
      .get(),
    db.collection(`orgs/${orgId}/fieldDays`).where('date', '==', today).where('atBranchId', '==', branchId).limit(200).get(),
    db.collection(`orgs/${orgId}/attendance`).where('branchId', '==', branchId).where('date', '==', today).limit(BRANCH_STAFF_MAX).get(),
  ]);
  const visitors = visiting.docs.length ? await db.getAll(...visiting.docs.map((f) => employeesCol(orgId).doc(f.get('employeeId') as string))) : [];
  const people = [...own.docs, ...visitors].filter((e, i, all) => e.exists && WORKING.includes(e.get('status') as string) && all.findIndex((x) => x.id === e.id) === i);
  const names = kioskNames(people.map((e) => ({ id: e.id, fullName: (e.get('fullName') as string) ?? '' })));
  const inNow = new Map(days.docs.map((d) => [d.get('employeeId') as string, !!ms(d.get('checkIn')) && !ms(d.get('checkOut'))]));
  return people
    .map((e) => {
      const code = (e.get('cardCode') as string | null | undefined) ?? null;
      return {
        id: e.id,
        name: names.get(e.id) ?? '',
        photoUrl: (e.get('photoUrl') as string | null | undefined) ?? null,
        card: code ? rosterCardKey(kioskId, code) : null,
        in: inNow.get(e.id) ?? false,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Who a kiosk punch is for, and how they proved it. */
export type KioskProof = { employeeId: string; pin: string } | { card: string };

/** A card scan the kiosk sent with its own id: when it was made (worked out by scanTime) and what came with it. */
export interface ScanNote {
  scanId: string;
  /** The tablet's own time of the scan, as it sent it (kept as it was, for the record). */
  deviceAt: number;
  offline: boolean;
}

export interface KioskPunched extends PunchResult {
  name: string;
  photoUrl: string | null;
  /** The scan's record (for its photo and an early-leave reason), when the kiosk sent the scan with its own id. */
  scanDocId: string | null;
  /** The punch's attendance record. */
  recordId: string;
  replayed: boolean;
}

/** Whether a scan's signature is the kiosk's (constant time). */
export function signatureMatches(secret: string, kioskId: string, scanId: string, card: string, at: number, sig: string): boolean {
  const want = Buffer.from(
    createHmac('sha256', secret)
      .update(scanMessage(kioskId, scanId, card, at))
      .digest('base64url'),
  );
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

/**
 * A punch at a kiosk: in a transaction that checks the kiosk is still on (a key switched off meanwhile no longer
 * counts) and at its branch where the branch checks that (`where`, the kiosk's position), the person is at work and
 * listed here, and their PIN (a wrong one counts against the person and the kiosk, and is kept even though the punch
 * is refused). The kiosk does not choose in or out: StoryMaze does (`punchTarget` AUTO, which also takes a second tap
 * within two minutes as the same one, and may close yesterday's overnight shift, so yesterday's field day is read too).
 *
 * `now` is when it happened: the server's time, or, for a card scan sent once the internet was back, the time it was
 * scanned (`scan.offline`). A scan with its own id is recorded once (orgs/{o}/kioskScans/{kioskId}_{scanId}): sent
 * again, it answers as the first time. A late scan whose time is before a check-in or out already recorded that day is
 * refused (SCAN_OUT_OF_ORDER) rather than undo the day.
 */
export async function kioskPunch(orgId: string, kioskId: string, proof: KioskProof, now = Date.now(), where?: Position | null, scan?: ScanNote): Promise<KioskPunched> {
  const kioskRef = kiosksCol(orgId).doc(kioskId);
  const received = Date.now();
  let employeeId: string;
  if ('card' in proof) {
    if (!CARD_CODE.test(proof.card)) throw new AppError('CARD_UNKNOWN');
    const found = await employeesCol(orgId).where('cardCode', '==', proof.card).limit(1).get();
    if (found.empty) throw new AppError('CARD_UNKNOWN');
    employeeId = found.docs[0].id;
  } else {
    employeeId = proof.employeeId;
  }
  const today = businessDate(now);
  const yesterday = businessDate(now - 86_400_000);
  const wrongPins: Limit = { key: `kiosk-pin-wrong:${kioskId}`, max: KIOSK_WRONG_PINS_PER_HOUR };
  const scanRef = scan ? kioskScanRef(orgId, kioskId, scan.scanId) : null;
  const outcome = await db.runTransaction(async (tx) => {
    const [kiosk, employee, fieldToday, fieldYesterday, pin, done] = await tx.getAll(
      kioskRef,
      employeesCol(orgId).doc(employeeId),
      fieldDayRef(orgId, employeeId, today),
      fieldDayRef(orgId, employeeId, yesterday),
      pinRef(orgId, employeeId),
      scanRef ?? kioskRef,
    );
    if (!kiosk.exists || kiosk.get('status') !== 'ACTIVE') throw kioskOff();
    // Sent again (its answer was lost, or the kiosk's queue sent it twice): the first answer, nothing written again.
    if (scanRef && done.exists) {
      const refused = done.get('refused') as { reason: string; words: string } | null | undefined;
      if (refused) throw new AppError(isReason(refused.reason) ? refused.reason : 'SCAN_TOO_OLD', refused.words);
      return { punched: { ...(done.get('result') as KioskPunched), replayed: true }, refused: null, filled: [] as Limit[] };
    }
    const branchId = kiosk.get('branchId') as string;
    const fieldDays: Record<string, FieldDayNote | null> = { [today]: fieldDayOf(fieldToday), [yesterday]: fieldDayOf(fieldYesterday) };
    // Listed here on the day the punch is for: their own branch, or a field day at this branch.
    const hereOn = (day: string) => employee.exists && (employee.get('branchId') === branchId || (fieldDays[day]?.kind === 'BRANCH' && fieldDays[day]?.branchId === branchId));
    const notHere = () => ('card' in proof ? new AppError('CARD_UNKNOWN') : errors.notFound('Person'));
    if (!(hereOn(today) || hereOn(yesterday)) || !WORKING.includes(employee.get('status') as string)) throw notHere();
    const at = await kioskAtBranch(tx, orgId, await tx.get(db.doc(`orgs/${orgId}/branches/${branchId}`)), where, 'PUNCH');
    if ('pin' in proof) {
      const tally = await readLimits(tx, [wrongPins], now);
      if (!pin.exists) throw new AppError('NO_PIN');
      const lockedUntil = ms(pin.get('lockedUntil'));
      if ((lockedUntil && lockedUntil > now) || tally.full) throw new AppError('PIN_LOCKED');
      const a = Buffer.from((pin.get('digest') as string) ?? '');
      const b = Buffer.from(pinDigest(orgId, employeeId, proof.pin));
      if (!(a.length === b.length && timingSafeEqual(a, b))) {
        const failures = ((pin.get('failures') as number | undefined) ?? 0) + 1;
        const locks = failures >= PIN_TRIES;
        tx.update(pin.ref, { failures: locks ? 0 : failures, lockedUntil: locks ? Timestamp.fromMillis(now + PIN_LOCK_MS) : (pin.get('lockedUntil') ?? null), lastWrongAt: Timestamp.fromMillis(now) });
        const filled = tally.count();
        return {
          punched: null,
          refused: locks ? new AppError('PIN_LOCKED') : new AppError('PIN_WRONG', `That PIN isn't right. ${PIN_TRIES - failures} ${PIN_TRIES - failures === 1 ? 'try' : 'tries'} left.`),
          filled,
        };
      }
    }
    // The person's own branch decides whether attendance is on for them.
    // A kiosk is no person: a module tried as Upcoming by a Super Admin stays closed to it (null caller).
    await requireModuleAt(orgId, 'attendance', (employee.get('branchId') as string | null) ?? null, null);
    ensureWorking(employee);
    // A scan kept offline that is older than a check-in or out already recorded on its day is refused before anything
    // decides in or out from it (it would be taken as a second tap, or close the day before it began).
    if (scan?.offline) {
      const sameDay = await tx.get(recordRef(orgId, employee.id, businessDate(now)));
      if (Math.max(ms(sameDay.get('checkIn')) ?? 0, ms(sameDay.get('checkOut')) ?? 0) > now) throw new AppError('SCAN_OUT_OF_ORDER');
    }
    const target = await punchTarget(tx, orgId, employee, 'AUTO', now);
    if (!hereOn(target.day)) throw notHere();
    const latest = Math.max(ms(target.current.get('checkIn')) ?? 0, ms(target.current.get('checkOut')) ?? 0);
    if (scan?.offline && latest > now) throw new AppError('SCAN_OUT_OF_ORDER');
    if ('pin' in proof && ((pin.get('failures') as number | undefined) ?? 0) > 0) tx.update(pin.ref, { failures: 0 });
    const result = writePunch(tx, orgId, employee, target, now, {
      source: 'KIOSK',
      place: { how: 'KIOSK', branchId, kioskId, ...(at ?? {}), ...(scanRef ? { scanId: scanRef.id } : {}), ...(scan?.offline ? { offline: true as const } : {}) },
      fieldDay: fieldDays[target.day] ?? null,
      audit: { actorUid: `kiosk:${kioskId}`, actorEmail: null },
    });
    tx.update(kioskRef, { lastSeenAt: Timestamp.fromMillis(received), lastPunchAt: Timestamp.fromMillis(Math.max(now, ms(kiosk.get('lastPunchAt')) ?? 0)), quietAlertAt: null });
    const names = kioskNames([{ id: employee.id, fullName: (employee.get('fullName') as string) ?? '' }]);
    const punched: KioskPunched = {
      ...result,
      name: names.get(employee.id) ?? '',
      photoUrl: (employee.get('photoUrl') as string | null | undefined) ?? null,
      scanDocId: scanRef?.id ?? null,
      recordId: target.current.ref.id,
      replayed: false,
    };
    if (scanRef && scan) {
      tx.create(scanRef, {
        orgId,
        kioskId,
        branchId,
        employeeId: employee.id,
        recordId: target.current.ref.id,
        date: result.date,
        punch: result.punch,
        at: Timestamp.fromMillis(now),
        deviceAt: scan.deviceAt,
        receivedAt: Timestamp.fromMillis(received),
        offline: scan.offline,
        earlyExit: result.punch === 'OUT' && result.earlyExit,
        reason: null,
        photo: null,
        photoUntil: null,
        result: punched,
      });
    }
    return { punched, refused: null, filled: [] as Limit[] };
  });
  if (outcome.refused) {
    noteFilled(outcome.filled);
    throw outcome.refused;
  }
  return outcome.punched!;
}

/**
 * The reason someone gave on the kiosk for leaving before their shift ended, for the check-out that scan made: kept
 * on the day's attendance record (the Day tab shows it) within 15 minutes of the scan. Given twice, the last one counts.
 */
export async function giveEarlyReason(orgId: string, kioskId: string, scanId: string, reason: { code: EarlyReason; note: string | null }, now = Date.now()) {
  const ref = kioskScanRef(orgId, kioskId, scanId);
  await db.runTransaction(async (tx) => {
    const [kiosk, scan] = await tx.getAll(kiosksCol(orgId).doc(kioskId), ref);
    if (!kiosk.exists || kiosk.get('status') !== 'ACTIVE') throw kioskOff();
    if (!scan.exists) throw errors.notFound('Scan');
    const receivedAt = ms(scan.get('receivedAt')) ?? 0;
    if (scan.get('punch') !== 'OUT' || scan.get('earlyExit') !== true || now - receivedAt > REASON_MS) throw new AppError('REASON_NOT_NEEDED');
    const record = await tx.get(recordRef(orgId, scan.get('employeeId') as string, scan.get('date') as string));
    tx.update(ref, { reason: reason.code });
    if (record.exists) tx.update(record.ref, { earlyReason: { ...reason, at: Timestamp.fromMillis(now), scanId: ref.id } });
    recordAudit(tx, { actorUid: `kiosk:${kioskId}`, actorEmail: null }, orgId, {
      action: 'attendance.earlyReason',
      entityType: 'employee',
      entityId: scan.get('employeeId') as string,
      branchId: scan.get('branchId') as string,
      after: { date: scan.get('date') as string, reason: reason.code, ...(reason.note ? { note: reason.note } : {}) },
    });
  });
}

/**
 * Keeps the photo a kiosk took at a scan (after the scan is recorded; never inside its transaction): saved under the
 * scan, named on the scan's record with the day it is deleted (40 days on), and marked on the day's attendance record.
 * A photo that can't be saved is logged and the scan stays without one.
 */
export async function keepScanPhoto(orgId: string, punched: KioskPunched, jpeg: Buffer, now = Date.now()): Promise<boolean> {
  if (!punched.scanDocId || punched.replayed) return false;
  try {
    const path = filePath('kioskScanPhoto', { orgId, scanId: punched.scanDocId, file: 'photo.jpg' });
    await saveFile(path, jpeg, { contentType: 'image/jpeg', metadata: { cacheControl: 'private, max-age=0' } });
    const until = Timestamp.fromMillis(now + SCAN_PHOTO_DAYS * 86_400_000);
    const batch = db.batch();
    batch.update(kioskScanRef(orgId, ...splitScanDocId(punched.scanDocId)), { photo: { path, bucket: bucket().name }, photoUntil: until });
    batch.update(db.doc(`orgs/${orgId}/attendance/${punched.recordId}`), { [punched.punch === 'IN' ? 'inPhoto' : 'outPhoto']: punched.scanDocId });
    await batch.commit();
    return true;
  } catch (e) {
    logger.warn('kiosk: could not keep a scan photo', { orgId, scanId: punched.scanDocId, error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

/** A scan record's id back into the kiosk's id and the scan's: a scan's own id never has an underscore (SCAN_ID). */
function splitScanDocId(docId: string): [string, string] {
  const i = docId.lastIndexOf('_');
  return [docId.slice(0, i), docId.slice(i + 1)];
}

/** Photos past their 40 days: the file deleted, the scan's and the day's mention of it cleared. Resolves to how many. */
export async function sweepScanPhotos(orgId: string, now = Date.now(), max = 300): Promise<number> {
  const old = await db.collection(`orgs/${orgId}/kioskScans`).where('photoUntil', '<=', Timestamp.fromMillis(now)).limit(max).get();
  let swept = 0;
  for (const scan of old.docs) {
    const photo = scan.get('photo') as { path: string; bucket: string } | null;
    try {
      if (photo) await bucket().file(photo.path).delete({ ignoreNotFound: true });
      const batch = db.batch();
      batch.update(scan.ref, { photo: null, photoUntil: FieldValue.delete(), photoDeletedAt: Timestamp.fromMillis(now) });
      const record = db.doc(`orgs/${orgId}/attendance/${scan.get('recordId') as string}`);
      if ((await record.get()).exists) batch.update(record, { [scan.get('punch') === 'IN' ? 'inPhoto' : 'outPhoto']: FieldValue.delete() });
      await batch.commit();
      swept++;
    } catch (e) {
      logger.error('kiosk: could not delete an old scan photo', { orgId, scanId: scan.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return swept;
}

/** Whether a scan's secret-signed text is the kiosk's: the kiosk's secret opened from its record. */
export function scanSigned(kiosk: FirebaseFirestore.DocumentSnapshot, scanId: string, card: string, at: number, sig: string): boolean {
  const secret = kioskSecret(kiosk);
  return !!secret && signatureMatches(secret, kiosk.id, scanId, card, at, sig);
}

// ---------------------------------------------------------------- calls from a kiosk, and scans refused for good

/** A kiosk's last-seen time is written at most this often (to the minute is enough to tell its gaps). */
export const SEEN_EVERY_MS = 60_000;

const gapsOf = (kiosk: FirebaseFirestore.DocumentSnapshot): Gap[] =>
  ((kiosk.get('gaps') as { from: Timestamp; to: Timestamp }[] | undefined) ?? []).map((g) => ({ from: g.from.toMillis(), to: g.to.toMillis() }));

/**
 * Notes that the kiosk called at `now` (its key checked): its last-seen time, any quiet alert cleared, and, after a
 * silence longer than GAP_MS, the gap (kioskRules.ts `gapsAfterCall`). Resolves to the kiosk's gaps, for the offline
 * scan this call may carry. Written at most once a minute; a failure to write is logged and the call goes on.
 */
export async function noteContact(kiosk: FirebaseFirestore.DocumentSnapshot, now = Date.now()): Promise<Gap[]> {
  const seen = ms(kiosk.get('lastSeenAt')) ?? ms(kiosk.get('pairedAt'));
  if (seen !== null && now - seen <= SEEN_EVERY_MS && now >= seen && !kiosk.get('quietAlertAt')) return gapsOf(kiosk);
  try {
    return await db.runTransaction(async (tx) => {
      const fresh = await tx.get(kiosk.ref);
      if (fresh.get('status') !== 'ACTIVE') return gapsOf(fresh);
      const last = ms(fresh.get('lastSeenAt')) ?? ms(fresh.get('pairedAt'));
      const gaps = gapsAfterCall(gapsOf(fresh), last, now);
      tx.update(fresh.ref, {
        lastSeenAt: Timestamp.fromMillis(Math.max(now, last ?? 0)),
        quietAlertAt: null,
        gaps: gaps.map((g) => ({ from: Timestamp.fromMillis(g.from), to: Timestamp.fromMillis(g.to) })),
      });
      return gaps;
    });
  } catch (e) {
    logger.warn('kiosk: could not note it was seen', { kioskId: kiosk.id, error: e instanceof Error ? e.message : String(e) });
    return gapsOf(kiosk);
  }
}

/** A scan from the kiosk's queue that StoryMaze refused for good (signed, so it is the kiosk's own). */
export interface RefusedScan {
  scanId: string;
  /** Its card code, as read from the card. */
  card: string | null;
  /** When it was made: the server's time worked out from the tablet's, or the tablet's own when that failed. */
  at: number;
  deviceAt: number;
  reason: string;
  words: string;
}

const clock = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/**
 * A scan the kiosk kept offline (it answered "checked in" or "checked out" at the time) that StoryMaze refused for
 * good: noted under the scan's id (sent again, it is refused the same way, and noted once), counted on the kiosk (the
 * Devices page says so), and those who look after the branch's kiosks are told, so the day can be put right by hand.
 * After the commit; a failure is logged and the refusal still reaches the kiosk.
 */
export async function noteRefusedScan(orgId: string, kiosk: FirebaseFirestore.DocumentSnapshot, scan: RefusedScan, now = Date.now()): Promise<void> {
  const branchId = kiosk.get('branchId') as string;
  const ref = kioskScanRef(orgId, kiosk.id, scan.scanId);
  try {
    const person = scan.card && CARD_CODE.test(scan.card) ? (await employeesCol(orgId).where('cardCode', '==', scan.card).limit(1).get()).docs[0] : undefined;
    const noted = await db.runTransaction(async (tx) => {
      const [done, fresh] = await tx.getAll(ref, kiosk.ref);
      if (done.exists || !fresh.exists) return false;
      tx.create(ref, {
        orgId,
        kioskId: kiosk.id,
        branchId,
        employeeId: person?.id ?? null,
        recordId: null,
        date: businessDate(scan.at),
        punch: null,
        at: Timestamp.fromMillis(scan.at),
        deviceAt: scan.deviceAt,
        receivedAt: Timestamp.fromMillis(now),
        offline: true,
        earlyExit: false,
        reason: null,
        photo: null,
        photoUntil: null,
        refused: { reason: scan.reason, words: scan.words },
      });
      tx.update(fresh.ref, { refusedScans: FieldValue.increment(1), lastRefusedAt: Timestamp.fromMillis(now) });
      return true;
    });
    if (!noted) return;
    const who = person ? ((person.get('fullName') as string | undefined) ?? 'Someone') : 'A card this kiosk does not know';
    const name = (kiosk.get('name') as string | undefined) ?? 'A kiosk';
    await notifyNew(
      (await holdersAt(orgId, branchId, 'kiosks.manage')).map((uid) => ({
        uid,
        notice: {
          orgId,
          kind: 'kiosk.scanRefused' as const,
          title: `Scan not recorded: ${who}`,
          body: `${who} scanned at ${name} on ${clock.format(new Date(scan.at))} while it had no internet. StoryMaze could not record it: ${scan.words} Put the day right on Attendance if it needs it.`,
          link: LINKS.attendance,
          key: `kiosk-refused:${ref.id}`,
          branchId,
        },
      })),
    );
  } catch (e) {
    logger.error('kiosk: could not note a refused scan', { orgId, kioskId: kiosk.id, scanId: scan.scanId, error: e instanceof Error ? e.message : String(e) });
  }
}
