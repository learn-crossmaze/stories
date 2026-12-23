import { randomUUID } from 'node:crypto';

import { Timestamp, type DocumentReference } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import * as online from '../../src/billing/online.js';
import * as plans from '../../src/billing/plans.js';
import * as subs from '../../src/billing/subscriptions.js';
import { command } from '../../src/core/callable.js';
import { queueEvent } from '../../src/core/channels.js';
import { db } from '../../src/core/firebase.js';
import { forgetModules } from '../../src/core/modules.js';
import { noticeId, notifyNew, type Notice } from '../../src/core/notify.js';
import { cachedNotifyOrgs, clearNotifySettingsCache, primeNotifySettings } from '../../src/core/notifySettings.js';
import { id } from '../../src/core/schemas.js';
import { isSealed, readSecret } from '../../src/core/secrets.js';
import * as members from '../../src/members/members.js';
import { alertEmailFailures, deliverEmail, MAX_EMAIL_ATTEMPTS, reapEmailOutbox } from '../../src/messaging/email.js';
import { EmailError, logOnlyEmail } from '../../src/messaging/emailProvider.js';
import * as emailSettings from '../../src/messaging/emailSettings.js';
import * as notifications from '../../src/messaging/notifications.js';
import { queueRenewalReminders } from '../../src/messaging/outbox.js';
import { clearSwitchboardCache, queueWhatsApp } from '../../src/messaging/whatsapp.js';
import * as branches from '../../src/organization/branches.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import * as site from '../../src/site/admin.js';
import { address, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// Email and the notification registry (docs/EMAIL.md). The emulators never reach ZeptoMail: every email goes to the
// log-only provider, which keeps it in `logOnlyEmail.sent`. Synthetic data only.

let sa: TestUser, owner: TestUser, bm: TestUser, emp: TestUser;
let org: string, central: string, north: string, memberId: string;
const KEY = 'zm-send-mail-token-123';

const setUpEmail = (extra: Record<string, unknown> = {}, by = sa, requestId?: string) =>
  call<{ enabled: boolean; hasApiKey: boolean }>(emailSettings.saveSettings, by, { enabled: true, fromName: 'Stories', fromAddress: 'notifications@stories.test', apiKey: KEY, ...extra }, requestId);
const choose = (events: Record<string, Record<string, unknown>>, opts: { by?: TestUser; branchId?: string | null; requestId?: string } = {}) =>
  call<{ changed: string[] }>(notifications.set, opts.by ?? owner, { orgId: org, branchId: opts.branchId ?? null, events }, opts.requestId);
const outbox = async () => (await db.collection(`orgs/${org}/emailOutbox`).get()).docs;
const platformAudits = async (action: string) => (await db.collection('platformAuditLogs').where('action', '==', action).get()).docs.map((d) => d.data());

/** A command of the test's own that queues a member's payment receipt in its transaction, and then fails if asked. */
const receipt = command('test-emailReceipt', z.strictObject({ orgId: id, fail: z.boolean().default(false) }), async ({ actor, input }, tx) => {
  actor.recordDecision();
  await tx.get(db.doc(`orgs/${input.orgId}`));
  queueEvent(tx, {
    orgId: input.orgId,
    branchId: central,
    event: 'payment_receipt',
    memberId,
    vars: {
      paid_for: 'the Monthly <b>Two</b> plan (Monthly)',
      plan_name: 'Monthly <b>Two</b>',
      amount: '₹1,300',
      paid_on: '18 Dec 2026',
      payment_method: 'cash at the counter',
      payment_id: 'pay_1',
      receipt_number: 'CEN-R2627-00001',
      valid_until: '17 Jan 2027',
    },
  });
  if (input.fail) throw new Error('the change failed after queueing');
  return { ok: true };
});

beforeEach(async () => {
  await resetEmulators();
  clearNotifySettingsCache();
  clearSwitchboardCache();
  forgetModules();
  logOnlyEmail.reset();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, bm, emp] = await Promise.all(['owner', 'bm', 'emp'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact: { ...contact, email: 'central@stories.test' } })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: owner.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: bm.email, roles: ['BRANCH_OWNER'], branchIds: [central] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: emp.email, roles: ['LIBRARIAN'], branchIds: [central] });
  memberId = (
    await call<{ memberId: string }>(members.register, owner, {
      orgId: org,
      homeBranchId: central,
      fullName: 'Asha Rao',
      dob: '1990-05-01',
      phone: '9876500001',
      email: 'asha@example.com',
    })
  ).memberId;
});

