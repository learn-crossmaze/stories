import { createHmac } from 'node:crypto';

import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as branches from '../../src/organization/branches.js';
import { db } from '../../src/core/firebase.js';
import { notifyNew, type Notice } from '../../src/core/notify.js';
import { isSealed, readSecret } from '../../src/core/secrets.js';
import * as members from '../../src/members/members.js';
import * as modules from '../../src/organization/modules.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import * as settings from '../../src/messaging/settings.js';
import { alertFailures, deliver, handleWebhook, queueRenewalReminders, reapOutbox } from '../../src/messaging/outbox.js';
import { clearSwitchboardCache } from '../../src/messaging/whatsapp.js';
import { address, call, contact, createUser, failure, resetEmulators, type TestUser } from './helpers.js';

let sa: TestUser, bm: TestUser, lib: TestUser;
let org: string, central: string;
const CONN = { phoneNumberId: '1234567890', wabaId: '9876543210', accessToken: 'EAAG-test-token', appSecret: 'app-secret-1', language: 'en' };
const GRAPH = 'https://graph.facebook.com/v23.0';

type Answer = { status?: number; json: unknown };

/** Fake Graph API: records calls; `routes` answers by "METHOD path" (at once, or after something it waits for). Everything else (emulators) is real. */
function fakeMeta(routes: Record<string, (body: Record<string, unknown>) => Answer | Promise<Answer>> = {}) {
  const calls: { method: string; path: string; body: Record<string, unknown>; auth: string | null }[] = [];
  const real = globalThis.fetch;
  const all: Record<string, (body: Record<string, unknown>) => Answer | Promise<Answer>> = {
    [`GET /${CONN.phoneNumberId}`]: () => ({ json: { display_phone_number: '+91 98765 00000', verified_name: 'Stories Central' } }),
    [`GET /${CONN.wabaId}/phone_numbers`]: () => ({ json: { data: [{ id: CONN.phoneNumberId }] } }),
    [`POST /${CONN.phoneNumberId}/messages`]: () => ({ json: { messages: [{ id: `wamid.${calls.length}` }] } }),
    ...routes,
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(GRAPH)) return real(input, init);
    const method = init?.method ?? 'GET';
    const path = url.slice(GRAPH.length).split('?')[0];
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ method, path, body, auth: (init?.headers as Record<string, string>)?.Authorization ?? null });
    const route = all[`${method} ${path}`];
    if (!route) return Response.json({ error: { code: 100, message: 'Unsupported request' } }, { status: 400 });
    const r = await route(body);
    return Response.json(r.json, { status: r.status ?? 200 });
  });
  return calls;
}

const connect = (extra: Record<string, unknown> = {}, by = bm) => call(settings.saveConnection, by, { orgId: org, branchId: central, enabled: true, ...CONN, ...extra });
const template = (event: string, extra: Record<string, unknown> = {}, by = bm) =>
  call(settings.saveTemplate, by, {
    orgId: org,
    branchId: central,
    event,
    enabled: true,
    name: `stories_${event}`,
    language: 'en',
    body: 'Hello {{member_name}}, welcome to {{branch_name}}! Your member ID is {{member_code}}. Show it at the counter.',
    ...extra,
  });
const outbox = async () => (await db.collection(`orgs/${org}/whatsappOutbox`).get()).docs;

function webhook(method: 'GET' | 'POST', body: unknown, query: Record<string, string> = {}, secret = CONN.appSecret) {
  const raw = Buffer.from(JSON.stringify(body ?? {}));
  const out = { status: 0, body: '' };
  const res = { status: (n: number) => ({ send: (b?: unknown) => void Object.assign(out, { status: n, body: String(b ?? '') }) }) };
  const signature = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  return handleWebhook({ method, query: { o: org, b: central, ...query }, headers: { 'x-hub-signature-256': signature }, rawBody: raw } as never, res).then(() => out);
}

beforeEach(async () => {
  await resetEmulators();
  clearSwitchboardCache();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [bm, lib] = await Promise.all(['bm', 'lib'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: bm.email, roles: ['SENIOR_LIBRARIAN'], branchIds: [central] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib.email, roles: ['LIBRARIAN'], branchIds: [central] });
});
afterEach(() => vi.restoreAllMocks());

