import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import type { Request } from 'firebase-functions/v2/https';

import { safeEqual } from '../core/crypto.js';
import { holdersAt, LINKS, notifyNew } from '../core/notify.js';
import { backoffMs, transientStatus } from '../core/retry.js';
import { AppError, type Reason } from '../core/errors.js';
import { db, REGION } from '../core/firebase.js';
import { jobGate, moduleStateAt } from '../core/modules.js';
import { SEALING_KEY } from '../core/secrets.js';
import { sweep } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import { whatsAppMachine } from '../machines/messaging.js';
import { eventFor, placeholders } from './events.js';
import { loadConnection, MetaError, NO_ANSWER, outboxCol, queueWhatsApp, sendTemplate, switchboardRef, templateOf, templateRef, verifyMetaSignature, waNumber } from './whatsapp.js';

const dateFmt = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });
export const dateIN = (d: Date) => dateFmt.format(d);
const first = (name: string) => name.split(/\s+/)[0] ?? name;
const mask = (n: string) => `+${n.slice(0, 2)} ••••• ${n.slice(-4)}`;

/** Who a queued message goes to: phone (WhatsApp format) and the names the template can use. */
async function recipient(orgId: string, m: FirebaseFirestore.DocumentSnapshot) {
  const memberId = m.get('memberId') as string | null;
  const uid = m.get('uid') as string | null;
  if (memberId) {
    const member = await db.doc(`orgs/${orgId}/members/${memberId}`).get();
    if (!member.exists) return { skip: 'Member not found' };
    if (member.get('whatsappOptOut')) return { skip: 'The member asked not to get WhatsApp messages' };
    let phone = member.get('phone') as string | null;
    // Children have no phone of their own: their guardian gets the message.
    if (!phone && member.get('guardian.memberId')) {
      const guardian = await db.doc(`orgs/${orgId}/members/${member.get('guardian.memberId')}`).get();
      if (guardian.get('whatsappOptOut')) return { skip: 'The guardian asked not to get WhatsApp messages' };
      phone = (guardian.get('phone') as string | null) ?? null;
    }
    const to = waNumber(phone);
    if (!to) return { skip: 'No mobile number' };
    const name = member.get('fullName') as string;
    const vars: Record<string, string> = { member_name: first(name), member_code: member.get('code') as string };
    return { to, name, vars };
  }
  if (uid) {
    const emp = await db.collection(`orgs/${orgId}/employees`).where('uid', '==', uid).limit(1).get();
    const e = emp.docs[0];
    const to = waNumber(e?.get('phone') as string | undefined);
    if (!e || !to) return { skip: 'No mobile number on the employee record' };
    const name = e.get('fullName') as string;
    const vars: Record<string, string> = { employee_name: first(name) };
    return { to, name, vars };
  }
  return { skip: 'No recipient' };
}

/**
 * The branch whose WhatsApp number sends a staff notice: the employee's own
 * branch, or (head-office staff) the first branch that sends staff notices.
 */
async function staffBranch(orgId: string, uid: string | null, event: string): Promise<string | null> {
  if (!uid) return null;
  const emp = await db.collection(`orgs/${orgId}/employees`).where('uid', '==', uid).limit(1).get();
  const own = (emp.docs[0]?.get('branchId') as string | null | undefined) ?? null;
  if (own) return own;
  const board = (await switchboardRef(orgId).get()).get('branches') as Record<string, string[]> | undefined;
  return Object.entries(board ?? {}).find(([, events]) => events.includes(event))?.[0] ?? null;
}

/** The branch can't send this event at all (WhatsApp not set up, switched off, or the event is off): nothing to keep. */
const NOT_SENDABLE = new Set<Reason>(['WHATSAPP_NOT_CONFIGURED', 'WHATSAPP_DISABLED', 'NOT_FOUND']);

/** Tries a message gets in all (the first, then four more), over about six hours. */
export const MAX_SEND_ATTEMPTS = 5;
/** The wait after a failed try: 15 minutes, then 45, 2¼ hours and 3 hours (the maintenance job runs every 15 minutes). */
export const retryDelayMs = (attempts: number) => backoffMs(attempts, 15 * 60_000, 3 * 3_600_000, 3);