describe('Master control → Email', () => {
  it('a Super Admin sets up the sender; the key is sealed, never returned, and kept when left blank; nobody else may', async () => {
    expect(await failure(setUpEmail({}, owner))).toBe('FORBIDDEN');
    expect(await failure(call(emailSettings.settings, owner, {}, null))).toBe('FORBIDDEN');
    expect(await failure(call(emailSettings.sendTest, owner, {}, null))).toBe('FORBIDDEN');
    // Off until it is set up: switching it on needs a key (a plain-words refusal at the field).
    expect(await failure(setUpEmail({ apiKey: '' }))).toBe('INVALID_INPUT');
    await expect(setUpEmail({ apiKey: '' })).rejects.toMatchObject({ message: expect.stringContaining('send-mail token') });

    const requestId = randomUUID();
    expect(await setUpEmail({}, sa, requestId)).toEqual({ enabled: true, hasApiKey: true });
    // A replay answers the same and changes nothing more.
    expect(await setUpEmail({}, sa, requestId)).toEqual({ enabled: true, hasApiKey: true });
    const stored = await db.doc('platform/email').get();
    expect(isSealed(stored.get('apiKey'))).toBe(true);
    expect(JSON.stringify(stored.data())).not.toContain(KEY);
    expect(readSecret(stored, 'apiKey')).toBe(KEY);
    const page = await call<Record<string, unknown>>(emailSettings.settings, sa, {}, null);
    expect(page).toMatchObject({ enabled: true, fromName: 'Stories', fromAddress: 'notifications@stories.test', host: 'api.zeptomail.in', hasApiKey: true, keyUnreadable: false, provider: 'log' });
    expect(JSON.stringify(page)).not.toContain(KEY);

    // Left blank, the saved key is kept; switched off, the settings stay.
    await setUpEmail({ apiKey: '', enabled: false, fromName: 'Stories Library' });
    expect(readSecret(await db.doc('platform/email').get(), 'apiKey')).toBe(KEY);
    // The platform's audit log has each change, never the key.
    const audits = await platformAudits('email.settings');
    expect(audits).toHaveLength(2);
    expect(audits.map((a) => a.after)).toEqual(
      expect.arrayContaining([
        { enabled: true, fromName: 'Stories', fromAddress: 'notifications@stories.test', host: 'api.zeptomail.in', keyChanged: true },
        { enabled: false, fromName: 'Stories Library', fromAddress: 'notifications@stories.test', host: 'api.zeptomail.in', keyChanged: false },
      ]),
    );
    expect(JSON.stringify(audits)).not.toContain(KEY);
  });

  it('Send test email: through the log-only provider here; refused in plain words when not set up or refused', async () => {
    expect(await failure(call(emailSettings.sendTest, sa, {}, null))).toBe('EMAIL_NOT_CONFIGURED');
    // Works before email is switched on, to try the settings first.
    await setUpEmail({ enabled: false });
    expect(await call(emailSettings.sendTest, sa, { to: 'me@example.com' }, null)).toMatchObject({ sentTo: 'me@example.com', provider: 'log' });
    expect(logOnlyEmail.sent).toHaveLength(1);
    expect(logOnlyEmail.sent[0]).toMatchObject({ to: 'me@example.com', fromAddress: 'notifications@stories.test', subject: 'Test email from Stories' });
    logOnlyEmail.failNext(new EmailError(401, 'TM_3201', 'The email service refused the API key.'));
    const refused = call(emailSettings.sendTest, sa, {}, null);
    expect(await failure(refused)).toBe('EMAIL_ERROR');
  });
});

