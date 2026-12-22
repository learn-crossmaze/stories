import { createHmac, randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as online from '../../src/billing/online.js';
import { loadCredentials } from '../../src/billing/razorpay.js';
import { aadhaarKey, legacyAadhaarKey } from '../../src/core/aadhaar.js';
import { db } from '../../src/core/firebase.js';
import { isSealed, readSecret, SealedValueError } from '../../src/core/secrets.js';
import { courierConnection } from '../../src/delivery/model.js';
import * as dsettings from '../../src/delivery/settings.js';
import { handleDeliveryWebhook } from '../../src/delivery/webhook.js';
import * as members from '../../src/members/members.js';
import { handleWebhook as handleWhatsAppWebhook } from '../../src/messaging/outbox.js';
import * as wsettings from '../../src/messaging/settings.js';
import { clearSwitchboardCache, loadConnection } from '../../src/messaging/whatsapp.js';
import * as branches from '../../src/organization/branches.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import { opensSealingCheck, sealingCheckRef, writeSealingCheck } from '../../src/platform/sealingCheck.js';
import { sealStoredSecrets } from '../../src/tools/sealing.js';
import { address, call, contact, createUser, failure, resetEmulators, type TestUser } from './helpers.js';

// Stored integration secrets are sealed, and the Aadhaar index keyed (core/secrets.ts). Data written before keeps
// working: plaintext secrets are read as they are and sealed on the next save, index entries under the old unkeyed id
// still count as duplicates and give way to keyed ones, and the one-off migration (tools/sealing.ts) does the rest.

let sa: TestUser, bm: TestUser, lib: TestUser;
let org: string, central: string, north: string;

const RZP = { keyId: 'rzp_test_AbCdEf123456', keySecret: 'sekret-123', webhookSecret: 'whsec-456' };
const WA = { phoneNumberId: '1234567890', wabaId: '9876543210', accessToken: 'EAAG-test-token', appSecret: 'app-secret-1' };
const PORTER_KEY = 'porter-key-123';
const AADHAAR = '234123412346';

const privateDoc = (branchId: string, name: 'razorpay' | 'whatsapp' | 'delivery') => db.doc(`orgs/${org}/branches/${branchId}/private/${name}`);
const index = (key: string) => db.doc(`orgs/${org}/aadhaarIndex/${key}`);
const gateway = (extra: Record<string, unknown> = {}, branchId = central) => call(online.setGateway, sa, { orgId: org, branchId, enabled: true, ...RZP, notifySms: true, notifyEmail: true, ...extra });
const connect = (extra: Record<string, unknown> = {}) => call(wsettings.saveConnection, bm, { orgId: org, branchId: central, enabled: true, language: 'en', ...WA, ...extra });
const delivery = (extra: Record<string, unknown> = {}) =>
  call(dsettings.saveSettings, bm, {
    orgId: org,
    branchId: central,
    enabled: true,
    feeMinor: 0,
    pincodes: [],
    slots: [],
    location: { lat: 12.97, lng: 77.59 },
    methods: { OWN: true, MANUAL: true },
    couriers: { PORTER: { enabled: true, environment: 'TEST', apiKey: PORTER_KEY } },
    ...extra,
  });
async function register(fullName: string, aadhaar = '') {
  const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  return (await call<{ memberId: string }>(members.register, lib, { orgId: org, homeBranchId: central, fullName, dob: '1990-05-01', phone, aadhaar })).memberId;
}

/** Fake Graph API: the two checks saveConnection makes. Everything else (emulators) is real. */
function fakeMeta() {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith('https://graph.facebook.com/')) return real(input, init);
    if (url.includes('/phone_numbers')) return Response.json({ data: [{ id: WA.phoneNumberId }] });
    return Response.json({ display_phone_number: '+91 98765 00000', verified_name: 'Stories Central' });
  });
}