/** Meta's error codes for "too many messages, slow down" and "temporarily unavailable", whatever the HTTP status. */
const META_TRY_LATER = new Set([2, 4, 80007, 130429, 131016, 131056]);

/**
 * Whether Meta may take the message if asked again: it couldn't be reached, timed out on its side (408), asked us to
 * slow down, or failed on its side. Any other refusal (a bad token, a template that isn't approved, a number not on
 * WhatsApp) stays the same however often it is sent, so the message fails at once. So does a send that got no answer
 * after it went (`NO_ANSWER`: our timeout, a broken connection): Meta may have sent it, and a second try would send
 * it twice.
 */
export const worthRetrying = (e: MetaError) => e.code !== NO_ANSWER && (transientStatus(e.status) || META_TRY_LATER.has(Number(e.code)));

const timeFmt = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/**
 * Saves a send try's outcome, checked against the status stored now (machines/messaging.ts), not the claim the try
 * started from: only a message still SENDING moves on. One the 15-minute reaper has meanwhile closed as FAILED is
 * refused (INVALID_TRANSITION) and left as it is, so a late try never queues it again or marks it sent.
 */
function settle(ref: FirebaseFirestore.DocumentReference, to: 'QUEUED' | 'SENT' | 'SKIPPED' | 'FAILED', fields: Record<string, unknown>) {
  return db.runTransaction(async (tx) => {
    const m = await tx.get(ref);
    tx.update(ref, { ...fields, status: whatsAppMachine.assert(m.get('status'), to) });
  });
}

/**
 * A try that failed: queued again for later while tries are left and the failure may pass, else FAILED (the dead
 * letter, kept with the reason for the message log and counted by `alertFailures`).
 */
async function failedTry(ref: FirebaseFirestore.DocumentReference, attempts: number, why: string, retry: boolean, extra: Record<string, unknown> = {}) {
  // Meta's own messages don't always end in a full stop; ours follow them.
  const reason = /[.!?]$/.test(why.trim()) ? why.trim() : `${why.trim()}.`;
  if (retry && attempts < MAX_SEND_ATTEMPTS) {
    const next = Date.now() + retryDelayMs(attempts);
    await settle(ref, 'QUEUED', {
      ...extra,
      nextAttemptAt: Timestamp.fromMillis(next),
      error: `${reason} Trying again at ${timeFmt.format(next)} (try ${attempts + 1} of ${MAX_SEND_ATTEMPTS}).`,
    });
    return 'RETRY' as const;
  }
  await settle(ref, 'FAILED', {
    ...extra,
    nextAttemptAt: FieldValue.delete(),
    error: retry ? `${reason} Gave up after ${attempts} tries.` : reason,
    failedAt: FieldValue.serverTimestamp(),
  });
  return 'FAILED' as const;
}

/**
 * Sends one queued message (safe to run more than once: only a QUEUED message
 * that is due is sent, and claiming it counts the try). Messages for a branch
 * without WhatsApp, where the WhatsApp module isn't On (Master control →
 * Modules), or an event it has switched off, are deleted; anything
 * that can't go out is kept as SKIPPED or FAILED with the reason, for the
 * branch's message log. A try that fails in a way that may pass (Meta couldn't
 * be reached, asked us to slow down or failed on its side, or an error on our
 * side before Meta was asked) is queued again with `nextAttemptAt`, up to
 * MAX_SEND_ATTEMPTS tries; the maintenance job sends it then (`reapOutbox`).
 * A send that got no answer after it went (our timeout) is FAILED, not tried
 * again: Meta may have sent it, so a retry could send it twice.
 * A message is never left SENDING: an unexpected error marks it for a retry
 * (or SENT once Meta took it) and is rethrown for the logs. Each outcome is
 * saved against the status stored then (`settle`): a message the maintenance
 * job closed as FAILED meanwhile stays failed, and the late try throws
 * INVALID_TRANSITION. `now` is the time a retry must be due by (tests pass a
 * later one).
 */
