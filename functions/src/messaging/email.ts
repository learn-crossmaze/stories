import { FieldValue, Timestamp, type DocumentSnapshot, type Transaction, type WriteBatch } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { brandingOf } from '../core/branding.js';
import { openVars, registerChannel, sealVars, type QueuedMessage } from '../core/channels.js';
import { db } from '../core/firebase.js';
import { jobGate, readModules, stateAt } from '../core/modules.js';
import { holdersInOrg, LINKS, notifyNew } from '../core/notify.js';
import { emailVariables, notifyEvent } from '../core/notifyRegistry.js';
import { channelWanted, readNotifySettings } from '../core/notifySettings.js';
import { Outbox } from '../core/outbox.js';
import { cachedDoc } from '../core/readCache.js';
import { backoffMs } from '../core/retry.js';
import { readSecret } from '../core/secrets.js';
import { bucket } from '../core/storage.js';
import { dateKeyIST } from '../core/time.js';
import { emailMachine } from '../machines/messaging.js';
import { type EmailAttachment, EMAIL_HOSTS, EMAIL_NO_ANSWER, EmailError, emailProvider, type EmailHost, type EmailProvider } from './emailProvider.js';
import { MEMBER_AREA_URL, renderEmail, STAFF_APP_URL } from './emailRender.js';

/**
 * Email (docs/EMAIL.md): the events of the notification registry that have an email are queued in
 * orgs/{orgId}/emailOutbox, in the same transaction as the change they report (or by a job), and sent after the
 * commit by `sendQueuedEmail`, with the same claims, retries, dead letter and failure alert as WhatsApp
 * (core/outbox.ts). Nothing is queued for an event the organization (and branch) hasn't switched on for email, and
 * nothing is sent until a Super Admin has set email up (Master control → Email) and the Email module is On.
 */

// ------------------------------------------------------------------ the platform's sender (Master control → Email)

/**
 * The one sender of every organization's email, set by a Super Admin: platform/email (nobody reads it through the
 * rules). The API key is sealed (core/secrets.ts) and never returned to a browser.
 */
export const emailSettingsRef = () => db.doc('platform/email');

export interface EmailSettings {
  enabled: boolean;
  /** The sender's name when an email is not from an organization (the test email). */
  fromName: string | null;
  /** A verified address of the ZeptoMail Mail Agent, e.g. notifications@storymaze.in. */
  fromAddress: string | null;
  host: EmailHost;
}

export function emailSettingsOf(snap: DocumentSnapshot): EmailSettings {
  const host = snap.get('host') as unknown;
  return {
    enabled: snap.get('enabled') === true,
    fromName: (snap.get('fromName') as string | undefined) || null,
    fromAddress: (snap.get('fromAddress') as string | undefined) || null,
    host: (EMAIL_HOSTS as readonly unknown[]).includes(host) ? (host as EmailHost) : 'api.zeptomail.in',
  };
}

export interface EmailSender {
  settings: EmailSettings & { fromAddress: string };
  provider: EmailProvider;
}

/** The sender, when email is set up (an address and a key) and, unless `evenIfOff`, switched on; else null. */
export async function loadEmailSender(evenIfOff = false): Promise<EmailSender | null> {
  const snap = await emailSettingsRef().get();
  if (!snap.exists) return null;
  const settings = emailSettingsOf(snap);
  if ((!settings.enabled && !evenIfOff) || !settings.fromAddress) return null;
  const apiKey = readSecret(snap, 'apiKey');
  if (!apiKey) return null;
  return { settings: { ...settings, fromAddress: settings.fromAddress }, provider: emailProvider(apiKey, settings.host) };
}

/**
 * Whether email is set up and switched on (an address and an API key saved), from the settings document alone: the
 * key is not opened. The second sign-in step (platform/secondStep.ts) is asked for exactly when this holds, so a key
 * that no longer opens makes the code's email fail; it never switches the step off.
 */
export function emailSetUp(snap: DocumentSnapshot): boolean {
  if (!snap.exists) return false;
  const settings = emailSettingsOf(snap);
  const key: unknown = snap.get('apiKey');
  return settings.enabled && !!settings.fromAddress && typeof key === 'string' && key.length > 0;
}

// ------------------------------------------------------------------ queueing

export const emailCol = (orgId: string) => db.collection(`orgs/${orgId}/emailOutbox`);