describe('Master control → Notifications', () => {
  it('those who manage the organization’s settings switch channels and reword emails; others may not', async () => {
    expect(await failure(choose({ leave_decided: { email: true } }, { by: emp }))).toBe('FORBIDDEN');
    // A Branch Owner of one branch doesn't manage the organization's settings.
    expect(await failure(choose({ leave_decided: { email: true } }, { by: bm }))).toBe('FORBIDDEN');
    expect(await failure(call(notifications.overview, bm, { orgId: org }, null))).toBe('FORBIDDEN');

    const requestId = randomUUID();
    const words = { email: true, subject: 'Leave update: {{title}}', body: 'Hello {{employee_name}},\n\n{{title}}.\n\n{{organization_name}}' };
    expect(await choose({ leave_decided: words, books_issued: { whatsapp: false } }, { requestId })).toEqual({ changed: ['leave_decided', 'books_issued'] });
    expect(await choose({ leave_decided: words, books_issued: { whatsapp: false } }, { requestId })).toEqual({ changed: ['leave_decided', 'books_issued'] });
    // The same again (another request) changes nothing and records nothing.
    expect(await choose({ books_issued: { whatsapp: false } })).toEqual({ changed: [] });

    const page = await call<{
      events: { key: string; channels: Record<string, unknown>; org: Record<string, unknown>; email: { subject: string } | null }[];
      email: { ready: boolean; module: string };
    }>(notifications.overview, owner, { orgId: org }, null);
    const leave = page.events.find((e) => e.key === 'leave_decided')!;
    expect(leave.channels).toEqual({ inApp: { standard: true, required: false }, whatsapp: { standard: true, required: false }, email: { standard: false, required: false } });
    expect(leave.org).toEqual(words);
    expect(leave.email?.subject).toBe('Leave update: {{title}}');
    // The shared WhatsApp staff template is not a notification of its own.
    expect(page.events.some((e) => e.key === 'staff_alert')).toBe(false);
    expect(page.email).toEqual({ ready: false, module: 'ON' });

    const [entry] = await expectDetailsApart(org, 'config.notifications', null);
    expect(entry).toMatchObject({ actorUid: owner.uid, branchId: null, before: { leave_decided: {}, books_issued: {} }, after: { leave_decided: words, books_issued: { whatsapp: false } } });
    expect((await db.collection(`orgs/${org}/auditLogs`).where('action', '==', 'config.notifications').get()).size).toBe(1);

    // null goes back to the standard wording.
    await choose({ leave_decided: { subject: null, body: null } });
    expect((await db.doc(`orgs/${org}/config/notifications`).get()).get('events.leave_decided')).toEqual({ email: true });
  });

  it('refuses in plain words what an event can’t do', async () => {
    const refused = async (events: Record<string, Record<string, unknown>>, branchId: string | null = null) => {
      const p = choose(events, { branchId });
      await expect(p).rejects.toMatchObject({ details: { reason: 'INVALID_INPUT' } });
      return p.catch((e: Error) => e.message);
    };
    expect(await refused({ books_issued: { email: true } })).toContain("isn't sent by email");
    expect(await refused({ whatsapp_failing: { inApp: false } })).toContain('always shown in the app');
    expect(await refused({ leave_decided: { subject: 'Hello {{member_code}}' } })).toContain('{{member_code}}');
    expect(await refused({ leave_decided: { body: '' } })).toContain('Write the email');
    expect(await refused({ leave_decided: { subject: 'Hi' } }, central)).toContain("organisation's");
    expect(await refused({})).toContain('Choose what to change');
    expect(await failure(choose({ nope: { email: true } }))).toBe('INVALID_INPUT');
    expect((await db.doc(`orgs/${org}/config/notifications`).get()).exists).toBe(false);
  });

  it('a branch keeps its own switches; null goes back to the organization’s; an archived branch can’t change', async () => {
    await choose({ payslip_ready: { email: true } });
    await choose({ payslip_ready: { email: false, whatsapp: false } }, { branchId: central });
    const stored = await db.doc(`orgs/${org}/config/notifications`).get();
    expect(stored.get('events.payslip_ready')).toEqual({ email: true });
    expect(stored.get(`branches.${central}.payslip_ready`)).toEqual({ email: false, whatsapp: false });
    expect(stored.get(`branches.${north}`)).toBeUndefined();
    const [entry] = await expectDetailsApart(org, 'config.notifications.branch', null);
    expect(entry).toMatchObject({ branchId: central, before: { payslip_ready: {} }, after: { payslip_ready: { email: false, whatsapp: false } } });

    // A payslip notice at Central follows Central; at North, the organization.
    const notice = (branchId: string, key: string): Notice => ({ orgId: org, kind: 'payslip.published', title: 'Your payslip for November 2026 is ready', link: '/me/payslips', key, branchId });
    await notifyNew([
      { uid: emp.uid, notice: notice(central, 'r1') },
      { uid: owner.uid, notice: notice(north, 'r1') },
    ]);
    expect((await outbox()).map((d) => d.id)).toEqual([`staff_${noticeId('r1', owner.uid, 'payslip.published')}`]);

    await choose({ payslip_ready: { email: null, whatsapp: null } }, { branchId: central });
    expect((await db.doc(`orgs/${org}/config/notifications`).get()).get(`branches.${central}.payslip_ready`)).toEqual({});

    await call(branches.archive, sa, { orgId: org, branchId: north, reason: 'Closed for good' });
    expect(await failure(choose({ payslip_ready: { email: true } }, { branchId: north }))).toBe('BRANCH_ARCHIVED');
  });

  it('two people changing different notifications at once both keep their change', async () => {
    await Promise.all([choose({ leave_decided: { email: true } }), choose({ books_returned: { whatsapp: false } }, { by: sa })]);
    const stored = await db.doc(`orgs/${org}/config/notifications`).get();
    expect([stored.get('events.leave_decided'), stored.get('events.books_returned')]).toEqual([{ email: true }, { whatsapp: false }]);
  });
});