describe('WhatsApp settings', () => {
  it('a branch manager connects the branch with three values; the token stays server-side', async () => {
    const calls = fakeMeta();
    expect(await failure(connect({}, lib))).toBe('FORBIDDEN');
    await connect();
    expect(calls[0]).toMatchObject({ method: 'GET', path: `/${CONN.phoneNumberId}`, auth: `Bearer ${CONN.accessToken}` });
    const branch = (await db.doc(`orgs/${org}/branches/${central}`).get()).data()!;
    expect(branch.whatsapp).toMatchObject({ enabled: true, phoneNumberId: CONN.phoneNumberId, displayPhone: '+91 98765 00000', verifiedName: 'Stories Central', hasAppSecret: true });
    expect(JSON.stringify(branch)).not.toContain(CONN.accessToken);
    // Stored sealed (core/secrets.ts): the document holds none of the values, which open again only through the key.
    const secret = await db.doc(`orgs/${org}/branches/${central}/private/whatsapp`).get();
    for (const f of ['accessToken', 'appSecret', 'verifyToken']) expect(isSealed(secret.get(f)), f).toBe(true);
    expect(JSON.stringify(secret.data())).not.toMatch(new RegExp(`${CONN.accessToken}|${CONN.appSecret}`));
    expect({ accessToken: readSecret(secret, 'accessToken'), appSecret: readSecret(secret, 'appSecret') }).toEqual({ accessToken: CONN.accessToken, appSecret: CONN.appSecret });
    expect(readSecret(secret, 'verifyToken')).toMatch(/^[0-9a-f]{32}$/);
    // Leaving the token blank keeps it; a wrong token is reported in plain words.
    await connect({ accessToken: '' });
    expect(readSecret(await db.doc(`orgs/${org}/branches/${central}/private/whatsapp`).get(), 'accessToken')).toBe(CONN.accessToken);
    vi.restoreAllMocks();
    fakeMeta({ [`GET /${CONN.phoneNumberId}`]: () => ({ status: 401, json: { error: { code: 190, message: 'Invalid OAuth access token' } } }) });
    expect(await failure(connect({ accessToken: 'bad' }))).toBe('WHATSAPP_ERROR');
    // A business account the token can't use, or one the number isn't in, is caught when saving.
    vi.restoreAllMocks();
    fakeMeta({ [`GET /${CONN.wabaId}/phone_numbers`]: () => ({ status: 400, json: { error: { code: 100, error_subcode: 33, message: 'Unsupported get request.' } } }) });
    expect(await failure(connect())).toBe('WHATSAPP_ERROR');
    vi.restoreAllMocks();
    fakeMeta({ [`GET /${CONN.wabaId}/phone_numbers`]: () => ({ json: { data: [{ id: '555' }] } }) });
    expect(await failure(connect())).toBe('INVALID_INPUT');
  });

  it('Check approvals resets templates Meta does not have, so they can be submitted again', async () => {
    fakeMeta({ [`GET /${CONN.wabaId}/message_templates`]: () => ({ json: { data: [] } }) });
    await connect();
    await template('member_welcome');
    await db.doc(`orgs/${org}/branches/${central}/whatsappTemplates/member_welcome`).update({ metaId: 'tpl_elsewhere', status: 'PENDING' });
    expect(await call(settings.syncTemplates, bm, { orgId: org, branchId: central }, null)).toMatchObject({ found: 0, missing: ['member_welcome'] });
    expect((await db.doc(`orgs/${org}/branches/${central}/whatsappTemplates/member_welcome`).get()).data()).toMatchObject({ status: 'NOT_SUBMITTED', metaId: null });
  });

  it('submits a rejected template afresh when Meta no longer lets it be edited', async () => {
    const calls = fakeMeta({
      [`POST /tpl_old`]: () => ({ status: 400, json: { error: { code: 100, error_subcode: 33, message: 'Unsupported post request.' } } }),
      [`POST /${CONN.wabaId}/message_templates`]: () => ({ json: { id: 'tpl_new', status: 'PENDING' } }),
    });
    await connect();
    await template('member_welcome');
    await db.doc(`orgs/${org}/branches/${central}/whatsappTemplates/member_welcome`).update({ metaId: 'tpl_old', status: 'REJECTED' });
    expect(await call(settings.submitTemplate, bm, { orgId: org, branchId: central, event: 'member_welcome' }, null)).toEqual({ status: 'PENDING' });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toContain(`POST /${CONN.wabaId}/message_templates`);
    expect((await db.doc(`orgs/${org}/branches/${central}/whatsappTemplates/member_welcome`).get()).get('metaId')).toBe('tpl_new');
  });

  it('submits the birthday greeting as a marketing template, and account updates as utility ones (2026-12-18, D46)', async () => {
    const calls = fakeMeta({ [`POST /${CONN.wabaId}/message_templates`]: () => ({ json: { id: 'tpl_b', status: 'PENDING' } }) });
    await connect();
    const wording: Record<string, Record<string, unknown>> = {
      birthday_member: { body: 'Happy birthday, {{member_name}}! Everyone at {{branch_name}} wishes you a wonderful year full of good books.' },
      member_welcome: {},
    };
    for (const event of ['birthday_member', 'member_welcome']) {
      await template(event, wording[event]);
      expect(await call(settings.submitTemplate, bm, { orgId: org, branchId: central, event }, null)).toEqual({ status: 'PENDING' });
    }
    const sent = calls.filter((c) => c.path === `/${CONN.wabaId}/message_templates` && c.method === 'POST').map((c) => c.body as { name: string; category: string });
    expect(sent.map((b) => [b.name, b.category])).toEqual([
      ['stories_birthday_member', 'MARKETING'],
      ['stories_member_welcome', 'UTILITY'],
    ]);
  });

  it('checks templates, submits them to Meta as {{1}}… with examples, and syncs the approval', async () => {
    const calls = fakeMeta({
      [`POST /${CONN.wabaId}/message_templates`]: () => ({ json: { id: 'tpl_1', status: 'PENDING', category: 'UTILITY' } }),
      [`GET /${CONN.wabaId}/message_templates`]: () => ({ json: { data: [{ id: 'tpl_1', name: 'stories_member_welcome', language: 'en', status: 'APPROVED' }] } }),
    });
    await connect();
    expect(await failure(template('member_welcome', { body: 'Hello {{member_name}}, your PIN is {{pin}} today.' }))).toBe('INVALID_INPUT');
    expect(await failure(template('member_welcome', { body: '{{member_name}} welcome to the library' }))).toBe('INVALID_INPUT');
    expect(await failure(template('member_welcome', { name: 'Bad Name' }))).toBe('INVALID_INPUT');
    // Too many values for its length: Meta would reject it, so StoryMaze does first.
    expect(await failure(template('books_issued', { name: 'stories_books_issued', body: 'Hello {{member_name}}, you borrowed {{book_titles}} from {{branch_name}}. Enjoy!' }))).toBe('INVALID_INPUT');
    await template('member_welcome');
    expect((await db.doc(`orgs/${org}/config/whatsapp`).get()).get(`branches.${central}`)).toEqual(['member_welcome']);

    expect(await call(settings.submitTemplate, bm, { orgId: org, branchId: central, event: 'member_welcome' }, null)).toEqual({ status: 'PENDING' });
    const sent = calls.find((c) => c.path === `/${CONN.wabaId}/message_templates` && c.method === 'POST')!;
    expect(sent.body).toMatchObject({
      name: 'stories_member_welcome',
      language: 'en',
      category: 'UTILITY',
      components: [
        { type: 'BODY', text: 'Hello {{1}}, welcome to {{2}}! Your member ID is {{3}}. Show it at the counter.', example: { body_text: [['Asha Rao', 'StoryMaze Central', 'CEN-M000123']] } },
      ],
    });
    await call(settings.syncTemplates, bm, { orgId: org, branchId: central }, null);
    const overview = await call<{ events: { key: string; template: { status: string; metaId: string } }[] }>(settings.overview, bm, { orgId: org, branchId: central }, null);
    expect(overview.events.find((e) => e.key === 'member_welcome')!.template).toMatchObject({ status: 'APPROVED', metaId: 'tpl_1' });
    // 23 since 2026-12-18: the birthday wishes (docs/DECISIONS.md D46); 24 since the same day with letters and
    // certificates issued to members (member_letter, docs/MEMBER_LETTERS.md); 25 since 2026-12-19 with a shop order
    // ready to collect (shop_order_ready, docs/SHOP.md); 26 since 2026-12-24 with the joining link a new employee is
    // sent (joining_link, docs/HRMS.md §18).
    expect(overview.events).toHaveLength(26);
    expect(overview.events.filter((e) => (e as { added?: boolean }).added).map((e) => e.key)).toEqual(['member_welcome']);

    // Removing takes it off the branch's list and stops it being sent.
    expect(await failure(call(settings.removeTemplate, lib, { orgId: org, branchId: central, event: 'member_welcome' }))).toBe('FORBIDDEN');
    expect(await call(settings.removeTemplate, bm, { orgId: org, branchId: central, event: 'member_welcome' })).toEqual({ removed: true });
    expect((await db.doc(`orgs/${org}/branches/${central}/whatsappTemplates/member_welcome`).get()).exists).toBe(false);
    expect((await db.doc(`orgs/${org}/config/whatsapp`).get()).get(`branches.${central}`)).toEqual([]);
  });
});

