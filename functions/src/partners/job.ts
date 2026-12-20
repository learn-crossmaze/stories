import { logger } from 'firebase-functions';
import { FieldValue } from 'firebase-admin/firestore';

import { recordAudit } from '../core/audit.js';
import { db } from '../core/firebase.js';
import { jobGate } from '../core/modules.js';
import { holdersAt, holdersInOrg, LINKS, notifyNew } from '../core/notify.js';
import { type Partner, partnersCol } from '../core/partners.js';
import { dateKeyIST } from '../core/time.js';
import { partnerMachine } from '../machines/partners.js';

// The partners' morning job (docs/PARTNERS.md §4): reminders before a tie-up's renewal date, and the lapse of one whose
// date has passed unrenewed. Idempotent: each reminder is marked on the partner (`remindedFor`) and its notice keyed by
// the partner and the date, so a second run in a day tells nobody twice.

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Those who manage the partner: at its branch, or across the organization for one with every branch. */
const managers = (orgId: string, p: Pick<Partner, 'branchId'>) => (p.branchId ? holdersAt(orgId, p.branchId, 'partners.manage') : holdersInOrg(orgId, 'partners.manage'));

/** One organization's partners. Resolves to how many were reminded and how many lapsed. */
export async function sweepPartners(orgId: string, gate: (orgId: string, branchId?: string | null) => Promise<boolean>, now = new Date()) {
  const today = dateKeyIST(now);
  const snap = await partnersCol(orgId).where('status', '==', 'ACTIVE').limit(1000).get();
  let reminded = 0;
  let lapsed = 0;
  for (const doc of snap.docs) {
    const p = doc.data() as Partner;
    if (!(await gate(orgId, p.branchId))) continue;
    const link = `${LINKS.partners}/${doc.id}`;
    if (p.renewalDate < today) {
      // Lapsed: re-read in the transaction, so a renewal made meanwhile wins.
      const done = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(doc.ref);
        const f = fresh.data() as Partner | undefined;
        if (!f || f.status !== 'ACTIVE' || f.renewalDate >= today) return false;
        tx.update(doc.ref, { status: partnerMachine.assert(f.status, 'LAPSED', { action: 'partner.lapse' }), lapsedOn: today, updatedAt: FieldValue.serverTimestamp() });
        recordAudit(tx, { actorUid: 'system' }, orgId, {
          action: 'partner.lapse',
          entityType: 'partner',
          entityId: doc.id,
          branchId: f.branchId,
          before: { status: 'ACTIVE', renewalDate: f.renewalDate },
          after: { status: 'LAPSED' },
        });
        return true;
      });
      if (!done) continue;
      lapsed += 1;
      const holders = await managers(orgId, p);
      await notifyNew(
        holders.map((uid) => ({
          uid,
          notice: {
            orgId,
            kind: 'partner.lapsed' as const,
            title: `${p.name}: tie-up lapsed`,
            body: `It was due for renewal on ${p.renewalDate}. Its members pay normal prices from their next plan until it is renewed.`,
            link,
            key: `partner:${doc.id}:lapsed:${p.renewalDate}`,
            branchId: p.branchId,
          },
        })),
      );
      continue;
    }
    // Reminders: from `remindDays` before the date, once for each renewal date.
    if (addDays(today, p.remindDays) < p.renewalDate || p.remindedFor === p.renewalDate) continue;
    const marked = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      if (fresh.get('status') !== 'ACTIVE' || fresh.get('renewalDate') !== p.renewalDate || fresh.get('remindedFor') === p.renewalDate) return false;
      tx.update(doc.ref, { remindedFor: p.renewalDate });
      return true;
    });
    if (!marked) continue;
    reminded += 1;
    const holders = await managers(orgId, p);
    await notifyNew(
      holders.map((uid) => ({
        uid,
        notice: {
          orgId,
          kind: 'partner.renewalDue' as const,
          title: `${p.name}: renewal due on ${p.renewalDate}`,
          body: `${p.memberCount ?? 0} member${p.memberCount === 1 ? '' : 's'} linked. Renew the tie-up before then, or it lapses and its members pay normal prices from their next plan.`,
          link,
          key: `partner:${doc.id}:due:${p.renewalDate}`,
          branchId: p.branchId,
        },
      })),
    );
  }
  return { reminded, lapsed };
}

/** The morning job: every active organization, each on its own (one failing leaves the others). */
export async function runPartnersJob(now = new Date()) {
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const gate = jobGate('partners');
  for (const org of orgs.docs) {
    await sweepPartners(org.id, gate, now).catch((e: unknown) => logger.error('partners job failed', { orgId: org.id, error: e instanceof Error ? e.message : String(e) }));
  }
}
