import { createHash, randomBytes } from 'node:crypto';

import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { afterEach, describe, expect, it } from 'vitest';

import { aadhaarKey, legacyAadhaarKey } from '../../src/core/aadhaar.js';
import { inputHash, legacyInputHash } from '../../src/core/callable.js';
import { db } from '../../src/core/firebase.js';
import { inspectSecret, isSealed, keyedDigest, openSecret, readSecret, SEALING_KEY, SealedValueError, sealSecret } from '../../src/core/secrets.js';
import * as deployed from '../../src/index.js';

// vitest.config.ts gives each run a fresh key; tests that change it put it back.
const RUN_KEY = process.env.STORIES_SEALING_KEY!;
afterEach(() => {
  process.env.STORIES_SEALING_KEY = RUN_KEY;
});

const ref = db.doc('orgs/o1/branches/b1/private/razorpay');
/** A stored document as Firestore hands it over, for readSecret. */
const snapOf = (data: Record<string, unknown>, at = ref) =>
  ({ ref: at, get: (field: string) => field.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], data) }) as unknown as DocumentSnapshot;

/** The sealed value with one byte changed at `at` (counted in the decoded bytes: IV, then tag, then ciphertext). */
function flip(sealed: string, at: number) {
  const buf = Buffer.from(sealed.slice(3), 'base64');
  buf[at] ^= 1;
  return `v1:${buf.toString('base64')}`;
}