describe('sending', () => {
  it('queues the newer transaction notifications (status change, waiting list)', async () => {
    fakeMeta();
    await connect();
    await template('membership_status', { body: 'Hello {{member_name}}, your membership at {{branch_name}} is now {{status}}. Thank you for reading with us.' });
    const { memberId } = await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '98765 43210' });
    await call(members.setStatus, bm, { orgId: org, memberId, status: 'SUSPENDED', reason: 'Asked to pause for a month' });
    const queued = (await outbox()).map((d) => d.data()).find((m) => m.event === 'membership_status')!;
    expect(queued).toMatchObject({ branchId: central, memberId, vars: { status: 'paused' }, status: 'QUEUED' });
  });

  it('queues a welcome when a member registers and sends the approved template with their details', async () => {
    const calls = fakeMeta();
    await connect();
    await template('member_welcome');
    const { memberId } = await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '98765 43210' });
    const [queued] = await outbox();
    expect(queued.data()).toMatchObject({ branchId: central, event: 'member_welcome', memberId, status: 'QUEUED' });

    expect(await deliver(org, queued.id)).toBe('SENT');
    const message = calls.find((c) => c.path === `/${CONN.phoneNumberId}/messages`)!;
    expect(message.body).toMatchObject({
      messaging_product: 'whatsapp',
      to: '919876543210',
      type: 'template',
      template: {
        name: 'stories_member_welcome',
        language: { code: 'en' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Asha' },
              { type: 'text', text: 'Central' },
              { type: 'text', text: expect.stringMatching(/^CEN-M/) },
            ],
          },
        ],
      },
    });
    expect((await queued.ref.get()).data()).toMatchObject({ status: 'SENT', toMasked: '+91 ••••• 3210', recipientName: 'Asha Rao' });
    // Running again never sends twice.
    expect(await deliver(org, queued.id)).toBe('NOT_QUEUED');

    // Delivery updates arrive by webhook; a forged one is refused.
    const wamid = (await queued.ref.get()).get('wamid');
    const status = (s: string) => ({ entry: [{ changes: [{ value: { statuses: [{ id: wamid, status: s }] } }] }] });
    expect((await webhook('POST', status('delivered'), {}, 'wrong-secret')).status).toBe(401);
    expect((await webhook('POST', status('read'))).status).toBe(200);
    expect((await webhook('POST', status('delivered'))).status).toBe(200);
    expect((await queued.ref.get()).get('status')).toBe('READ');
    // Forward only (its state machine): read stays read, even when a late "failed" or an unknown status comes in.
    expect((await webhook('POST', status('failed'))).status).toBe(200);
    expect((await webhook('POST', status('deleted'))).status).toBe(200);
    expect((await queued.ref.get()).data()).toMatchObject({ status: 'READ', error: null });
    expect((await queued.ref.get()).get('failedAt')).toBeUndefined();
  });

  it("saves Meta's reports against the status stored then: a read and a delivered report arriving together leave it read", async () => {
    fakeMeta();
    await connect();
    await template('member_welcome');
    await call(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '98765 43210' });
    await call(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Ravi Rao', dob: '1990-05-01', phone: '98111 22222' });
    const messages = await outbox();
    for (const m of messages) expect(await deliver(org, m.id)).toBe('SENT');
    const status = (wamid: string, s: string) => ({ entry: [{ changes: [{ value: { statuses: [{ id: wamid, status: s }] } }] }] });
    // Meta sends each report as its own call, and two can run at the same moment, in either order.
    for (const [m, order] of [
      [messages[0], ['read', 'delivered']],
      [messages[1], ['delivered', 'read']],
    ] as const) {
      const wamid = (await m.ref.get()).get('wamid') as string;
      const answers = await Promise.all(order.map((s) => webhook('POST', status(wamid, s))));
      expect(answers.map((a) => a.status)).toEqual([200, 200]);
      expect((await m.ref.get()).data()).toMatchObject({ status: 'READ', readAt: expect.any(Timestamp) });
    }
  });

  it('leaves a message the maintenance job closed meanwhile as failed: a late send try never queues it again', async () => {
    let meanwhile: () => Promise<unknown> = async () => undefined;
    const calls = fakeMeta({
      [`POST /${CONN.phoneNumberId}/messages`]: async () => {
        await meanwhile();
        return { status: 500, json: { error: { code: 1, message: 'An unknown error occurred' } } };
      },
    });
    await connect();
    await template('member_welcome');
    await call(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '98765 43210' });
    const [queued] = await outbox();
    // Meta answers so late that the maintenance job has already closed the send as interrupted (not resent: it may have gone).
    meanwhile = async () => expect(await reapOutbox(Date.now() + 16 * 60_000)).toEqual({ resent: 0, closed: 1 });
    await expect(deliver(org, queued.id)).rejects.toMatchObject({ details: { reason: 'INVALID_TRANSITION' } });
    const m = (await queued.ref.get()).data()!;
    expect(m).toMatchObject({ status: 'FAILED', attempts: 1, error: expect.stringMatching(/interrupted/) });
    expect(m.nextAttemptAt).toBeUndefined();
    meanwhile = async () => undefined;
    expect(await reapOutbox(Date.now() + 24 * 3_600_000)).toEqual({ resent: 0, closed: 0 });
    expect(calls.filter((c) => c.path === `/${CONN.phoneNumberId}/messages`)).toHaveLength(1);
  });

  it('drops messages for events a branch has switched off, and skips members who replied STOP', async () => {
    fakeMeta();
    await connect();
    await template('member_welcome', { enabled: false });
    const { memberId } = await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '98765 43210' });
    const [first] = await outbox();
    expect(await deliver(org, first.id)).toBe('DROPPED');
    expect((await first.ref.get()).exists).toBe(false);

    await template('member_welcome');
    clearSwitchboardCache(); // (in production the switchboard cache refreshes within a minute)
    expect((await webhook('POST', { entry: [{ changes: [{ value: { messages: [{ from: '919876543210', text: { body: ' stop ' } }] } }] }] })).status).toBe(200);
    expect((await db.doc(`orgs/${org}/members/${memberId}`).get()).get('whatsappOptOut')).toBe(true);
    const again = await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Ravi', dob: '1990-05-01', phone: '98111 22222' });
    await db.doc(`orgs/${org}/members/${again.memberId}`).update({ whatsappOptOut: true });
    const next = (await outbox()).find((d) => d.get('memberId') === again.memberId)!;
    expect(await deliver(org, next.id)).toBe('SKIPPED');
    expect((await next.ref.get()).get('error')).toMatch(/asked not to/);
  });

  it('drops messages for a branch where WhatsApp messages is switched off (Master control → Modules), not keeping them for later', async () => {
    const calls = fakeMeta();
    await connect();
    await template('member_welcome');
    const switchTo = (state: 'OFF' | null) => call(modules.set, sa, { orgId: org, branchId: central, states: { whatsapp: state } });
    const sends = () => calls.filter((c) => c.path === `/${CONN.phoneNumberId}/messages`).length;
    await switchTo('OFF');
    await call(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '98765 43210' });
    const [first] = await outbox();
    expect(await deliver(org, first.id)).toBe('DROPPED');
    expect((await first.ref.get()).exists).toBe(false);
    expect(sends()).toBe(0);

    // Switched on again: the next message goes out (the change forgets this instance's copy of the switches).
    await switchTo(null);
    await call(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Ravi Kumar', dob: '1990-05-01', phone: '98111 22222' });
    const [next] = await outbox();
    expect(await deliver(org, next.id)).toBe('SENT');
    expect(sends()).toBe(1);
  });

  it("updates a template's status when Meta reviews it (webhook)", async () => {
    fakeMeta({ [`POST /${CONN.wabaId}/message_templates`]: () => ({ json: { id: '777', status: 'PENDING' } }) });
    await connect();
    await template('member_welcome');
    await call(settings.submitTemplate, bm, { orgId: org, branchId: central, event: 'member_welcome' }, null);
    const update = (event: string, reason: string) => ({
      entry: [
        {
          changes: [{ field: 'message_template_status_update', value: { event, message_template_id: 777, message_template_name: 'stories_member_welcome', message_template_language: 'en', reason } }],
        },
      ],
    });
    expect((await webhook('POST', update('REJECTED', 'INCORRECT_CATEGORY'))).status).toBe(200);
    const ref = db.doc(`orgs/${org}/branches/${central}/whatsappTemplates/member_welcome`);
    expect((await ref.get()).data()).toMatchObject({ status: 'REJECTED', reason: 'INCORRECT_CATEGORY' });
    await webhook('POST', update('APPROVED', 'NONE'));
    expect((await ref.get()).data()).toMatchObject({ status: 'APPROVED', reason: null });
  });

  it("answers Meta's webhook check with the branch's verify token", async () => {
    fakeMeta();
    await connect();
    const token = readSecret(await db.doc(`orgs/${org}/branches/${central}/private/whatsapp`).get(), 'verifyToken')!;
    // The page shows it (to paste into Meta), opened.
    expect((await call<{ webhook: { verifyToken: string } }>(settings.overview, bm, { orgId: org, branchId: central }, null)).webhook.verifyToken).toBe(token);
    expect(await webhook('GET', null, { 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '42' })).toEqual({ status: 200, body: '42' });
    expect((await webhook('GET', null, { 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '42' })).status).toBe(403);
  });

  it('queues renewal reminders 7 days before a plan ends', async () => {
    fakeMeta();
    const memberRef = db.collection(`orgs/${org}/members`).doc();
    const subRef = db.collection(`orgs/${org}/subscriptions`).doc();
    const now = new Date('2026-10-01T03:30:00Z');
    await memberRef.set({ fullName: 'Asha', phone: '+919876543210', activeSubscriptionId: subRef.id, nextSubscriptionId: null, homeBranchId: central });
    await subRef.set({ memberId: memberRef.id, branchId: central, status: 'ACTIVE', planSnapshot: { name: 'Learner' }, endAt: new Date(now.getTime() + 7 * 86_400_000 + 600_000) });
    expect(await queueRenewalReminders(now)).toBe(1);
    const [r] = await outbox();
    expect(r.data()).toMatchObject({ event: 'renewal_reminder', memberId: memberRef.id, vars: { plan_name: 'Learner', days_left: '7' } });
  });
  it('queues each renewal reminder once, however often or overlapping the job runs', async () => {
    fakeMeta();
    await connect();
    await template('renewal_reminder', {
      body: 'Hello {{member_name}}, your {{plan_name}} plan at {{branch_name}} ends on {{valid_until}} ({{days_left}} days left). Renew at the counter or in the StoryMaze app to keep borrowing books.',
    });
    clearSwitchboardCache();
    const memberRef = db.collection(`orgs/${org}/members`).doc();
    const subRef = db.collection(`orgs/${org}/subscriptions`).doc();
    const now = new Date('2026-10-01T03:30:00Z');
    await memberRef.set({ fullName: 'Asha', phone: '+919876543210', activeSubscriptionId: subRef.id, nextSubscriptionId: null, homeBranchId: central });
    await subRef.set({ memberId: memberRef.id, branchId: central, status: 'ACTIVE', planSnapshot: {}, endAt: new Date(now.getTime() + 86_400_000) });
    expect(await queueRenewalReminders(now)).toBe(1);
    expect(await queueRenewalReminders(new Date(now.getTime() + 20 * 60_000))).toBe(0); // same hour: already queued
    const [r] = await outbox();
    expect(r.id).toBe(`renewal_${subRef.id}_1d`);
    expect(r.get('vars')).toEqual({ valid_until: expect.any(String), days_left: '1' }); // a missing plan name is left out, not undefined
  });

  it('sends messages whose trigger never ran and closes interrupted sends without resending', async () => {
    const calls = fakeMeta();
    await connect();
    await template('member_welcome');
    await call(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '98765 43210' });
    const [queued] = await outbox();
    const stuck = db.collection(`orgs/${org}/whatsappOutbox`).doc();
    await stuck.set({ ...queued.data(), status: 'SENDING', attemptAt: new Date(Date.now() - 20 * 60_000) });
    // Not yet: the trigger normally sends within seconds.
    expect(await reapOutbox()).toEqual({ resent: 0, closed: 1 });
    expect((await stuck.get()).data()).toMatchObject({ status: 'FAILED', error: expect.stringMatching(/interrupted/) });
    expect(await reapOutbox(Date.now() + 11 * 60_000)).toEqual({ resent: 1, closed: 0 });
    expect((await queued.ref.get()).get('status')).toBe('SENT');
    expect(calls.filter((c) => c.path === `/${CONN.phoneNumberId}/messages`)).toHaveLength(1);
  });

  it('tries a message again, waiting longer each time, when Meta fails on its side, and gives up after five tries', async () => {
    let answer = (): { status?: number; json: unknown } => ({ status: 500, json: { error: { code: 1, message: 'An unknown error occurred' } } });
    const calls = fakeMeta({ [`POST /${CONN.phoneNumberId}/messages`]: () => answer() });
    await connect();
    await template('member_welcome');
    await call(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '98765 43210' });
    const [queued] = await outbox();
    const sends = () => calls.filter((c) => c.path === `/${CONN.phoneNumberId}/messages`).length;
    const waitAfter = async () => {
      const m = (await queued.ref.get()).data()!;
      return Math.round(((m.nextAttemptAt as Timestamp).toMillis() - Date.now()) / 60_000);
    };

    expect(await deliver(org, queued.id)).toBe('RETRY');
    expect((await queued.ref.get()).data()).toMatchObject({ status: 'QUEUED', attempts: 1, error: expect.stringMatching(/^An unknown error occurred\. Trying again at .+ \(try 2 of 5\)\.$/) });
    expect(await waitAfter()).toBe(15);
    // Not due yet: neither the trigger nor the maintenance job sends it early.
    expect(await deliver(org, queued.id)).toBe('NOT_DUE');
    expect(await reapOutbox(Date.now() + 11 * 60_000)).toEqual({ resent: 0, closed: 0 });
    expect(sends()).toBe(1);
    // Due: the maintenance job sends it. Meta asking us to slow down (429) is tried again too.
    const slowDown = () => ({ status: 429, json: { error: { code: 130429, message: 'Rate limit hit' } } });
    answer = slowDown;
    expect(await reapOutbox(Date.now() + 16 * 60_000)).toEqual({ resent: 1, closed: 0 });
    expect((await queued.ref.get()).get('attempts')).toBe(2);
    expect(await waitAfter()).toBe(45);
    // So is Meta that couldn't be reached at all (the message never went).
    answer = () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    };
    expect(await deliver(org, queued.id, Date.now() + 46 * 60_000)).toBe('RETRY');
    expect((await queued.ref.get()).get('error')).toMatch(/^WhatsApp \(Meta\) couldn't be reached\./);
    expect(await waitAfter()).toBe(135);
    answer = slowDown;
    expect(await deliver(org, queued.id, Date.now() + 136 * 60_000)).toBe('RETRY');
    expect(await waitAfter()).toBe(180);
    // The fifth try is the last: the message fails for good (the dead letter), with the reason, for the message log.
    expect(await deliver(org, queued.id, Date.now() + 181 * 60_000)).toBe('FAILED');
    const m = (await queued.ref.get()).data()!;
    expect(m).toMatchObject({ status: 'FAILED', attempts: 5, error: 'Rate limit hit. Gave up after 5 tries.', failedAt: expect.any(Timestamp) });
    expect(m.nextAttemptAt).toBeUndefined();
    expect(sends()).toBe(5);
    expect(await reapOutbox(Date.now() + 24 * 3_600_000)).toEqual({ resent: 0, closed: 0 });
  });

  it('does not send a message again when Meta did not answer in time: it may have gone out', async () => {
    const calls = fakeMeta({
      [`POST /${CONN.phoneNumberId}/messages`]: () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
    });
    await connect();
    await template('member_welcome');
    await call(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '98765 43210' });
    const [queued] = await outbox();
    expect(await deliver(org, queued.id)).toBe('FAILED');
    expect((await queued.ref.get()).data()).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      error: "WhatsApp (Meta) didn't answer in time. It was not sent again, in case the message went out.",
      failedAt: expect.any(Timestamp),
    });
    expect(await reapOutbox(Date.now() + 86_400_000)).toEqual({ resent: 0, closed: 0 });
    expect(calls.filter((c) => c.path === `/${CONN.phoneNumberId}/messages`)).toHaveLength(1);
  });

  it("fails a message at once when Meta refuses it for good, and doesn't send it again", async () => {
    const calls = fakeMeta({
      [`POST /${CONN.phoneNumberId}/messages`]: () => ({ status: 400, json: { error: { code: 132001, message: 'Template name does not exist in the translation' } } }),
    });
    await connect();
    await template('member_welcome');
    await call(members.register, lib, { orgId: org, homeBranchId: central, fullName: 'Asha Rao', dob: '1990-05-01', phone: '98765 43210' });
    const [queued] = await outbox();
    expect(await deliver(org, queued.id)).toBe('FAILED');
    expect((await queued.ref.get()).data()).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      error: 'Template name does not exist in the translation.',
      failedAt: expect.any(Timestamp),
      recipientName: 'Asha Rao',
    });
    expect(await deliver(org, queued.id, Date.now() + 86_400_000)).toBe('NOT_QUEUED');
    expect(calls.filter((c) => c.path === `/${CONN.phoneNumberId}/messages`)).toHaveLength(1);
  });

  it("tells the branch's WhatsApp managers once a day when messages keep failing", async () => {
    fakeMeta();
    await connect();
    const failed = (n: number, branchId: string | null = central) =>
      Promise.all(
        Array.from({ length: n }, (_, i) =>
          db.collection(`orgs/${org}/whatsappOutbox`).add({
            branchId,
            event: 'member_welcome',
            memberId: `m${i}`,
            uid: null,
            vars: {},
            status: 'FAILED',
            at: new Date(),
            failedAt: new Date(Date.now() - i * 60_000),
            error: i === 0 ? 'Meta rejected the access token (it may have expired).' : 'Older failure.',
          }),
        ),
      );
    const notices = async (u: TestUser) => (await db.collection(`users/${u.uid}/notifications`).where('kind', '==', 'whatsapp.failing').get()).docs;
    await failed(4);
    await failed(3, null); // staff notices: no branch, not counted
    // Failures from yesterday don't count.
    await db.collection(`orgs/${org}/whatsappOutbox`).add({ branchId: central, event: 'member_welcome', status: 'FAILED', error: 'Old', failedAt: new Date(Date.now() - 25 * 3_600_000) });
    expect(await alertFailures()).toEqual({ alerts: 0 });

    await failed(1);
    const now = Date.now(); // one day's runs (the notice is keyed by the day in India)
    expect(await alertFailures(now)).toEqual({ alerts: 1 });
    const [notice] = await notices(bm);
    expect(notice.data()).toMatchObject({
      orgId: org,
      title: '5 WhatsApp messages could not be sent at Central today',
      link: '/admin/settings/whatsapp',
      read: false,
      body: expect.stringContaining('Meta rejected the access token'),
    });
    expect(await notices(lib)).toHaveLength(0); // no messaging.manage
    // Not on WhatsApp (that may be what is failing), and only once a day however often the job runs.
    expect((await outbox()).filter((d) => d.get('event') === 'staff_alert')).toHaveLength(0);
    await failed(2);
    expect(await alertFailures(now)).toEqual({ alerts: 0 });
    expect(await notices(bm)).toHaveLength(1);
  });

  it("checks a staff notice's copy against its notice's switches again when it sends (Master control → Notifications)", async () => {
    const calls = fakeMeta();
    await connect();
    await template('staff_alert', { body: 'Hello {{employee_name}}, you have a new update in StoryMaze: {{title}}. Details: {{details}}.' });
    clearSwitchboardCache();
    // The librarian's employee record (made when they were given their role), with a mobile number.
    const linked = (await db.collection(`orgs/${org}/employees`).where('uid', '==', lib.uid).get()).docs;
    expect(linked).toHaveLength(1);
    await linked[0].ref.update({ fullName: 'Lata Iyer', phone: '98765 43210', branchId: central });
    const notice = (kind: Notice['kind']): Notice => ({ orgId: org, kind, title: 'An update for you', body: 'Open StoryMaze.', key: 'n1', branchId: central });
    expect(
      await notifyNew([
        { uid: lib.uid, notice: notice('letter.issued') },
        { uid: lib.uid, notice: notice('leave.rejected') },
      ]),
    ).toBe(2);
    const copies = (await outbox()).filter((d) => d.get('event') === 'staff_alert');
    // Each copy carries its notice's event and branch.
    expect(copies.map((d) => d.get('notice')).sort((a, b) => String(a.event).localeCompare(String(b.event)))).toEqual([
      { event: 'leave_decided', branchId: central },
      { event: 'letter_issued', branchId: central },
    ]);
    // Letters switched off on WhatsApp at Central after they were queued, through another server (nothing here read it).
    await db.doc(`orgs/${org}/config/notifications`).set({ branches: { [central]: { letter_issued: { whatsapp: false } } } });
    const send = (kind: string) => deliver(org, copies.find((d) => d.get('ref.kind') === kind)!.id);
    expect(await send('letter.issued')).toBe('DROPPED');
    expect(await send('leave.rejected')).toBe('SENT');
    const sent = calls.filter((c) => c.path === `/${CONN.phoneNumberId}/messages`);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ to: '919876543210', template: { name: 'stories_staff_alert' } });
  });

  it('drops a message for an event StoryMaze no longer knows instead of failing on it', async () => {
    fakeMeta();
    await connect();
    const ref = db.collection(`orgs/${org}/whatsappOutbox`).doc();
    await ref.set({ branchId: central, event: 'retired_event', memberId: 'm1', vars: {}, status: 'QUEUED', at: new Date() });
    expect(await deliver(org, ref.id)).toBe('DROPPED');
    expect((await ref.get()).exists).toBe(false);
  });

  it("refuses Meta's webhook check with an empty verify token", async () => {
    fakeMeta();
    await connect();
    expect((await webhook('GET', null, { 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': '42' })).status).toBe(403);
  });

  it('needs the app secret: saving refuses without one, and the webhook refuses unsigned updates', async () => {
    fakeMeta();
    expect(await failure(connect({ appSecret: '' }))).toBe('INVALID_INPUT');
    await connect();
    await connect({ appSecret: '' }); // blank keeps the saved one
    const privateDoc = db.doc(`orgs/${org}/branches/${central}/private/whatsapp`);
    expect(readSecret(await privateDoc.get(), 'appSecret')).toBe(CONN.appSecret);
    // A branch saved before the secret was required: POSTs are refused, Meta's GET check still works.
    await privateDoc.update({ appSecret: null });
    const stop = { entry: [{ changes: [{ value: { messages: [{ from: '919876543210', text: { body: 'STOP' } }] } }] }] };
    expect((await webhook('POST', stop)).status).toBe(401);
    const token = readSecret(await privateDoc.get(), 'verifyToken')!;
    expect((await webhook('GET', null, { 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '7' })).status).toBe(200);
    expect((await webhook('POST', stop, { b: '../x' })).status).toBe(400);
  });
});