export async function deliver(orgId: string, outboxId: string, now = Date.now()) {
  const ref = outboxCol(orgId).doc(outboxId);
  const claimed = await db.runTransaction(async (tx) => {
    const m = await tx.get(ref);
    if (!m.exists || m.get('status') !== 'QUEUED') return null;
    const next = m.get('nextAttemptAt') as Timestamp | undefined;
    if (next && next.toMillis() > now) return 'NOT_DUE' as const;
    const attempts = ((m.get('attempts') as number | undefined) ?? 0) + 1;
    tx.update(ref, { status: whatsAppMachine.assert(m.get('status'), 'SENDING'), attemptAt: FieldValue.serverTimestamp(), attempts });
    return { m, attempts };
  });
  if (!claimed) return 'NOT_QUEUED';
  if (claimed === 'NOT_DUE') return 'NOT_DUE';
  const { m: message, attempts } = claimed;
  const event = message.get('event') as string;
  let sent = false;
  try {
    if (!eventFor(event)) {
      await ref.delete();
      return 'DROPPED';
    }
    const branchId = (message.get('branchId') as string | null) ?? (await staffBranch(orgId, message.get('uid') as string | null, event));
    let conn;
    try {
      if (!branchId) throw new AppError('NOT_FOUND', 'No branch');
      if ((await moduleStateAt(orgId, 'whatsapp', branchId)) !== 'ON') throw new AppError('WHATSAPP_DISABLED');
      conn = await loadConnection(orgId, branchId);
    } catch (e) {
      if (!(e instanceof AppError && NOT_SENDABLE.has(e.reason))) throw e;
      // WhatsApp is not set up (or is off) for this branch: nothing to send or keep.
      await ref.delete();
      return 'DROPPED';
    }
    const template = templateOf(await templateRef(orgId, branchId, event).get(), event, conn.settings.language);
    if (!template.enabled) {
      await ref.delete();
      return 'DROPPED';
    }
    const who = await recipient(orgId, message);
    if ('skip' in who) {
      await settle(ref, 'SKIPPED', { error: who.skip, nextAttemptAt: FieldValue.delete() });
      return 'SKIPPED';
    }
    const values: Record<string, string> = {
      branch_name: (conn.branch.get('name') as string) ?? '',
      ...who.vars,
      ...((message.get('vars') as Record<string, string>) ?? {}),
    };
    const params = placeholders(template.body).map((k) => values[k] ?? '');
    const shown = { toMasked: mask(who.to), recipientName: who.name, templateName: template.name };
    let wamid: string | null;
    try {
      wamid = await sendTemplate(conn, who.to, template, params);
    } catch (e) {
      if (!(e instanceof MetaError)) throw e;
      const retry = worthRetrying(e);
      logger.warn('whatsapp: Meta refused a message', { orgId, outboxId, event, metaCode: e.code, status: e.status, attempts, retry });
      const why = e.code === NO_ANSWER ? "WhatsApp (Meta) didn't answer in time. It was not sent again, in case the message went out." : e.message;
      return await failedTry(ref, attempts, why, retry, shown);
    }
    sent = true;
    await settle(ref, 'SENT', { wamid, ...shown, sentAt: FieldValue.serverTimestamp(), error: null, nextAttemptAt: FieldValue.delete() });
    return 'SENT';
  } catch (e) {
    logger.error('whatsapp: sending failed', { orgId, outboxId, event, attempts, error: e instanceof Error ? e.message : String(e) });
    // Meta took it: never send it again, whatever failed after that.
    if (sent) await settle(ref, 'SENT', { sentAt: FieldValue.serverTimestamp(), error: null }).catch(() => undefined);
    else await failedTry(ref, attempts, 'Could not send (an error on our side).', true).catch(() => undefined);
    throw e;
  }
}

/** A message waits this long for its trigger before the maintenance job sends it. */
const QUEUED_GRACE_MS = 10 * 60_000;
/** A send interrupted for this long is marked failed (not resent: it may have gone out). */
const SENDING_GRACE_MS = 15 * 60_000;