const reply = () => {
  const out = { status: 0, body: '' };
  const res = { status: (n: number) => ({ send: (b?: unknown) => void Object.assign(out, { status: n, body: String(b ?? '') }) }) };
  return { out, res };
};
async function razorpayHook(secret: string, branchId = central) {
  const raw = Buffer.from(JSON.stringify({ event: 'order.paid' }));
  const { out, res } = reply();
  const signature = createHmac('sha256', secret).update(raw).digest('hex');
  await online.handleWebhook({ method: 'POST', query: { o: org, b: branchId }, headers: { 'x-razorpay-signature': signature }, rawBody: raw } as never, res);
  return out;
}
async function whatsappHook(secret: string) {
  const raw = Buffer.from(JSON.stringify({ entry: [] }));
  const { out, res } = reply();
  const signature = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  await handleWhatsAppWebhook({ method: 'POST', query: { o: org, b: central }, headers: { 'x-hub-signature-256': signature }, rawBody: raw } as never, res);
  return out;
}
async function deliveryHook(token: string) {
  const { out, res } = reply();
  await handleDeliveryWebhook({ method: 'POST', query: { o: org, b: central, t: token }, body: { event: 'ping' }, rawBody: Buffer.from('{}') } as never, res);
  return out;
}

/** Runs `work` with another sealing key than the functions', as after a change of key or a restore from elsewhere. */
async function underAnotherKey<T>(work: () => Promise<T>): Promise<T> {
  const key = process.env.STORIES_SEALING_KEY;
  process.env.STORIES_SEALING_KEY = randomBytes(32).toString('base64');
  try {
    return await work();
  } finally {
    process.env.STORIES_SEALING_KEY = key;
  }
}
type WhatsAppPage = { secretsUnreadable: boolean; webhook: { path: string; verifyToken: string | null } | null };
type DeliveryPage = { secretsUnreadable: boolean; webhook: string | null };
const whatsappPage = () => call<WhatsAppPage>(wsettings.overview, bm, { orgId: org, branchId: central }, null);
const deliveryPage = () => call<DeliveryPage>(dsettings.settings, bm, { orgId: org, branchId: central }, null);

/** What each private settings document held before sealing: the old handlers' plaintext. */
async function plantPlaintext() {
  await gateway();
  await privateDoc(central, 'razorpay').set({ keySecret: RZP.keySecret, webhookSecret: RZP.webhookSecret });
  await db.doc(`orgs/${org}/branches/${central}`).update({
    whatsapp: { enabled: true, phoneNumberId: WA.phoneNumberId, wabaId: WA.wabaId, displayPhone: null, verifiedName: null, hasAppSecret: true, language: 'en' },
  });
  await privateDoc(central, 'whatsapp').set({ accessToken: WA.accessToken, appSecret: WA.appSecret, verifyToken: 'verify-plain' });
  await delivery();
  await privateDoc(central, 'delivery').set({ couriers: { PORTER: { apiKey: PORTER_KEY } }, webhookToken: 'hook-plain' });
}

beforeEach(async () => {
  await resetEmulators();
  clearSwitchboardCache();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [bm, lib] = await Promise.all(['bm', 'lib'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  central = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  north = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NOR', name: 'North', address, contact })).branchId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: bm.email, roles: ['SENIOR_LIBRARIAN'], branchIds: [central, north] });
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: lib.email, roles: ['LIBRARIAN'], branchIds: [central] });
});
afterEach(() => vi.restoreAllMocks());