/** Values as text; missing ones are left out (Firestore rejects `undefined`). */
const textValues = (vars: Record<string, unknown> | undefined) =>
  Object.fromEntries(
    Object.entries(vars ?? {})
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, String(v)]),
  );

/**
 * Queues an email in the caller's transaction or batch (writes only), so it goes out exactly when the change it
 * reports commits; false when nothing was written: the event has no email, or the organization (or branch) hasn't
 * switched it on (core/notifySettings.ts, read at most a minute ago). Where this instance hasn't read the settings
 * (or couldn't), it is queued and the sender decides, so a wanted email is never lost. Whether the event is on,
 * email is set up and the Email module is On is checked again when it is sent: an email that can't go out then is
 * deleted.
 */
export function queueEmail(writer: Transaction | WriteBatch, m: QueuedMessage): boolean {
  if (!channelWanted(m.orgId, m.branchId, m.event, 'email')) return false;
  const ref = m.id ? emailCol(m.orgId).doc(m.id) : emailCol(m.orgId).doc();
  (writer as Transaction).create(ref, {
    branchId: m.branchId,
    event: m.event,
    memberId: m.memberId ?? null,
    uid: m.uid ?? null,
    to: m.to ?? null,
    attachment: m.attachment ?? null,
    vars: textValues(m.vars),
    ...(m.secretVars ? { secretVars: sealVars(m.secretVars, ref) } : {}),
    ref: m.ref ?? null,
    status: emailMachine.start('QUEUED'),
    at: FieldValue.serverTimestamp(),
    expireAt: Timestamp.fromMillis(Date.now() + 90 * 86_400_000),
  });
  return true;
}

registerChannel('email', { ref: (orgId, id) => emailCol(orgId).doc(id), queue: queueEmail });

// ------------------------------------------------------------------ sending

/** Tries an email gets in all (the first, then four more), over about six hours: as WhatsApp. */
export const MAX_EMAIL_ATTEMPTS = 5;
export const emailRetryDelayMs = (attempts: number) => backoffMs(attempts, 15 * 60_000, 3 * 3_600_000, 3);

export const emailOutbox = new Outbox({ name: 'email', collection: 'emailOutbox', machine: emailMachine, maxAttempts: MAX_EMAIL_ATTEMPTS, retryDelayMs: emailRetryDelayMs });

const first = (name: string) => name.split(/\s+/)[0] ?? name;
const validEmail = (v: unknown): v is string => typeof v === 'string' && z.email().safeParse(v.trim()).success;
/** An address as the log shows it: a•••@example.com. */
export const maskEmail = (address: string) => {
  const [user, domain] = address.split('@');
  return `${user.slice(0, 1)}•••@${domain}`;
};

/** Who an email goes to: the address and the names its wording can use. */
async function recipient(orgId: string, m: DocumentSnapshot): Promise<{ skip: string } | { to: string; name: string; vars: Record<string, string> }> {
  const memberId = m.get('memberId') as string | null;
  const uid = m.get('uid') as string | null;
  // Someone outside StoryMaze (a vendor): the address the email was queued with.
  const outside = m.get('to') as { email?: unknown; name?: unknown } | null | undefined;
  if (outside) {
    if (!validEmail(outside.email)) return { skip: 'No email address' };
    const name = typeof outside.name === 'string' && outside.name ? outside.name : outside.email.split('@')[0];
    return { to: outside.email.trim(), name, vars: {} };
  }
  if (memberId) {
    const member = await db.doc(`orgs/${orgId}/members/${memberId}`).get();
    if (!member.exists) return { skip: 'Member not found' };
    let to = member.get('email') as string | null | undefined;
    // A child without an email of their own: their guardian gets it.
    if (!validEmail(to) && member.get('guardian.memberId')) {
      const guardian = await db.doc(`orgs/${orgId}/members/${member.get('guardian.memberId')}`).get();
      to = guardian.get('email') as string | null | undefined;
    }
    if (!validEmail(to)) return { skip: 'No email address' };
    const name = member.get('fullName') as string;
    return { to: to.trim(), name, vars: { member_name: first(name), member_code: member.get('code') as string } };
  }
  if (uid) {
    const [user, emp] = await Promise.all([db.doc(`users/${uid}`).get(), db.collection(`orgs/${orgId}/employees`).where('uid', '==', uid).limit(1).get()]);
    const to = user.get('email') as string | null | undefined;
    if (!validEmail(to)) return { skip: 'No email address on the account' };
    const name = (emp.docs[0]?.get('fullName') as string | undefined) ?? (user.get('displayName') as string | undefined) ?? to.split('@')[0];
    return { to: to.trim(), name, vars: { employee_name: first(name), name } };
  }
  return { skip: 'No recipient' };
}