describe('sealing secrets', () => {
  it('seals with a version prefix and a fresh IV each time, and opens again only where it belongs', () => {
    const a = sealSecret('sekret-123', ref, 'keySecret');
    const b = sealSecret('sekret-123', ref, 'keySecret');
    expect(a).toMatch(/^v1:[A-Za-z0-9+/]+=*$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('sekret');
    expect(isSealed(a)).toBe(true);
    expect(openSecret(a, ref, 'keySecret')).toBe('sekret-123');
    expect(openSecret(b, ref, 'keySecret')).toBe('sekret-123');
    // Another field, another branch, another organization: the same ciphertext does not open.
    expect(() => openSecret(a, ref, 'webhookSecret')).toThrow(/does not open/);
    expect(() => openSecret(a, db.doc('orgs/o1/branches/b2/private/razorpay'), 'keySecret')).toThrow(/does not open/);
    expect(() => openSecret(a, db.doc('orgs/o2/branches/b1/private/razorpay'), 'keySecret')).toThrow(/does not open/);
    // The error names the place, never the value.
    expect(() => openSecret(a, ref, 'webhookSecret')).toThrow('orgs/o1/branches/b1/private/razorpay');
  });

  it('refuses a value that was changed: IV, tag or ciphertext, or cut short', () => {
    const sealed = sealSecret('sekret-123', ref, 'keySecret');
    for (const at of [0, 11, 12, 27, 28, 30]) expect(() => openSecret(flip(sealed, at), ref, 'keySecret'), `byte ${at}`).toThrow(/does not open/);
    expect(() => openSecret('v1:AAAA', ref, 'keySecret')).toThrow(/damaged/);
    expect(() => openSecret(`${sealed}AAAA`, ref, 'keySecret')).toThrow(/damaged/);
    expect(() => openSecret(`${sealed.slice(0, 10)} ${sealed.slice(10)}`, ref, 'keySecret')).toThrow(/damaged/);
  });

  it('opens nothing with another key, and refuses a missing or malformed key', () => {
    const sealed = sealSecret('sekret-123', ref, 'keySecret');
    process.env.STORIES_SEALING_KEY = randomBytes(32).toString('base64');
    expect(() => openSecret(sealed, ref, 'keySecret')).toThrow(/does not open/);
    process.env.STORIES_SEALING_KEY = RUN_KEY;
    expect(openSecret(sealed, ref, 'keySecret')).toBe('sekret-123');

    process.env.STORIES_SEALING_KEY = '';
    expect(() => sealSecret('x', ref, 'keySecret')).toThrow(/STORIES_SEALING_KEY is not set/);
    delete process.env.STORIES_SEALING_KEY;
    expect(() => keyedDigest('x', 'test')).toThrow(/STORIES_SEALING_KEY is not set/);
    for (const bad of [randomBytes(16).toString('base64'), `${RUN_KEY.slice(0, 20)}!${RUN_KEY.slice(21)}`, RUN_KEY.replace('=', '')]) {
      process.env.STORIES_SEALING_KEY = bad;
      expect(() => sealSecret('x', ref, 'keySecret'), bad).toThrow(/must be 32 bytes/);
    }
    // Spaces or a line break around it (pasted, or read from a file) are fine.
    process.env.STORIES_SEALING_KEY = ` ${RUN_KEY}\n`;
    expect(openSecret(sealed, ref, 'keySecret')).toBe('sekret-123');
  });

  it('reads a field: sealed values opened, plaintext from before sealing as it is, nothing as null', () => {
    const delivery = db.doc('orgs/o1/branches/b1/private/delivery');
    const doc = snapOf({
      keySecret: sealSecret('sekret-123', ref, 'keySecret'),
      webhookSecret: 'whsec-plain',
      empty: '',
      none: null,
    });
    expect(readSecret(doc, 'keySecret')).toBe('sekret-123');
    expect(isSealed('whsec-plain')).toBe(false);
    expect(readSecret(doc, 'webhookSecret')).toBe('whsec-plain');
    for (const f of ['empty', 'none', 'missing']) expect(readSecret(doc, f), f).toBeNull();
    // A nested field (a courier's key) is bound to its full path.
    const courier = snapOf({ couriers: { PORTER: { apiKey: sealSecret('porter-key', delivery, 'couriers.PORTER.apiKey') } } }, delivery);
    expect(readSecret(courier, 'couriers.PORTER.apiKey')).toBe('porter-key');
    // A sealed value moved to another document does not open there.
    expect(() => readSecret(snapOf({ keySecret: doc.get('keySecret') }, delivery), 'keySecret')).toThrow(/does not open/);
  });

  it('inspects a field for a settings page or save: a value that does not open counts as missing, a missing key still fails', () => {
    const sealed = sealSecret('sekret-123', ref, 'keySecret');
    const doc = snapOf({ keySecret: sealed, webhookSecret: 'whsec-plain', moved: sealed, damaged: 'v1:AAAA' });
    expect(inspectSecret(doc, 'keySecret')).toEqual({ value: 'sekret-123', unopenable: false });
    expect(inspectSecret(doc, 'webhookSecret')).toEqual({ value: 'whsec-plain', unopenable: false });
    expect(inspectSecret(doc, 'missing')).toEqual({ value: null, unopenable: false });
    // Sealed for another field, damaged, or sealed with another key: there, but it has to be entered again.
    expect(inspectSecret(doc, 'moved')).toEqual({ value: null, unopenable: true });
    expect(inspectSecret(doc, 'damaged')).toEqual({ value: null, unopenable: true });
    process.env.STORIES_SEALING_KEY = randomBytes(32).toString('base64');
    expect(inspectSecret(doc, 'keySecret')).toEqual({ value: null, unopenable: true });
    expect(() => openSecret(sealed, ref, 'keySecret')).toThrow(SealedValueError);
    // No key at all is a deployment fault, never a value to enter again: it is not taken for "does not open".
    delete process.env.STORIES_SEALING_KEY;
    expect(() => openSecret(sealed, ref, 'keySecret')).toThrow(/STORIES_SEALING_KEY is not set/);
    expect(() => inspectSecret(doc, 'keySecret')).toThrow(/STORIES_SEALING_KEY is not set/);
    // Plaintext from before sealing needs no key to be read.
    expect(inspectSecret(doc, 'webhookSecret')).toEqual({ value: 'whsec-plain', unopenable: false });
  });
});

describe('keyed digests', () => {
  it('give the same digest for the same value and purpose, another for anything else, and change with the key', () => {
    const d = keyedDigest('234123412346', 'test');
    expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(keyedDigest('234123412346', 'test')).toBe(d);
    expect(keyedDigest('234123412347', 'test')).not.toBe(d);
    expect(keyedDigest('234123412346', 'other')).not.toBe(d);
    expect(d).not.toBe(createHash('sha256').update('234123412346').digest('hex'));
    process.env.STORIES_SEALING_KEY = randomBytes(32).toString('base64');
    expect(keyedDigest('234123412346', 'test')).not.toBe(d);
  });

  it('key the Aadhaar index: not the old plain SHA-256, which is still worked out for the lookup during the move', () => {
    const k = aadhaarKey('org1', '234123412346');
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(legacyAadhaarKey('org1', '234123412346')).toBe(createHash('sha256').update('org1:234123412346').digest('hex'));
    expect(k).not.toBe(legacyAadhaarKey('org1', '234123412346'));
    process.env.STORIES_SEALING_KEY = randomBytes(32).toString('base64');
    expect(aadhaarKey('org1', '234123412346')).not.toBe(k);
  });

  it("key a command's idempotency record (the same input in any key order), the old plain hash kept for replays", () => {
    const input = { orgId: 'o1', aadhaar: '234123412346', note: 'x' };
    const h = inputHash(input);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(inputHash({ note: 'x', aadhaar: '234123412346', orgId: 'o1' })).toBe(h);
    expect(inputHash({ ...input, aadhaar: '234123412347' })).not.toBe(h);
    const plain = createHash('sha256').update('{"aadhaar":"234123412346","note":"x","orgId":"o1"}').digest('hex');
    expect(legacyInputHash(input)).toBe(plain);
    expect(h).not.toBe(plain);
  });
});

describe('the deployed functions that need the key are bound to it', () => {
  const bound = (fn: unknown) => ((fn as { __endpoint?: { secretEnvironmentVariables?: { key: string }[] } }).__endpoint?.secretEnvironmentVariables ?? []).some((s) => s.key === SEALING_KEY.name);

  it('every router, webhook, the kiosk, the WhatsApp and email senders and the maintenance job; not the public website', () => {
    const needs = {
      api: deployed.api,
      admin: deployed.admin,
      catalogue: deployed.catalogue,
      inventory: deployed.inventory,
      members: deployed.members,
      billing: deployed.billing,
      circulation: deployed.circulation,
      hr: deployed.hr,
      razorpayWebhook: deployed.razorpayWebhook,
      whatsappWebhook: deployed.whatsappWebhook,
      deliveryWebhook: deployed.deliveryWebhook,
      // 2026-12-19: the check-in kiosk's calls open its sealed key and digest PINs (hr/kioskPublic.ts).
      kiosk: deployed.kiosk,
      'whatsapp.send': deployed.whatsapp.send,
      'email.send': deployed.email.send,
      'scheduled.maintenance': deployed.scheduled.maintenance,
    };
    for (const [name, fn] of Object.entries(needs)) expect(bound(fn), name).toBe(true);
    // Only where needed: these read no secret.
    for (const [name, fn] of Object.entries({ sitePublic: deployed.sitePublic, sitePages: deployed.sitePages })) expect(bound(fn), name).toBe(false);
  });
});