/**
 * Run by the maintenance job: sends messages whose trigger never ran (still QUEUED after 10 minutes) and messages
 * whose retry is due (QUEUED with `nextAttemptAt` passed; `deliver` leaves one not yet due alone), and closes sends
 * that were interrupted (SENDING after 15 minutes) as FAILED rather than risk a duplicate.
 */
export async function reapOutbox(now = Date.now()) {
  const queued = await sweep(
    'whatsapp.reapQueued',
    db.collectionGroup('whatsappOutbox').where('status', '==', 'QUEUED').where('at', '<=', Timestamp.fromMillis(now - QUEUED_GRACE_MS)),
    async (doc) => {
      // A retry not yet due: skip it here, without a transaction.
      if (((doc.get('nextAttemptAt') as Timestamp | undefined)?.toMillis() ?? 0) > now) return false;
      return !['NOT_QUEUED', 'NOT_DUE'].includes(await deliver(doc.ref.parent.parent!.id, doc.id, now));
    },
    { concurrency: 4, budgetMs: 120_000 },
  );
  const stuck = await sweep(
    'whatsapp.reapSending',
    db.collectionGroup('whatsappOutbox').where('status', '==', 'SENDING').where('attemptAt', '<=', Timestamp.fromMillis(now - SENDING_GRACE_MS)),
    (doc) =>
      db.runTransaction(async (tx) => {
        const m = await tx.get(doc.ref);
        if (m.get('status') !== 'SENDING') return false;
        tx.update(doc.ref, { status: whatsAppMachine.assert(m.get('status'), 'FAILED'), error: 'Sending was interrupted. It was not retried, in case the message went out.', failedAt: FieldValue.serverTimestamp() });
        return true;
      }),
    { budgetMs: 60_000 },
  );
  return { resent: queued.changed, closed: stuck.changed };
}

/** Messages that failed at a branch within a day before its WhatsApp managers are told. */
export const FAILING_AT = 5;

/**
 * Run by the maintenance job: when FAILING_AT or more of a branch's messages failed in the last 24 hours (after their
 * retries, or reported failed by Meta's webhook), tells those who manage WhatsApp at the branch, in the app, at most
 * once a day (the notice is keyed by branch and day). Not on WhatsApp: that may be what is failing. Staff notices
 * carry no branch and appear in no branch's log, so they are not counted.
 */
export async function alertFailures(now = Date.now()) {
  const failed = await db
    .collectionGroup('whatsappOutbox')
    .where('status', '==', 'FAILED')
    .where('failedAt', '>=', Timestamp.fromMillis(now - 86_400_000))
    .select('branchId', 'error', 'failedAt')
    .limit(5000)
    .get();
  const branches = new Map<string, { orgId: string; branchId: string; count: number; latest: { at: number; error: string } }>();
  for (const d of failed.docs) {
    const branchId = d.get('branchId') as string | null;
    if (!branchId) continue;
    const orgId = d.ref.parent.parent!.id;
    const b = branches.get(`${orgId}/${branchId}`) ?? { orgId, branchId, count: 0, latest: { at: 0, error: '' } };
    b.count += 1;
    const at = (d.get('failedAt') as Timestamp | undefined)?.toMillis() ?? 0;
    if (at >= b.latest.at) b.latest = { at, error: String(d.get('error') ?? '') };
    branches.set(`${orgId}/${branchId}`, b);
  }
  const day = dateKeyIST(new Date(now));
  // Nobody is told about WhatsApp at a branch where the module isn't On (Master control → Modules).
  const on = jobGate('whatsapp');
  let alerts = 0;
  for (const b of branches.values()) {
    if (b.count < FAILING_AT || !(await on(b.orgId, b.branchId))) continue;
    const [holders, branch] = await Promise.all([holdersAt(b.orgId, b.branchId, 'messaging.manage'), db.doc(`orgs/${b.orgId}/branches/${b.branchId}`).get()]);
    const name = (branch.get('name') as string | undefined) ?? 'your branch';
    const written = await notifyNew(
      holders.map((uid) => ({
        uid,
        notice: {
          orgId: b.orgId,
          kind: 'whatsapp.failing',
          title: `${b.count} WhatsApp messages could not be sent at ${name} today`,
          body: `The latest: ${b.latest.error.slice(0, 200)} The message log under Settings → WhatsApp has each one.`,
          link: LINKS.whatsappLog,
          key: `whatsapp.failing:${b.branchId}:${day}`,
          whatsapp: false,
        },
      })),
    );
    if (written) {
      alerts += 1;
      logger.warn('whatsapp: failures piling up, managers told', { orgId: b.orgId, branchId: b.branchId, failed: b.count, told: written });
    }
  }
  return { alerts };
}