/**
 * The files an email was queued with, read from Cloud Storage. A file that is gone is an error on our side: the email
 * is tried again rather than sent without what it says is attached.
 */
async function attachmentsOf(m: DocumentSnapshot): Promise<EmailAttachment[]> {
  const a = m.get('attachment') as { path?: unknown; fileName?: unknown; contentType?: unknown } | null | undefined;
  if (!a || typeof a.path !== 'string') return [];
  const [bytes] = await bucket().file(a.path).download();
  return [
    { name: typeof a.fileName === 'string' ? a.fileName : 'attachment.pdf', contentType: typeof a.contentType === 'string' ? a.contentType : 'application/pdf', content: bytes.toString('base64') },
  ];
}

/**
 * Sends one queued email (safe to run more than once: only a QUEUED email that is due is sent, and claiming it counts
 * the try). One that can no longer go out (email not set up or switched off, the Email module not On where it is
 * about, the event off for email) is deleted; one without an address is kept as SKIPPED. The organization's choices
 * and module switches are read afresh, not from a copy that may be a minute old, and only reads that worked delete an
 * email: one that fails is an error on our side, tried again. A failure
 * that may pass (the provider couldn't be reached, asked us to slow down or failed on its side, or an error on our
 * side) queues it again, up to MAX_EMAIL_ATTEMPTS tries, for the maintenance job (`reapEmailOutbox`); a refusal that
 * won't change, or a send that got no answer after it went, is FAILED at once (the dead letter). Every outcome is
 * saved against the status stored then (core/outbox.ts). `now` is the time a retry must be due by (tests pass a later
 * one).
 */
