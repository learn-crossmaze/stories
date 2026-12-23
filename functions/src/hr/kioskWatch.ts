// The kiosks' job, every 15 minutes (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D140): a kiosk in use that
// has not been heard from for 15 minutes while it should be awake (the branch is open, by its hours and calendar) is
// quiet, and those who look after the branch's kiosks are told once, until it is heard from again. Photos taken at
// scans are deleted after 40 days, whatever the module switches say (a photo kept longer than promised is never right).
import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { ms } from './attendance.js';
import { businessDate } from './attendanceRules.js';
import { kioskSleep } from './kioskCalendar.js';
import type { SleepMode } from './kioskRules.js';
import { sweepScanPhotos } from './kioskScans.js';
import { kiosksCol, QUIET_MINUTES } from './kioskStore.js';

const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/**
 * One organization's quiet kiosks: each alerted once (`quietAlertAt`, cleared when the kiosk is heard from or moved).
 * A kiosk asleep (outside its branch's hours, a holiday) is not quiet; one set never to sleep is judged by the branch's
 * hours all the same, so nobody is woken at night. Resolves to how many were alerted.
 */
export async function alertQuietKiosks(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = Date.now()): Promise<number> {
  const active = await kiosksCol(orgId).where('status', '==', 'ACTIVE').get();
  const today = businessDate(now);
  let alerted = 0;
  for (const k of active.docs) {
    const seen = ms(k.get('lastSeenAt')) ?? ms(k.get('pairedAt')) ?? 0;
    if (k.get('quietAlertAt') || now - seen < QUIET_MINUTES * 60_000) continue;
    const branchId = k.get('branchId') as string;
    if (!(await gate(orgId, branchId))) continue;
    const branch = await db.doc(`orgs/${orgId}/branches/${branchId}`).get();
    if (!branch.exists || branch.get('status') !== 'ACTIVE') continue;
    // Its branch's hours decide, even for a kiosk set never to sleep: an alert is about opening hours.
    const sleep = await kioskSleep(orgId, branch, 'HOURS' satisfies SleepMode, now, today);
    // A branch without opening hours set says nothing about when it is open: no alerts there.
    if (sleep.asleep || !(branch.get('operatingHours') as unknown[] | undefined)?.length) continue;
    // Marked first: a notice sent twice is the same notice (its key), but a kiosk is never alerted again until heard from.
    const marked = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(k.ref);
      if (fresh.get('status') !== 'ACTIVE' || fresh.get('quietAlertAt') || (ms(fresh.get('lastSeenAt')) ?? 0) !== (ms(k.get('lastSeenAt')) ?? 0)) return false;
      tx.update(k.ref, { quietAlertAt: Timestamp.fromMillis(now) });
      return true;
    });
    if (!marked) continue;
    const name = k.get('name') as string;
    const since = seen ? clock.format(new Date(seen)) : null;
    await notifyNew(
      (await holdersAt(orgId, branchId, 'kiosks.manage')).map((uid) => ({
        uid,
        notice: {
          orgId,
          kind: 'kiosk.quiet' as const,
          title: `Kiosk quiet: ${name}`,
          body: `${(branch.get('name') as string | undefined) ?? 'The branch'}'s kiosk ${name} has not been heard from${since ? ` since ${since}` : ''}. Check it is on, plugged in and online.`,
          link: LINKS.devices,
          key: `kiosk-quiet:${k.id}:${seen}`,
          branchId,
        },
      })),
    );
    alerted++;
  }
  return alerted;
}

/**
 * Every 15 minutes: every organization, each on its own (one failing leaves the others). Quiet kiosks only for an
 * active one; old photos are deleted for every organization, suspended ones too.
 */
export async function runKioskWatch(now = Date.now()) {
  const orgs = await db.collection('orgs').select('status').get();
  const gate = jobGate('kiosk');
  let alerted = 0;
  let photos = 0;
  for (const org of orgs.docs) {
    if (org.get('status') === 'ACTIVE')
      alerted += await alertQuietKiosks(org.id, gate, now).catch((e: unknown) => {
        logger.error('kiosk watch failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) });
        return 0;
      });
    photos += await sweepScanPhotos(org.id, now).catch((e: unknown) => {
      logger.error('kiosk photo sweep failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) });
      return 0;
    });
  }
  return { alerted, photos };
}