describe('stored secrets', () => {
  it('settings saved before sealing keep working, and the next save seals them with the same values', async () => {
    fakeMeta();
    await plantPlaintext();
    // Read as they are: by the loaders, the webhooks and the settings pages.
    expect((await loadCredentials(null, org, central)).keySecret).toBe(RZP.keySecret);
    expect((await razorpayHook(RZP.webhookSecret)).status).toBe(200);
    expect((await razorpayHook('forged')).status).toBe(401);
    expect(await loadConnection(org, central)).toMatchObject({ accessToken: WA.accessToken, appSecret: WA.appSecret, verifyToken: 'verify-plain' });
    expect((await whatsappHook(WA.appSecret)).status).toBe(200);
    expect((await courierConnection(org, central, 'PORTER')).apiKey).toBe(PORTER_KEY);
    expect((await deliveryHook('hook-plain')).status).toBe(200);
    expect((await call<{ webhook: string }>(dsettings.settings, bm, { orgId: org, branchId: central }, null)).webhook).toMatch(/&t=hook-plain$/);

    // Saved again with the secrets left blank (kept): now sealed, holding the same values.
    await gateway({ keySecret: '', webhookSecret: '' });
    await connect({ accessToken: '', appSecret: '' });
    await delivery({ couriers: { PORTER: { enabled: true, environment: 'TEST', apiKey: '' } } });
    const expected = {
      razorpay: { keySecret: RZP.keySecret, webhookSecret: RZP.webhookSecret },
      whatsapp: { accessToken: WA.accessToken, appSecret: WA.appSecret, verifyToken: 'verify-plain' },
      delivery: { 'couriers.PORTER.apiKey': PORTER_KEY, webhookToken: 'hook-plain' },
    } as const;
    for (const [name, fields] of Object.entries(expected)) {
      const snap = await privateDoc(central, name as keyof typeof expected).get();
      for (const [field, value] of Object.entries(fields)) {
        expect(isSealed(snap.get(field)), `${name} ${field}`).toBe(true);
        expect(readSecret(snap, field), `${name} ${field}`).toBe(value);
        expect(JSON.stringify(snap.data())).not.toContain(value);
      }
    }
    expect((await razorpayHook(RZP.webhookSecret)).status).toBe(200);
    expect((await whatsappHook(WA.appSecret)).status).toBe(200);
    expect((await deliveryHook('hook-plain')).status).toBe(200);
    expect((await deliveryHook('hook-wrong')).status).toBe(401);
    // Screens learn only that a secret is set (and the URLs a branch pastes into Meta and the courier, as before).
    const branch = (await db.doc(`orgs/${org}/branches/${central}`).get()).data()!;
    expect(JSON.stringify(branch)).not.toMatch(new RegExp([RZP.keySecret, RZP.webhookSecret, WA.accessToken, WA.appSecret, PORTER_KEY].join('|')));
    expect(branch.payments.razorpay.hasWebhookSecret).toBe(true);
  });

  it('a sealed value copied to another branch does not open there', async () => {
    await gateway();
    await gateway({}, north);
    await privateDoc(north, 'razorpay').set((await privateDoc(central, 'razorpay').get()).data()!);
    await expect(loadCredentials(null, org, north)).rejects.toThrow(/does not open/);
    expect(await failure(call(online.testGateway, sa, { orgId: org, branchId: north }, null))).toBe('INTERNAL');
    await expect(razorpayHook(RZP.webhookSecret, north)).rejects.toThrow(/does not open/);
    // Central, where they were sealed, is untouched.
    expect((await loadCredentials(null, org, central)).keySecret).toBe(RZP.keySecret);
  });
});