export async function deliverEmail(orgId: string, outboxId: string, now = Date.now()) {
  const ref = emailCol(orgId).doc(outboxId);
  const claimed = await emailOutbox.claim(ref, now);
  if (claimed === 'NOT_QUEUED' || claimed === 'NOT_DUE') return claimed;
  const { message, attempts } = claimed;
  const eventKey = message.get('event') as string;
  const branchId = (message.get('branchId') as string | null) ?? null;
  let sent = false;
  try {
    const event = notifyEvent(eventKey);
    const [sender, modules, settings] = await Promise.all([loadEmailSender(), readModules(orgId), readNotifySettings(orgId)]);
    const moduleState = stateAt(modules, 'email', branchId);
    if (!event?.channels.email || !sender || moduleState !== 'ON' || !settings.channel(event, 'email', branchId).value) {
      await ref.delete();
      return 'DROPPED';
    }
    const who = await recipient(orgId, message);
    if ('skip' in who) {
      await emailOutbox.settle(ref, 'SKIPPED', { error: who.skip, nextAttemptAt: FieldValue.delete() });
      return 'SKIPPED';
    }
    // The email's look and signature only: a copy from the last few seconds will do (core/readCache.ts).
    const [org, branch] = await Promise.all([cachedDoc(db.doc(`orgs/${orgId}`)), branchId ? cachedDoc(db.doc(`orgs/${orgId}/branches/${branchId}`)) : Promise.resolve(null)]);
    const branding = brandingOf(org);
    const orgName = (org.get('name') as string | undefined) ?? 'StoryMaze';
    const branchName = (branch?.get('name') as string | undefined) ?? null;
    const branchEmail = branch?.get('contact.email') as string | undefined;
    const stored = (message.get('vars') as Record<string, string> | undefined) ?? {};
    // Sealed values (a joining link, D144) are opened only here, and its own link is the button's.
    const secret = openVars(message);
    // A staff notice's link is a page of the console; every other staff email opens the console, a member's their account.
    const link = secret.link ?? (event.audience === 'STAFF' ? `${STAFF_APP_URL}${stored.link?.startsWith('/') ? stored.link : ''}` : event.audience === 'MEMBER' ? MEMBER_AREA_URL : '');
    const values: Record<string, string> = {
      organization_name: orgName,
      branch_name: branchName ?? '',
      ...who.vars,
      ...stored,
      ...secret,
      link,
    };
    const known = emailVariables(event).map((v) => v.key);
    const wording = settings.emailWording(event)!;
    const rendered = renderEmail({
      subject: wording.subject,
      body: wording.body,
      values: Object.fromEntries(Object.entries(values).filter(([k]) => known.includes(k))),
      brand: { orgName, color: branding.color, logoUrl: branding.logoUrl, branchName, replyTo: validEmail(branchEmail) ? branchEmail : null },
      // A vendor has nothing to open in StoryMaze: the order is attached.
      button: event.audience === 'VENDOR' ? null : { label: secret.link ? 'Open the link' : event.audience === 'STAFF' ? 'Open in StoryMaze' : 'Open your account', url: link },
    });
    const shown = { toMasked: maskEmail(who.to), recipientName: who.name, subject: rendered.subject };
    const attachments = await attachmentsOf(message);
    let messageId: string | null;
    try {
      ({ messageId } = await sender.provider.send({
        to: who.to,
        toName: who.name,
        fromAddress: sender.settings.fromAddress,
        // The organization's name as the sender: members know their library, not StoryMaze.
        fromName: branding.shortName ?? orgName,
        replyTo: validEmail(branchEmail) ? branchEmail : null,
        ...rendered,
        ...(attachments.length ? { attachments } : {}),
      }));
    } catch (e) {
      if (!(e instanceof EmailError)) throw e;
      const retry = e.worthRetrying;
      logger.warn('email: the provider refused an email', { orgId, outboxId, event: eventKey, code: e.code, status: e.status, attempts, retry });
      const why = e.code === EMAIL_NO_ANSWER ? "The email service didn't answer in time. It was not sent again, in case the email went out." : e.message;
      return await emailOutbox.failedTry(ref, attempts, why, retry, shown);
    }
    sent = true;
    await emailOutbox.settle(ref, 'SENT', { messageId, ...shown, sentAt: FieldValue.serverTimestamp(), error: null, nextAttemptAt: FieldValue.delete() });
    return 'SENT';
  } catch (e) {
    logger.error('email: sending failed', { orgId, outboxId, event: eventKey, attempts, error: e instanceof Error ? e.message : String(e) });
    // The provider took it: never send it again, whatever failed after that.
    if (sent) await emailOutbox.settle(ref, 'SENT', { sentAt: FieldValue.serverTimestamp(), error: null }).catch(() => undefined);
    else await emailOutbox.failedTry(ref, attempts, 'Could not send (an error on our side).', true).catch(() => undefined);
    throw e;
  }
}

/** Run by the maintenance job: emails whose trigger never ran or whose retry is due, and sends interrupted (core/outbox.ts `reap`). */
export const reapEmailOutbox = (now = Date.now()) => emailOutbox.reap(deliverEmail, now);

/** Emails that failed in an organization within a day before those who manage its settings are told. */
export const EMAIL_FAILING_AT = 5;

/**
 * Run by the maintenance job: when EMAIL_FAILING_AT or more of an organization's emails failed in the last 24 hours
 * (after their retries), tells those who manage its settings (`config.manage`), in the app, at most once a day (the
 * notice is keyed by organization and day). Never by email: that may be what is failing. Not where the Email module
 * is not On for the organization.
 */
export async function alertEmailFailures(now = Date.now()) {
  const orgs = await emailOutbox.failuresByGroup(
    now,
    (_d, orgId) => ({ orgId }),
    (g) => g.orgId,
  );
  const day = dateKeyIST(new Date(now));
  const on = jobGate('email');
  let alerts = 0;
  for (const o of orgs) {
    if (o.count < EMAIL_FAILING_AT || !(await on(o.orgId, null))) continue;
    const holders = await holdersInOrg(o.orgId, 'config.manage');
    const written = await notifyNew(
      holders.map((uid) => ({
        uid,
        notice: {
          orgId: o.orgId,
          kind: 'email.failing',
          title: `${o.count} emails could not be sent today`,
          body: `The latest: ${o.latest.error.slice(0, 200)} Recent emails under Settings → Master Control → Notifications has each one.`,
          link: LINKS.notifications,
          key: `email.failing:${o.orgId}:${day}`,
          whatsapp: false,
        },
      })),
    );
    if (written) {
      alerts += 1;
      logger.warn('email: failures piling up, settings managers told', { orgId: o.orgId, failed: o.count, told: written });
    }
  }
  return { alerts };
}