describe('sending email', () => {
  it('nothing is queued or sent while email is off: by default, without the platform set up, or with the module off', async () => {
    // By default every email is off: nothing is even queued.
    await call(receipt, owner, { orgId: org });
    expect(await outbox()).toHaveLength(0);

    await choose({ payment_receipt: { email: true } });
    await call(receipt, owner, { orgId: org });
    const [queued] = await outbox();
    // Email not set up by a Super Admin: deleted, not sent.
    expect(await deliverEmail(org, queued.id)).toBe('DROPPED');
    expect(await outbox()).toHaveLength(0);

    // Set up, but the Email module is off for the organization.
    await setUpEmail();
    await call(modules.set, sa, { orgId: org, branchId: null, states: { email: 'OFF' } });
    await call(receipt, owner, { orgId: org });
    expect(await deliverEmail(org, (await outbox())[0].id)).toBe('DROPPED');
    // Switched off by a Super Admin after it was queued.
    await call(modules.set, sa, { orgId: org, branchId: null, states: { email: 'ON' } });
    await call(receipt, owner, { orgId: org });
    await setUpEmail({ enabled: false, apiKey: '' });
    expect(await deliverEmail(org, (await outbox())[0].id)).toBe('DROPPED');
    expect(logOnlyEmail.sent).toEqual([]);
  });

  it('is queued in the change’s transaction and sent only after it commits; a change that fails queues nothing', async () => {
    await setUpEmail();
    await choose({ payment_receipt: { email: true } });
    await expect(call(receipt, owner, { orgId: org, fail: true })).rejects.toThrow();
    expect(await outbox()).toHaveLength(0);

    await call(receipt, owner, { orgId: org });
    const [queued] = await outbox();
    // Committed and queued; nothing is sent until the sender runs (its trigger, after the commit).
    expect(queued.data()).toMatchObject({ status: 'QUEUED', event: 'payment_receipt', memberId, branchId: central });
    expect(logOnlyEmail.sent).toEqual([]);
    expect(await deliverEmail(org, queued.id)).toBe('SENT');
    // A second run (a duplicate trigger) sends nothing more.
    expect(await deliverEmail(org, queued.id)).toBe('NOT_QUEUED');
    expect(logOnlyEmail.sent).toHaveLength(1);
    const sent = logOnlyEmail.sent[0];
    // From the organization, to the member, replies to the branch; values escaped in the HTML.
    expect(sent).toMatchObject({ to: 'asha@example.com', toName: 'Asha Rao', fromAddress: 'notifications@stories.test', fromName: 'Stories Corporate', replyTo: 'central@stories.test' });
    // 2026-12-19: the receipt's subject names its receipt number (the receipt goes with it as a PDF); what was paid for is in the text.
    expect(sent.subject).toBe('Payment received: ₹1,300 (receipt CEN-R2627-00001)');
    expect(sent.html).toContain('Monthly &lt;b&gt;Two&lt;/b&gt;');
    expect(sent.html).not.toContain('<b>Two</b>');
    expect(sent.text).toContain('Hello Asha,');
    expect(sent.text).toContain('Stories Corporate · Central');
    expect((await db.doc(`orgs/${org}/emailOutbox/${queued.id}`).get()).data()).toMatchObject({ status: 'SENT', toMasked: 'a•••@example.com', attempts: 1 });
    const log = await call<{ emails: { status: string; to: string }[] }>(notifications.emailLog, owner, { orgId: org }, null);
    expect(log.emails).toMatchObject([{ status: 'SENT', to: 'a•••@example.com' }]);
    expect(await failure(call(notifications.emailLog, bm, { orgId: org }, null))).toBe('FORBIDDEN');
  });

  it('a member without an email is skipped; the organization’s wording and brand are used', async () => {
    await setUpEmail();
    await db.doc(`orgs/${org}`).update({ branding: { shortName: 'Stories', color: '#ffff00', logoUrl: 'https://example.test/logo.png', logoPath: null } });
    await choose({ payment_receipt: { email: true, subject: 'Thank you, {{member_name}}', body: 'We got {{amount}}.\nSee you soon at {{branch_name}}.' } });
    await call(receipt, owner, { orgId: org });
    expect(await deliverEmail(org, (await outbox())[0].id)).toBe('SENT');
    const sent = logOnlyEmail.sent[0];
    expect(sent).toMatchObject({ subject: 'Thank you, Asha', fromName: 'Stories' });
    expect(sent.html).toContain('src="https://example.test/logo.png"');
    // Yellow is hard to read under white text: StoryMaze's own colour is used instead.
    expect(sent.html).toContain('#b4502b');
    expect(sent.html).toContain('We got ₹1,300.<br>See you soon at Central.');

    await db.doc(`orgs/${org}/members/${memberId}`).update({ email: null });
    await call(receipt, owner, { orgId: org });
    const next = (await outbox()).find((d) => d.get('status') === 'QUEUED')!;
    expect(await deliverEmail(org, next.id)).toBe('SKIPPED');
    expect((await next.ref.get()).data()).toMatchObject({ status: 'SKIPPED', error: 'No email address' });
  });

  it('retries what may pass, gives up after its tries (the dead letter), fails a refusal at once, and alerts once a day', async () => {
    await setUpEmail();
    await choose({ payment_receipt: { email: true } });
    await call(receipt, owner, { orgId: org });
    const ref = (await outbox())[0].ref;
    const later = Date.now() + 24 * 3_600_000;
    for (let attempt = 1; attempt <= MAX_EMAIL_ATTEMPTS; attempt++) {
      logOnlyEmail.failNext(new EmailError(503, '503', 'The email service is busy.'));
      expect(await deliverEmail(org, ref.id, later)).toBe(attempt < MAX_EMAIL_ATTEMPTS ? 'RETRY' : 'FAILED');
      if (attempt === 1) {
        // Not due yet: left alone.
        expect(await deliverEmail(org, ref.id)).toBe('NOT_DUE');
        expect((await ref.get()).get('error')).toContain('Trying again at');
      }
    }
    expect((await ref.get()).data()).toMatchObject({ status: 'FAILED', attempts: MAX_EMAIL_ATTEMPTS, error: `The email service is busy. Gave up after ${MAX_EMAIL_ATTEMPTS} tries.` });

    // A refusal that won't change, and a send that got no answer (it may have gone), fail at once.
    for (const e of [new EmailError(422, 'TM_4001', 'The sender address is not verified.'), new EmailError(0, 'NO_ANSWER', 'No answer.')]) {
      await call(receipt, owner, { orgId: org });
      const q = (await outbox()).find((d) => d.get('status') === 'QUEUED')!;
      logOnlyEmail.failNext(e);
      expect(await deliverEmail(org, q.id)).toBe('FAILED');
    }
    // The maintenance job sends what its trigger missed.
    await call(receipt, owner, { orgId: org });
    const missed = (await outbox()).find((d) => d.get('status') === 'QUEUED')!;
    await missed.ref.update({ at: Timestamp.fromMillis(Date.now() - 11 * 60_000) });
    expect(await reapEmailOutbox()).toEqual({ resent: 1, closed: 0 });
    expect((await missed.ref.get()).get('status')).toBe('SENT');

    // Five failures in a day: those who manage the settings are told, in the app only, once a day.
    for (let i = 0; i < 2; i++) {
      await call(receipt, owner, { orgId: org });
      logOnlyEmail.failNext(new EmailError(400, 'TM_4001', 'Refused.'));
      await deliverEmail(org, (await outbox()).find((d) => d.get('status') === 'QUEUED')!.id);
    }
    expect(await alertEmailFailures()).toEqual({ alerts: 1 });
    expect(await alertEmailFailures()).toEqual({ alerts: 0 });
    const told = (await db.collection(`users/${owner.uid}/notifications`).get()).docs.map((d) => d.data());
    expect(told).toMatchObject([{ kind: 'email.failing', title: '5 emails could not be sent today', link: '/admin/settings/notifications' }]);
    // The Branch Owner of one branch doesn't manage the organization's settings: not told.
    expect((await db.collection(`users/${bm.uid}/notifications`).get()).size).toBe(0);
    expect((await db.collection(`orgs/${org}/whatsappOutbox`).where('event', '==', 'staff_alert').get()).size).toBe(0);
  });

  it('a staff notice goes by email where switched on, with a link to its page; in the app as before', async () => {
    await setUpEmail();
    const notice: Notice = { orgId: org, kind: 'leave.approved', title: 'Your leave was approved', body: '2–3 Jan · Casual leave', link: '/me/leave', key: 'req-1', branchId: central };
    const id = noticeId('req-1', emp.uid, 'leave.approved');
    // By default: in the app, no email.
    await notifyNew([{ uid: emp.uid, notice }]);
    expect((await db.doc(`users/${emp.uid}/notifications/${id}`).get()).exists).toBe(true);
    expect(await outbox()).toHaveLength(0);

    await choose({ leave_decided: { email: true } });
    // Run again: the notice in the app is there, its email is not yet: only the email is written.
    expect(await notifyNew([{ uid: emp.uid, notice }])).toBe(1);
    expect(await notifyNew([{ uid: emp.uid, notice }])).toBe(0);
    expect((await outbox()).map((d) => d.id)).toEqual([`staff_${id}`]);
    expect(await deliverEmail(org, `staff_${id}`)).toBe('SENT');
    expect(logOnlyEmail.sent[0]).toMatchObject({ to: emp.email, subject: 'Your leave was approved' });
    expect(logOnlyEmail.sent[0].text).toContain('https://app.storymaze.in/me/leave');

    // Switched off in the app: no notice there (the email still goes where it is on).
    await choose({ leave_decided: { inApp: false } });
    await notifyNew([{ uid: emp.uid, notice: { ...notice, key: 'req-2' } }]);
    expect((await db.doc(`users/${emp.uid}/notifications/${noticeId('req-2', emp.uid, 'leave.approved')}`).get()).exists).toBe(false);
    expect(await outbox()).toHaveLength(2);
  });

  it('WhatsApp follows the registry: switched off for the organization, nothing is queued; as before otherwise', async () => {
    await db.doc(`orgs/${org}/config/whatsapp`).set({ branches: { [central]: ['books_issued', 'staff_alert'] } });
    clearSwitchboardCache();
    // Outside a command nothing reads the settings first: read them as the command pipeline does.
    const issued = async () => {
      await primeNotifySettings(org);
      const batch = db.batch();
      const queued = queueWhatsApp(batch, { orgId: org, branchId: central, event: 'books_issued', memberId, vars: { book_titles: 'The Jungle Book' } });
      return batch.commit().then(() => queued);
    };
    expect(await issued()).toBe(true);
    await choose({ books_issued: { whatsapp: false } });
    expect(await issued()).toBe(false);
    // A branch may keep it on.
    await choose({ books_issued: { whatsapp: true } }, { branchId: central });
    expect(await issued()).toBe(true);
    // Staff notices' WhatsApp copies follow their own event.
    await choose({ letter_issued: { whatsapp: false } });
    await notifyNew([{ uid: emp.uid, notice: { orgId: org, kind: 'letter.issued', title: 'Your letter is ready', key: 'l1' } }]);
    await notifyNew([{ uid: emp.uid, notice: { orgId: org, kind: 'leave.rejected', title: 'Your leave was not approved', key: 'l1' } }]);
    const copies = (await db.collection(`orgs/${org}/whatsappOutbox`).where('event', '==', 'staff_alert').get()).docs.map((d) => d.get('ref.kind'));
    expect(copies).toEqual(['leave.rejected']);
  });

  it('a payment emails its receipt, and a renewal its new term, where switched on', async () => {
    await setUpEmail();
    await choose({ payment_receipt: { email: true }, plan_renewed: { email: true } });
    const planId = (
      await call<{ planId: string }>(plans.create, sa, {
        orgId: org,
        name: 'Monthly Two',
        options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
        depositMinor: 100000,
        maxSimultaneousBooks: 2,
        audiences: ['ADULTS'],
      })
    ).planId;
    const pay = async () => {
      const s = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, owner, { orgId: org, memberId, planId });
      await call(subs.recordOfflinePayment, owner, { orgId: org, subscriptionId: s.subscriptionId, method: 'OFFLINE_UPI', amountMinor: s.amountDue.totalMinor, reference: 'UPI-778' });
      return s.subscriptionId;
    };
    const first = await pay();
    expect((await outbox()).map((d) => d.get('event'))).toEqual(['payment_receipt']);
    // Renewal opens in the term's last days.
    await db.doc(`orgs/${org}/subscriptions/${first}`).update({ endAt: Timestamp.fromMillis(Date.now() + 5 * 86_400_000) });
    await pay();
    const events = (await outbox()).map((d) => d.get('event')).sort();
    expect(events).toEqual(['payment_receipt', 'payment_receipt', 'plan_renewed']);
    for (const d of await outbox()) expect(await deliverEmail(org, d.id)).toBe('SENT');
    const subjects = logOnlyEmail.sent.map((m) => m.subject).sort();
    // 2026-12-19: each receipt has its number from the branch's own series (per financial year), and the PDF goes with it.
    expect(subjects).toEqual([
      expect.stringMatching(/^Payment received: ₹1,300 \(receipt CEN-R\d{4}-00001\)$/),
      expect.stringMatching(/^Payment received: ₹300 \(receipt CEN-R\d{4}-00002\)$/),
      'Your Monthly Two plan is renewed',
    ]);
    const sentFirst = logOnlyEmail.sent.find((m) => m.subject.includes('₹1,300'))!;
    expect(sentFirst.text).toContain('UPI at the counter');
    expect(sentFirst.text).toContain('the Monthly Two plan (Monthly), valid until');
    expect(sentFirst.attachments).toMatchObject([{ name: expect.stringMatching(/^Receipt-CEN-R\d{4}-00001\.pdf$/), contentType: 'application/pdf' }]);
    expect(Buffer.from(sentFirst.attachments![0].content, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('the renewal reminder goes by email too where switched on, once per plan and day', async () => {
    await choose({ renewal_reminder: { email: true } });
    // The branch sends it on WhatsApp too.
    await db.doc(`orgs/${org}/config/whatsapp`).set({ branches: { [central]: ['renewal_reminder'] } });
    clearSwitchboardCache();
    const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    const subRef = db.doc(`orgs/${org}/subscriptions/sub_r`);
    await subRef.set({ status: 'ACTIVE', memberId, branchId: central, planSnapshot: { name: 'Monthly Two' }, endAt: Timestamp.fromMillis(hour.getTime() + 7 * 86_400_000 + 30 * 60_000) });
    await db.doc(`orgs/${org}/members/${memberId}`).update({ activeSubscriptionId: 'sub_r', nextSubscriptionId: null });
    expect(await queueRenewalReminders(hour)).toBe(1);
    expect(await queueRenewalReminders(hour)).toBe(0);
    expect((await outbox()).map((d) => d.id)).toEqual(['renewal_sub_r_7d']);
    expect((await db.doc(`orgs/${org}/whatsappOutbox/renewal_sub_r_7d`).get()).exists).toBe(true);
  });

  // Which summaries go, when and once is the insights suite's (functions/test/emulator/insights.test.ts, "by email at 11 am").
  it('the daily summary is an email of its own, off until the organization chooses it, worded with its values', async () => {
    const summary = (uid: string) => ({
      id: `summary_test_${uid}`,
      orgId: org,
      branchId: central,
      event: 'daily_summary',
      uid,
      vars: { date: '18 Dec 2026', branch_name: 'Central', summary: '12 books issued.' },
    });
    // The settings read first, as the 11 am job reads them before it queues one.
    const queue = async (uid: string) => {
      await primeNotifySettings(org);
      const batch = db.batch();
      const { email } = queueEvent(batch, summary(uid));
      await batch.commit();
      return email;
    };
    expect(await queue(owner.uid)).toBe(false);
    await choose({ daily_summary: { email: true } });
    expect(await queue(owner.uid)).toBe(true);
    await setUpEmail();
    expect(await deliverEmail(org, summary(owner.uid).id)).toBe('SENT');
    expect(logOnlyEmail.sent[0]).toMatchObject({ to: owner.email, subject: 'Central: your summary for 18 Dec 2026' });
    expect(logOnlyEmail.sent[0].text).toContain('Your summary for 18 Dec 2026 (Central) is still unread in StoryMaze:\n\n12 books issued.');
  });
});

describe('the settings on a server that has not read them yet', () => {
  const receiptVars = { plan_name: 'Monthly Two', amount: '₹300', paid_on: '18 Dec 2026', payment_method: 'cash at the counter', payment_id: 'pay_2', valid_until: '17 Jan 2027' };
  /** An email queued as another server would have queued it. */
  const queuedElsewhere = (id: string) =>
    db.doc(`orgs/${org}/emailOutbox/${id}`).set({ branchId: central, event: 'payment_receipt', memberId, uid: null, vars: receiptVars, ref: null, status: 'QUEUED', at: Timestamp.now() });

  it('an online payment (Razorpay’s webhook, outside any command) reads them first: no receipt while off, the receipt when on', async () => {
    await setUpEmail();
    const planId = (
      await call<{ planId: string }>(plans.create, sa, {
        orgId: org,
        name: 'Monthly Two',
        options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
        depositMinor: 100000,
        maxSimultaneousBooks: 2,
        audiences: ['ADULTS'],
      })
    ).planId;
    /** A member's plan waiting for an online payment through a payment link, and that payment arriving by webhook. */
    const payOnline = async (who: string, gatewayId: string) => {
      const s = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, owner, { orgId: org, memberId: who, planId });
      const due = s.amountDue.totalMinor;
      await db.doc(`orgs/${org}/paymentRequests/${gatewayId}`).set({
        gateway: 'razorpay',
        mode: 'test',
        channel: 'LINK',
        gatewayId,
        subscriptionId: s.subscriptionId,
        memberId: who,
        branchId: central,
        amountMinor: due,
        status: 'OPEN',
        expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
      });
      // The webhook's own server, just started: it has read nothing yet.
      clearNotifySettingsCache();
      return online.applyGatewayPayment(org, gatewayId, { paymentId: `pay_${gatewayId}`, amountMinor: due, method: 'upi' }, 'webhook', central);
    };
    // Off (the standard): nothing is queued, not even an email for the sender to drop.
    expect(await payOnline(memberId, 'plink_a')).toMatchObject({ applied: true });
    expect(await outbox()).toHaveLength(0);

    await choose({ payment_receipt: { email: true } });
    const ravi = (
      await call<{ memberId: string }>(members.register, owner, {
        orgId: org,
        homeBranchId: central,
        fullName: 'Ravi Kumar',
        dob: '1988-03-02',
        phone: '9876500002',
        email: 'ravi@example.com',
      })
    ).memberId;
    expect(await payOnline(ravi, 'plink_b')).toMatchObject({ applied: true });
    const [receipt] = await outbox();
    expect(receipt.data()).toMatchObject({ event: 'payment_receipt', memberId: ravi, branchId: central, status: 'QUEUED' });
    expect(await deliverEmail(org, receipt.id)).toBe('SENT');
    // 2026-12-19: the receipt's subject names its number; the second payment at the branch has the second.
    expect(logOnlyEmail.sent[0]).toMatchObject({ to: 'ravi@example.com', subject: expect.stringMatching(/^Payment received: ₹1,300 \(receipt CEN-R\d{4}-00002\)$/) });
    expect(logOnlyEmail.sent[0].text).toContain('online, through the payment link');
    expect(logOnlyEmail.sent[0].text).toContain('pay_plink_b');
  });

  it('an email queued without them is the sender’s to decide; the sender reads them afresh, and tries again when it can’t', async () => {
    await setUpEmail();
    const queue = async (id: string) => {
      const batch = db.batch();
      const { email } = queueEvent(batch, { id, orgId: org, branchId: central, event: 'payment_receipt', memberId, vars: receiptVars });
      await batch.commit();
      return email;
    };
    // Nothing read here: queued, so a wanted email is never lost; the sender finds the receipt off (the standard) and drops it.
    clearNotifySettingsCache();
    expect(await queue('cold')).toBe(true);
    expect(await deliverEmail(org, 'cold')).toBe('DROPPED');
    expect((await db.doc(`orgs/${org}/emailOutbox/cold`).get()).exists).toBe(false);
    // Read here a moment ago (off): not queued here. Switched on through another server, which queued one: the
    // sender's own read finds it on and sends it, though this server's copy still says off.
    await primeNotifySettings(org);
    expect(await queue('warm')).toBe(false);
    await db.doc(`orgs/${org}/config/notifications`).set({ events: { payment_receipt: { email: true } } });
    await queuedElsewhere('elsewhere');
    expect(await deliverEmail(org, 'elsewhere')).toBe('SENT');

    // The settings can't be read when it is sent: an error on our side, tried again later, never dropped.
    await queuedElsewhere('unread');
    const proto = Object.getPrototypeOf(db.doc(`orgs/${org}`)) as { get: (this: DocumentReference) => Promise<unknown> };
    const realGet = proto.get;
    const failing = vi.spyOn(proto, 'get').mockImplementation(function (this: DocumentReference) {
      return this.path.endsWith('/config/notifications') ? Promise.reject(new Error('14 UNAVAILABLE: try again')) : realGet.call(this);
    });
    try {
      await expect(deliverEmail(org, 'unread')).rejects.toThrow('UNAVAILABLE');
    } finally {
      failing.mockRestore();
    }
    expect((await db.doc(`orgs/${org}/emailOutbox/unread`).get()).data()).toMatchObject({ status: 'QUEUED', attempts: 1, error: expect.stringContaining('Trying again') });
    expect(await deliverEmail(org, 'unread', Date.now() + 3_600_000)).toBe('SENT');
    expect(logOnlyEmail.sent.map((m) => m.to)).toEqual(['asha@example.com', 'asha@example.com']);
  });

  it('a command whose input names no organization (publishing a post) reads them before it tells the writer', async () => {
    await choose({ post_published: { inApp: false, whatsapp: false } });
    const draft = { title: 'Ten books for rainy days', slug: 'ten-books-for-rainy-days', summary: 'Cosy reads.', design: 'BOOKLIST', branch: { orgId: org, branchId: central } };
    const { id } = await call<{ id: string }>(site.save, emp, { kind: 'post', draft });
    // A fresh server publishes it: the writer is not told, as the organization chose.
    clearNotifySettingsCache();
    expect(await call(site.publish, bm, { kind: 'post', id })).toMatchObject({ result: 'publish' });
    expect((await db.collection(`users/${emp.uid}/notifications`).get()).size).toBe(0);
    expect((await db.collection(`orgs/${org}/whatsappOutbox`).where('event', '==', 'staff_alert').get()).size).toBe(0);
    // Published again with the notice back on (and on a fresh server again): told.
    await choose({ post_published: { inApp: null, whatsapp: null } });
    await call(site.unpublish, bm, { kind: 'post', id });
    clearNotifySettingsCache();
    await call(site.publish, bm, { kind: 'post', id });
    expect((await db.collection(`users/${emp.uid}/notifications`).get()).docs.map((d) => d.get('kind'))).toEqual(['site.post.published']);
  });

  it('keeps the settings of at most 500 organizations on a server, whatever organizations callers name', async () => {
    await Promise.all(Array.from({ length: 520 }, (_, i) => primeNotifySettings(`someOrg${i}`)));
    expect(cachedNotifyOrgs()).toBe(500);
  });
});