/** Sends each message as soon as it is queued (functions/src/index.ts deploys it); opens the branch's sealed token. */
export const sendQueued = onDocumentCreated({ document: 'orgs/{orgId}/whatsappOutbox/{id}', region: REGION, retry: false, secrets: [SEALING_KEY] }, async (e) => {
  await deliver(e.params.orgId, e.params.id);
});

// ------------------------------------------------------------------ webhook

/**
 * Meta's webhook for a branch (…/whatsappWebhook?o=<orgId>&b=<branchId>):
 * GET answers Meta's verification with the branch's verify token; POST
 * records delivery updates (delivered, read, failed) on the message log and
 * honours STOP replies by switching WhatsApp off for that number's members.
 * A POST must carry an X-Hub-Signature-256 made with the branch's app secret;
 * without a saved secret nothing is accepted (anyone could post a STOP or a status).
 */
export async function handleWebhook(req: Request, res: { status: (n: number) => { send: (b?: unknown) => void } }) {
  const orgId = String(req.query.o ?? '');
  const branchId = String(req.query.b ?? '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(orgId) || !/^[A-Za-z0-9_-]{1,64}$/.test(branchId)) return res.status(400).send('missing branch');
  let conn;
  try {
    conn = await loadConnection(orgId, branchId, { requireEnabled: false });
  } catch {
    return res.status(404).send('unknown branch');
  }
  if (req.method === 'GET') {
    const ok = req.query['hub.mode'] === 'subscribe' && safeEqual(String(req.query['hub.verify_token'] ?? ''), conn.verifyToken);
    return ok ? res.status(200).send(String(req.query['hub.challenge'] ?? '')) : res.status(403).send('bad verify token');
  }
  if (req.method !== 'POST') return res.status(405).send('GET or POST only');
  const signature = req.headers['x-hub-signature-256'];
  if (!conn.appSecret) {
    logger.warn('whatsapp webhook: refused, no app secret saved for this branch', { orgId, branchId });
    return res.status(401).send('no app secret');
  }
  if (!verifyMetaSignature(req.rawBody, Array.isArray(signature) ? signature[0] : signature, conn.appSecret)) {
    logger.warn('whatsapp webhook: bad signature', { orgId, branchId });
    return res.status(401).send('bad signature');
  }

  type Value = {
    event?: string;
    message_template_id?: number | string;
    message_template_name?: string;
    reason?: string | null; statuses?: { id: string; status: string; errors?: { title?: string; message?: string }[] }[]; messages?: { from: string; text?: { body?: string } }[] };
  let body: { entry?: { changes?: { field?: string; value?: Value }[] }[] };
  try {
    body = JSON.parse(req.rawBody.toString('utf8'));
  } catch {
    return res.status(400).send('bad json');
  }
  for (const change of body.entry?.flatMap((e) => e.changes ?? []) ?? []) {
    for (const s of change.value?.statuses ?? []) {
      const to = s.status.toUpperCase();
      if (!whatsAppMachine.has(to)) continue;
      const found = await outboxCol(orgId).where('wamid', '==', s.id).limit(1).get();
      const doc = found.docs[0];
      if (!doc) continue;
      // Only the moves declared for Meta's reports (machines/messaging.ts), checked against the status stored when the
      // report is saved: Meta sends "delivered" and "read" as separate calls that can run at once, late, twice or out
      // of order, and one that would take the message back (or isn't a status the log keeps) is skipped. A message
      // read stays read.
      await db.runTransaction(async (tx) => {
        const from = (await tx.get(doc.ref)).get('status') as string;
        if (!whatsAppMachine.canMoveBy(from, to, 'report')) return;
        tx.update(doc.ref, {
          status: whatsAppMachine.assert(from, to),
          [`${s.status}At`]: FieldValue.serverTimestamp(),
          ...(s.status === 'failed' ? { error: s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? 'Delivery failed' } : {}),
        });
      });
    }
    // Meta's review of a template (field "message_template_status_update"): update every branch using it.
    if (change.field === 'message_template_status_update' && change.value?.message_template_id) {
      await applyTemplateStatus(orgId, String(change.value.message_template_id), change.value.event ?? '', change.value.reason ?? null);
    }
    for (const msg of change.value?.messages ?? []) {
      if ((msg.text?.body ?? '').trim().toUpperCase() !== 'STOP') continue;
      const members = await db.collection(`orgs/${orgId}/members`).where('phone', '==', `+${msg.from}`).limit(10).get();
      await Promise.all(members.docs.map((d) => d.ref.update({ whatsappOptOut: true, updatedAt: FieldValue.serverTimestamp() })));
    }
  }
  return res.status(200).send('ok');
}

/** Records Meta's decision on a template (APPROVED, REJECTED, PAUSED…) on each branch template that uses it. */
async function applyTemplateStatus(orgId: string, metaId: string, event: string, reason: string | null) {
  if (!event) return;
  const branches = await db.collection(`orgs/${orgId}/branches`).select().get();
  for (const b of branches.docs) {
    const found = await b.ref.collection('whatsappTemplates').where('metaId', '==', metaId).get();
    await Promise.all(
      found.docs
        // Reworded since it was sent: the decision is on the old wording (as in whatsapp-syncTemplates).
        .filter((d) => d.get('status') !== 'NOT_SUBMITTED')
        .map((d) => d.ref.update({ status: event.toUpperCase(), reason: reason && reason !== 'NONE' ? reason : null, syncedAt: FieldValue.serverTimestamp() })),
    );
  }
}

// ------------------------------------------------------------------ renewal reminders

/** Days before a plan ends that the member is reminded (once each). */
export const REMINDER_DAYS = [7, 1];

/**
 * Queues renewal reminders for plans ending `days` days after the hour that
 * starts at `hour` (the hourly sweep passes its scheduled hour, so consecutive
 * runs cover back-to-back windows with no gap or overlap). Each reminder has a
 * fixed id per plan and threshold, so a re-run or overlapping run never sends
 * it twice. Plans already renewed (a pre-paid next term) are skipped.
 */
export async function queueRenewalReminders(hour = new Date()): Promise<number> {
  const start = Math.floor(hour.getTime() / 3_600_000) * 3_600_000;
  let queued = 0;
  for (const days of REMINDER_DAYS) {
    const from = Timestamp.fromMillis(start + days * 86_400_000);
    const to = Timestamp.fromMillis(from.toMillis() + 3_600_000);
    const due = db.collectionGroup('subscriptions').where('status', '==', 'ACTIVE').where('endAt', '>=', from).where('endAt', '<', to);
    const run = await sweep(`renewalReminders.${days}d`, due, async (s) => {
      const orgId = s.ref.parent.parent!.id;
      const member = await db.doc(`orgs/${orgId}/members/${s.get('memberId')}`).get();
      if (!member.exists || member.get('nextSubscriptionId') || member.get('activeSubscriptionId') !== s.id) return false;
      const batch = db.batch();
      const queuedNow = queueWhatsApp(batch, {
        id: `renewal_${s.id}_${days}d`,
        orgId,
        branchId: s.get('branchId') as string,
        event: 'renewal_reminder',
        memberId: s.get('memberId') as string,
        vars: { plan_name: s.get('planSnapshot.name') as string, valid_until: dateIN(s.get('endAt').toDate()), days_left: String(days) },
        ref: { subscriptionId: s.id },
      });
      if (!queuedNow) return false;
      try {
        await batch.commit();
        return true;
      } catch (e) {
        if ((e as { code?: unknown }).code === 6) return false; // ALREADY_EXISTS: reminded before
        throw e;
      }
    });
    queued += run.changed;
  }
  return queued;
}