describe('saved secrets that no longer open (another key, or copied from elsewhere)', () => {
  it('the settings pages still open and say so, and saving them again, with what has to be entered again, recovers', async () => {
    fakeMeta();
    // Every branch secret sealed with a key that is not the functions' (the private settings documents carry it).
    await underAnotherKey(async () => {
      await gateway();
      await connect();
      await delivery();
    });
    // What uses a secret fails loudly: nothing that sends, charges or books takes an unreadable value for a missing one.
    await expect(loadCredentials(null, org, central)).rejects.toThrow(/does not open/);
    await expect(loadConnection(org, central)).rejects.toThrow(/does not open/);
    await expect(courierConnection(org, central, 'PORTER')).rejects.toThrow(/does not open/);

    // The pages open, flag it, and show no verify token or webhook URL (they can't be read).
    expect(await whatsappPage()).toMatchObject({ secretsUnreadable: true, webhook: { verifyToken: null } });
    expect(await deliveryPage()).toMatchObject({ secretsUnreadable: true, webhook: null });

    // Saving with the keys left blank asks again for each one that can't be read, and writes nothing.
    const before = await Promise.all((['razorpay', 'whatsapp', 'delivery'] as const).map(async (n) => (await privateDoc(central, n).get()).data()));
    await expect(connect({ accessToken: '', appSecret: '' })).rejects.toThrow(/^The saved access token can't be read any more\. Paste/);
    await expect(connect({ appSecret: '' })).rejects.toThrow(/^The saved app secret can't be read any more\. Paste/);
    await expect(gateway({ keySecret: '', webhookSecret: '' })).rejects.toThrow(/^The saved key secret and webhook secret can't be read any more\. Enter them again\.$/);
    await expect(gateway({ webhookSecret: '' })).rejects.toThrow(/^The saved webhook secret can't be read any more\. Enter it again\.$/);
    await expect(delivery({ couriers: { PORTER: { enabled: true, environment: 'TEST', apiKey: '' } } })).rejects.toThrow(/^The saved Porter API key can't be read any more\. Paste the Porter API key/);
    expect(await Promise.all((['razorpay', 'whatsapp', 'delivery'] as const).map(async (n) => (await privateDoc(central, n).get()).data()))).toEqual(before);

    // Entered again: saved under the functions' key. The verify token and the delivery webhook token, which no one
    // enters, are made anew; a courier left out of the save loses the key that can't be read.
    await connect();
    await gateway();
    await delivery({ couriers: {} });
    const page = await deliveryPage();
    expect(page.secretsUnreadable).toBe(false);
    const token = new URLSearchParams(page.webhook!.split('?')[1]).get('t')!;
    expect(token).toMatch(/^[0-9a-f]{36}$/);
    expect((await privateDoc(central, 'delivery').get()).get('couriers')).toEqual({});
    await delivery();

    const wa = await whatsappPage();
    expect(wa.secretsUnreadable).toBe(false);
    expect(wa.webhook!.verifyToken).toMatch(/^[0-9a-f]{32}$/);
    expect((await loadCredentials(null, org, central)).keySecret).toBe(RZP.keySecret);
    expect(await loadConnection(org, central)).toMatchObject({ accessToken: WA.accessToken, appSecret: WA.appSecret, verifyToken: wa.webhook!.verifyToken });
    expect((await courierConnection(org, central, 'PORTER')).apiKey).toBe(PORTER_KEY);
    expect((await deliveryPage()).webhook).toContain(`&t=${token}`);
    expect((await razorpayHook(RZP.webhookSecret)).status).toBe(200);
    expect((await whatsappHook(WA.appSecret)).status).toBe(200);
    expect((await deliveryHook(token)).status).toBe(200);
  });
});

describe('Aadhaar index during the move to keyed ids', () => {
  it('finds a duplicate under either id, and writes only keyed ids', async () => {
    const asha = await register('Asha', AADHAAR);
    expect((await index(aadhaarKey(org, AADHAAR)).get()).get('memberId')).toBe(asha);
    expect((await index(legacyAadhaarKey(org, AADHAAR)).get()).exists).toBe(false);

    // Her entry as the code before wrote it: the old unkeyed id only. It still blocks the number.
    const toLegacy = async () => {
      await index(aadhaarKey(org, AADHAAR)).delete();
      await index(legacyAadhaarKey(org, AADHAAR)).set({ memberId: asha });
    };
    await toLegacy();
    expect(await failure(register('Asha again', '2341 2341 2346'))).toBe('DUPLICATE_AADHAAR');

    // Saving her with the same number moves the entry to the keyed id.
    const phone = (await db.doc(`orgs/${org}/members/${asha}`).get()).get('phone') as string;
    const base = { orgId: org, memberId: asha, fullName: 'Asha', dob: '1990-05-01', phone };
    await call(members.update, lib, { ...base, aadhaar: AADHAAR });
    expect((await index(aadhaarKey(org, AADHAAR)).get()).get('memberId')).toBe(asha);
    expect((await index(legacyAadhaarKey(org, AADHAAR)).get()).exists).toBe(false);
    expect(await failure(register('Asha again', AADHAAR))).toBe('DUPLICATE_AADHAAR');

    // A new number frees the old one, whichever id its entry had.
    await toLegacy();
    await call(members.update, lib, { ...base, aadhaar: '499118665246' });
    expect((await db.collection(`orgs/${org}/aadhaarIndex`).get()).docs.map((d) => d.id)).toEqual([aadhaarKey(org, '499118665246')]);
    const ravi = await register('Ravi', AADHAAR);
    expect((await index(aadhaarKey(org, AADHAAR)).get()).get('memberId')).toBe(ravi);
  });
});

describe('the one-off migration (tools/sealing.ts)', () => {
  it('seals plaintext secrets and re-keys the index: a dry run first, safe to run again, refused with another key', async () => {
    fakeMeta();
    await plantPlaintext();
    await gateway({}, north); // sealed by the functions since the deploy: what the run checks its key against
    await privateDoc(central, 'razorpay').update({ note: 'kept as it is' });
    const asha = await register('Asha', AADHAAR);
    const ravi = await register('Ravi', '499118665246');
    await register('Meera');
    // Asha's entry from before keying; Ravi's already keyed; an entry no member accounts for.
    await index(aadhaarKey(org, AADHAAR)).delete();
    await index(legacyAadhaarKey(org, AADHAAR)).set({ memberId: asha });
    await index('0'.repeat(64)).set({ memberId: 'gone' });
    const snapshot = async () =>
      JSON.stringify(
        await Promise.all([
          ...(['razorpay', 'whatsapp', 'delivery'] as const).map(async (n) => (await privateDoc(central, n).get()).data()),
          db
            .collection(`orgs/${org}/aadhaarIndex`)
            .get()
            .then((s) => s.docs.map((d) => [d.id, d.data()])),
        ]),
      );
    const before = await snapshot();

    const dry = await sealStoredSecrets({ apply: false });
    expect(dry).toMatchObject({
      orgs: 1,
      branches: 2,
      keyChecked: 2,
      sealed: 7,
      alreadySealed: 2,
      unknownFields: [`orgs/${org}/branches/${central}/private/razorpay note`],
      members: 2,
      rekeyed: 1,
      legacyRemoved: 1,
      indexDone: 1,
      conflicts: [],
      strays: 1,
    });
    expect(await snapshot()).toBe(before);

    // A key other than the functions' writes nothing.
    const key = process.env.STORIES_SEALING_KEY;
    process.env.STORIES_SEALING_KEY = randomBytes(32).toString('base64');
    try {
      await expect(sealStoredSecrets({ apply: true })).rejects.toThrow(/not their key/);
    } finally {
      process.env.STORIES_SEALING_KEY = key;
    }
    expect(await snapshot()).toBe(before);

    const lines: string[] = [];
    expect(await sealStoredSecrets({ apply: true, pageSize: 1, log: (l) => lines.push(l) })).toMatchObject({ sealed: 7, rekeyed: 1, legacyRemoved: 1, indexDone: 1, strays: 1 });
    expect(lines).toEqual([`orgs/${org}: 7 secrets sealed, 1 index entries written under the keyed id, 1 old entries removed`]);
    const razorpay = await privateDoc(central, 'razorpay').get();
    expect([isSealed(razorpay.get('keySecret')), razorpay.get('note')]).toEqual([true, 'kept as it is']);
    expect((await loadCredentials(null, org, central)).keySecret).toBe(RZP.keySecret);
    expect(await loadConnection(org, central)).toMatchObject({ accessToken: WA.accessToken, appSecret: WA.appSecret, verifyToken: 'verify-plain' });
    expect((await courierConnection(org, central, 'PORTER')).apiKey).toBe(PORTER_KEY);
    expect(isSealed((await privateDoc(central, 'delivery').get()).get('webhookToken'))).toBe(true);
    expect((await deliveryHook('hook-plain')).status).toBe(200);
    expect((await index(aadhaarKey(org, AADHAAR)).get()).get('memberId')).toBe(asha);
    expect((await index(legacyAadhaarKey(org, AADHAAR)).get()).exists).toBe(false);
    expect((await index(aadhaarKey(org, '499118665246')).get()).get('memberId')).toBe(ravi);
    expect(await failure(register('Asha again', AADHAAR))).toBe('DUPLICATE_AADHAAR');

    expect(await sealStoredSecrets({ apply: true })).toMatchObject({ keyChecked: 9, sealed: 0, alreadySealed: 9, rekeyed: 0, legacyRemoved: 0, indexDone: 2 });
  });

  it('writes nothing until it can check its key: the maintenance job seals a check value for that', async () => {
    const asha = await register('Asha', AADHAAR);
    await index(aadhaarKey(org, AADHAAR)).delete();
    await index(legacyAadhaarKey(org, AADHAAR)).set({ memberId: asha });
    const legacyThere = async () => (await index(legacyAadhaarKey(org, AADHAAR)).get()).exists;

    // Right after the deploy nothing is sealed yet: a dry run counts, --apply is refused.
    expect(await sealStoredSecrets({ apply: false })).toMatchObject({ keyChecked: 0, rekeyed: 1, legacyRemoved: 1 });
    await expect(sealStoredSecrets({ apply: true })).rejects.toThrow(/Nothing the functions have sealed yet .* nothing was written/);
    expect(await legacyThere()).toBe(true);

    // The maintenance job seals the check value once; running again leaves it as it is.
    await writeSealingCheck();
    const check = (await sealingCheckRef().get()).get('value') as string;
    expect(isSealed(check)).toBe(true);
    await writeSealingCheck();
    expect((await sealingCheckRef().get()).get('value')).toBe(check);

    // A key other than the functions' is refused on the check value alone.
    await underAnotherKey(() => expect(sealStoredSecrets({ apply: true })).rejects.toThrow(/does not open platform\/sealingCheck, which the functions sealed: it is not their key/));
    expect(await legacyThere()).toBe(true);

    // With the key proven, a value the functions sealed that still does not open was copied or changed: said so.
    await gateway();
    const copied = (await privateDoc(central, 'razorpay').get()).data()!;
    await privateDoc(north, 'razorpay').set(copied);
    await expect(sealStoredSecrets({ apply: true })).rejects.toThrow(`orgs/${org}/branches/${north}/private/razorpay keySecret does not open with the functions' key`);
    expect(await legacyThere()).toBe(true);
    await privateDoc(north, 'razorpay').delete();

    expect(await sealStoredSecrets({ apply: true })).toMatchObject({ keyChecked: 3, rekeyed: 1, legacyRemoved: 1 });
    expect(await legacyThere()).toBe(false);
    expect((await index(aadhaarKey(org, AADHAAR)).get()).get('memberId')).toBe(asha);
  });

  it("seals the check value again when the functions' key changed", async () => {
    await writeSealingCheck();
    const first = (await sealingCheckRef().get()).get('value') as string;
    // The functions now hold another key: the old check value does not open, and is replaced with one that does.
    await underAnotherKey(async () => {
      const old = await sealingCheckRef().get();
      expect(() => opensSealingCheck(old)).toThrow(SealedValueError);
      await writeSealingCheck();
      expect(opensSealingCheck(await sealingCheckRef().get())).toBe(true);
    });
    const now = await sealingCheckRef().get();
    expect(now.get('value')).not.toBe(first);
    // Under the first key again, it is the new value that does not open.
    expect(() => opensSealingCheck(now)).toThrow(SealedValueError);
  });

  it('leaves an index entry that names another member for someone to look at', async () => {
    const asha = await register('Asha', AADHAAR);
    const ravi = await register('Ravi');
    // Ravi's private number says the same as Asha's (it can't happen through the app; data from elsewhere might).
    await db.doc(`orgs/${org}/members/${ravi}/private/aadhaar`).set({ number: AADHAAR });
    // Data no function has run on (nothing sealed to check the key against): written only when asked to.
    const counts = await sealStoredSecrets({ apply: true, allowUncheckedKey: true });
    expect(counts).toMatchObject({ members: 2, conflicts: [`orgs/${org}/members/${ravi}`], indexDone: 1, rekeyed: 0 });
    expect((await index(aadhaarKey(org, AADHAAR)).get()).get('memberId')).toBe(asha);
  });
});
