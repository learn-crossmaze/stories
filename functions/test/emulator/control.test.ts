import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../src/core/firebase.js';
import * as enquiries from '../../src/enquiries/enquiries.js';
import * as incidents from '../../src/incidents/incidents.js';
import * as branches from '../../src/organization/branches.js';
import * as control from '../../src/organization/control.js';
import * as orgs from '../../src/organization/orgs.js';
import * as staff from '../../src/organization/staff.js';
import * as stock from '../../src/stock/items.js';
import { address, auditEntries, call, contact, createUser, expectDetailsApart, failure, resetEmulators, type TestUser } from './helpers.js';

// Master Control's own settings (core/control.ts, organization/control.ts; D95): who may change them, at the whole
// organisation and at a branch, what the server then works with (incident types, where enquiries hear of the library,
// why they are lost, GST rates), "Use organisation value", replays, a save made over another and the audit entries.
// Synthetic data only.

let sa: TestUser, owner: TestUser, branchOwner: TestUser, hr: TestUser, lib: TestUser, stranger: TestUser;
let org: string, cen: string, nth: string;

type Section = { org: Record<string, unknown>; branch: Record<string, unknown> | null; effective: Record<string, unknown>; version: number; standard: Record<string, unknown> };
type Read = { branchId: string | null; sections: Record<string, Section> };

const read = (by: TestUser, branchId: string | null = null) => call<Read>(control.get, by, { orgId: org, branchId }, null);
const save = (by: TestUser, input: Record<string, unknown>, requestId?: string) =>
  call<{ version: number; values: Record<string, unknown> }>(control.set, by, { orgId: org, branchId: null, values: {}, reset: [], expectedVersion: 0, ...input }, requestId);
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (e: { details?: { reason?: string; issues?: { path: string }[] }; message: string }) => ({ reason: e.details?.reason, message: e.message, paths: (e.details?.issues ?? []).map((i) => i.path) }),
  );

beforeEach(async () => {
  await resetEmulators();
  sa = await createUser('sa@stories.test', { superAdmin: true });
  [owner, branchOwner, hr, lib, stranger] = await Promise.all(['owner', 'bo', 'hr', 'lib', 'stranger'].map((n) => createUser(`${n}@stories.test`)));
  org = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Stories Corporate', type: 'CORPORATE' })).orgId;
  cen = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'CEN', name: 'Central', address, contact })).branchId;
  nth = (await call<{ branchId: string }>(branches.create, sa, { orgId: org, code: 'NTH', name: 'North', address, contact })).branchId;
  const give = (u: TestUser, roles: string[], branchIds: string[]) => call(staff.setRoles, sa, { reason: 'Given for the test', orgId: org, email: u.email, roles, branchIds });
  await give(owner, ['BRANCH_OWNER'], ['*']);
  await give(branchOwner, ['BRANCH_OWNER'], [cen]);
  await give(hr, ['HR_ADMIN'], ['*']);
  await give(lib, ['LIBRARIAN'], [cen]);
  // Someone of another organisation, with every right there.
  const other = (await call<{ orgId: string }>(orgs.create, sa, { name: 'Another franchise', type: 'FRANCHISE' })).orgId;
  await call(staff.setRoles, sa, { reason: 'Given for the test', orgId: other, email: stranger.email, roles: ['BRANCH_OWNER'], branchIds: ['*'] });
});

describe('Master Control: the organisation section', () => {
  it('an Owner sets the registered name, head office address, PAN and TAN; others may not', async () => {
    const values = {
      legalName: 'Stories Learning Pvt Ltd',
      addressLine1: '12 MG Road',
      city: 'Bengaluru',
      state: 'Karnataka',
      pincode: '560001',
      phone: '+91 80 4000 1234',
      email: 'office@stories.test',
      pan: 'aaacs1234k',
      tan: 'BLRS12345C',
    };
    expect(await failure(save(branchOwner, { section: 'organisation', values }))).toBe('FORBIDDEN');
    expect(await failure(save(hr, { section: 'organisation', values }))).toBe('FORBIDDEN');
    expect(await failure(save(lib, { section: 'organisation', values }))).toBe('FORBIDDEN');
    expect(await failure(save(stranger, { section: 'organisation', values }))).toBe('FORBIDDEN');
    expect(await failure(read(lib))).toBe('FORBIDDEN');

    // A plain-words refusal at the field it is about.
    const bad = await refusal(save(owner, { section: 'organisation', values: { ...values, pan: 'ABC' } }));
    expect(bad).toMatchObject({ reason: 'INVALID_INPUT', paths: ['values.pan'] });
    expect(bad.message).toContain('PAN like AAAPL1234C');
    expect(await refusal(save(owner, { section: 'organisation', values: { colour: 'teal' } }))).toMatchObject({ reason: 'INVALID_INPUT', paths: ['values.colour'] });
    expect(await refusal(save(owner, { section: 'organisation' }))).toMatchObject({ reason: 'INVALID_INPUT', message: 'Nothing was changed.' });

    const requestId = randomUUID();
    const first = await save(owner, { section: 'organisation', values }, requestId);
    expect(first.version).toBe(1);
    // A replay answers the same and stores nothing more.
    expect(await save(owner, { section: 'organisation', values }, requestId)).toEqual(first);
    expect(await auditEntries(org, 'config.control')).toHaveLength(1);
    const mine = (await read(owner)).sections.organisation;
    expect(mine.org).toMatchObject({ pan: 'AAACS1234K', tan: 'BLRS12345C', city: 'Bengaluru' });
    expect(mine.effective).toMatchObject({ pan: 'AAACS1234K', addressLine2: '' });
    expect(mine.version).toBe(1);
    // Settings are read by every audit reader (no private values in them).
    const [entry] = await expectDetailsApart(org, 'config.control', null);
    expect(entry).toMatchObject({ entityType: 'config', entityId: 'organisation', actorUid: owner.uid, before: {}, after: { pan: 'AAACS1234K' } });

    // "Use standard setting" takes the organisation's own value away.
    await save(owner, { section: 'organisation', reset: ['tan'], expectedVersion: 1 });
    expect((await read(owner)).sections.organisation.org).not.toHaveProperty('tan');
  });

  it('a save made from an older version is refused, so two people at once never undo each other', async () => {
    const answers = await Promise.allSettled([save(owner, { section: 'security', values: { keepSignedInDays: 7 } }), save(sa, { section: 'security', values: { keepSignedInDays: 14 } })]);
    expect(answers.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    const refused = answers.find((a) => a.status === 'rejected') as PromiseRejectedResult;
    expect((refused.reason as { details: { reason: string } }).details.reason).toBe('CHANGED_MEANWHILE');
    expect((await read(owner)).sections.security.version).toBe(1);
    expect(await auditEntries(org, 'config.control')).toHaveLength(1);
    expect(await failure(save(owner, { section: 'security', values: { notKeptHours: 13 }, expectedVersion: 1 }))).toBe('INVALID_INPUT');
  });
});

describe('Master Control: a branch’s own values', () => {
  it('a branch keeps its own menu links; the other branch keeps the organisation’s; "Use organisation value" clears them', async () => {
    const orgLinks = [{ name: 'Zoho Mail', url: 'https://mail.zoho.in' }];
    await save(owner, { section: 'externalApps', values: { links: orgLinks } });
    const own = [{ name: 'Branch drive', url: 'https://drive.google.com/central' }];
    expect(await failure(save(branchOwner, { section: 'externalApps', branchId: cen, values: { links: own } }))).toBe('FORBIDDEN');
    expect(await failure(save(owner, { section: 'externalApps', branchId: cen, values: { links: [{ name: 'Plain', url: 'http://example.test' }] } }))).toBe('INVALID_INPUT');
    // Only the fields a branch may set.
    expect(await refusal(save(owner, { section: 'security', branchId: cen, values: { keepSignedInDays: 1 } }))).toMatchObject({
      reason: 'INVALID_INPUT',
      message: expect.stringContaining('same at every branch'),
    });
    expect(await failure(save(owner, { section: 'externalApps', branchId: 'no_such_branch', values: { links: own } }))).toBe('NOT_FOUND');

    const requestId = randomUUID();
    await save(owner, { section: 'externalApps', branchId: cen, values: { links: own } }, requestId);
    await save(owner, { section: 'externalApps', branchId: cen, values: { links: own } }, requestId);
    const atCen = (await read(owner, cen)).sections.externalApps;
    expect(atCen).toMatchObject({ branch: { links: own }, org: { links: orgLinks }, effective: { links: own }, version: 1 });
    expect((await read(owner, nth)).sections.externalApps).toMatchObject({ branch: {}, effective: { links: orgLinks }, version: 0 });
    const [entry] = await expectDetailsApart(org, 'config.control.branch', null);
    expect(entry).toMatchObject({ branchId: cen, entityId: 'externalApps', before: {}, after: { links: own } });

    await save(owner, { section: 'externalApps', branchId: cen, reset: ['links'], expectedVersion: 1 });
    expect((await read(owner, cen)).sections.externalApps.effective).toEqual({ links: orgLinks });
    expect(await auditEntries(org, 'config.control.branch')).toHaveLength(2);

    await call(branches.archive, sa, { orgId: org, branchId: nth, reason: 'Closed for good' });
    expect(await failure(save(owner, { section: 'externalApps', branchId: nth, values: { links: own } }))).toBe('BRANCH_ARCHIVED');
  });

  it('two branches saved at the same time both keep their own', async () => {
    await Promise.all([cen, nth].map((b) => save(owner, { section: 'externalApps', branchId: b, values: { links: [{ name: `Drive ${b.slice(0, 4)}`, url: `https://drive.example.test/${b}` }] } })));
    const stored = (await db.doc(`orgs/${org}/config/control`).get()).get('branches') as Record<string, { externalApps: { links: unknown[] } }>;
    expect(stored[cen].externalApps.links).toHaveLength(1);
    expect(stored[nth].externalApps.links).toHaveLength(1);
  });
});

describe('Master Control: lists that were fixed in code', () => {
  const incidentFields = (kind: string) => ({
    occurredOn: '2026-12-01',
    occurredAt: '',
    place: 'Reading room',
    kind,
    severity: 'LOW',
    people: [],
    description: 'A shelf came loose and fell on the floor.',
    actionTaken: '',
  });

  it('incident types: added ones can be used, one switched off can’t be chosen for a new incident but stays on the old', async () => {
    const before = (await read(owner)).sections.incidents.effective.kinds as { key: string; off: boolean }[];
    expect(before.map((k) => k.key)).toEqual(['INJURY', 'DAMAGE', 'THEFT', 'COMPLAINT', 'SAFETY', 'OTHER']);
    const { incidentId } = await call<{ incidentId: string }>(incidents.record, lib, { orgId: org, branchId: cen, ...incidentFields('SAFETY') });
    expect(await failure(call(incidents.record, lib, { orgId: org, branchId: cen, ...incidentFields('FLOOD') }))).toBe('INVALID_INPUT');

    const kinds = [...before.map((k) => ({ key: k.key, label: '', off: k.key === 'SAFETY' })), { key: '', label: 'Water leak', off: false }];
    const saved = await save(owner, { section: 'incidents', values: { kinds } });
    const list = saved.values.kinds as { key: string; label: string; off: boolean }[];
    expect(list.at(-1)).toEqual({ key: 'WATER_LEAK', label: 'Water leak', off: false });

    await call(incidents.record, lib, { orgId: org, branchId: cen, ...incidentFields('WATER_LEAK') });
    const off = await refusal(call(incidents.record, lib, { orgId: org, branchId: cen, ...incidentFields('SAFETY') }));
    expect(off).toMatchObject({ reason: 'INVALID_INPUT', paths: ['kind'], message: 'Choose an incident type from the list.' });
    // The incident that has it keeps it when changed.
    await call(incidents.update, lib, { orgId: org, incidentId, ...incidentFields('SAFETY'), place: 'Entrance' });

    // A type records use can be switched off, never taken out; at least one stays on; no name twice.
    expect(await refusal(save(owner, { section: 'incidents', values: { kinds: list.filter((k) => k.key !== 'WATER_LEAK') }, expectedVersion: 1 }))).toMatchObject({
      message: expect.stringContaining('switched off, not taken out'),
    });
    expect(await refusal(save(owner, { section: 'incidents', values: { kinds: list.map((k) => ({ ...k, off: true })) }, expectedVersion: 1 }))).toMatchObject({
      message: 'Keep at least one choice switched on.',
    });
    expect(await refusal(save(owner, { section: 'incidents', values: { kinds: [...list, { key: '', label: 'water LEAK', off: false }] }, expectedVersion: 1 }))).toMatchObject({
      reason: 'INVALID_INPUT',
      paths: ['values.kinds'],
    });
  });

  it('enquiry sources and lost reasons come from the organisation’s lists', async () => {
    const base = (await read(owner)).sections.enquiryLists.effective as { sources: { key: string }[]; lostReasons: { key: string }[] };
    await save(owner, {
      section: 'enquiryLists',
      values: {
        sources: [...base.sources.map((c) => ({ key: c.key, label: '', off: c.key === 'QR' })), { key: '', label: 'Book fair', off: false }],
        lostReasons: [...base.lostReasons.map((c) => ({ key: c.key, label: '', off: false })), { key: '', label: 'Moved away', off: false }],
      },
    });
    const create = (source: string) => call<{ enquiryId: string }>(enquiries.create, owner, { orgId: org, branchId: cen, source, name: 'Meera Pillai', phone: '98765 11111', allowDuplicate: true });
    expect(await refusal(create('QR'))).toMatchObject({ reason: 'INVALID_INPUT', paths: ['source'] });
    const { enquiryId } = await create('BOOK_FAIR');
    expect((await db.doc(`orgs/${org}/enquiries/${enquiryId}`).get()).get('source')).toBe('BOOK_FAIR');
    expect(await refusal(call(enquiries.setStatus, owner, { orgId: org, enquiryId, status: 'LOST', lostReason: 'NO_SUCH_REASON' }))).toMatchObject({ paths: ['lostReason'] });
    await call(enquiries.setStatus, owner, { orgId: org, enquiryId, status: 'LOST', lostReason: 'MOVED_AWAY' });
    const overview = await call<{ bySource: { source: string; created: number; lost: number }[] }>(enquiries.overview, owner, { orgId: org, branchId: cen }, null);
    expect(overview.bySource.find((s) => s.source === 'BOOK_FAIR')).toMatchObject({ created: 1, lost: 1 });
  });

  it('GST rates: a stock item takes a rate from the list only', async () => {
    const item = (gstRateBps: number) => ({ orgId: org, sku: 'BM-01', name: 'Bookmark', category: 'MERCHANDISE', unit: 'piece', priceMinor: 2000, gstRateBps, hsn: '', forSale: true, lowLevel: 0 });
    await save(owner, { section: 'gstRates', values: { rates: [1800, 0, 500, 4000] } });
    expect((await read(owner)).sections.gstRates.effective.rates).toEqual([0, 500, 1800, 4000]);
    expect(await refusal(call(stock.saveItem, owner, item(1200)))).toMatchObject({ reason: 'INVALID_INPUT', paths: ['gstRateBps'] });
    await call(stock.saveItem, owner, item(1800));
    expect(await failure(save(owner, { section: 'gstRates', values: { rates: [500, 500] }, expectedVersion: 1 }))).toBe('INVALID_INPUT');
  });
});

describe('Master Control → Staff details (docs/DECISIONS.md D144)', () => {
  const docs = { photo: 'REQUIRED', aadhaar: 'REQUIRED', 'pan-card': 'OFF', 'address-proof': 'REQUIRED', 'bank-proof': 'OPTIONAL', education: 'OFF' };

  it('is HR’s: HR (and an Owner) change it, Master Control alone doesn’t give it, others may not; audited and replayed', async () => {
    expect(await failure(save(lib, { section: 'staff', values: { joiningLinkDays: 5 } }))).toBe('FORBIDDEN');
    expect(await failure(save(stranger, { section: 'staff', values: { joiningLinkDays: 5 } }))).toBe('FORBIDDEN');
    // HR reads only the Staff section, not the rest of Master Control.
    expect(Object.keys((await read(hr)).sections)).toEqual(['staff']);
    expect(await refusal(save(hr, { section: 'staff', values: { joiningLinkDays: 45 } }))).toMatchObject({ reason: 'INVALID_INPUT', paths: ['values.joiningLinkDays'] });
    expect(await refusal(save(hr, { section: 'staff', values: { idDetails: { aadhaar: 'SOMETIMES' } } }))).toMatchObject({ reason: 'INVALID_INPUT' });
    const requestId = randomUUID();
    const values = { joiningLinkDays: 5, idDetails: { aadhaar: 'REQUIRED', pan: 'OPTIONAL', bank: 'REQUIRED', uan: 'OFF', esiNumber: 'OFF' } };
    expect(await save(hr, { section: 'staff', values }, requestId)).toMatchObject({ version: 1 });
    expect(await save(hr, { section: 'staff', values }, requestId)).toMatchObject({ version: 1 });
    expect((await read(owner)).sections.staff.effective).toMatchObject(values);
    const entries = (await auditEntries(org, 'config.control')).filter((a) => a.entityId === 'staff');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorUid: hr.uid });
  });

  it('a branch has its own joining documents (set by HR, not the branch’s owner), never its own ID details', async () => {
    expect(await refusal(save(hr, { section: 'staff', branchId: cen, values: { idDetails: { aadhaar: 'OFF', pan: 'OFF', bank: 'OFF', uan: 'OFF', esiNumber: 'OFF' } } }))).toMatchObject({
      reason: 'INVALID_INPUT',
      paths: ['values.idDetails'],
    });
    // HR settings count only with every branch.
    expect(await failure(save(branchOwner, { section: 'staff', branchId: cen, values: { joiningDocuments: docs } }))).toBe('FORBIDDEN');
    await save(hr, { section: 'staff', branchId: cen, values: { joiningDocuments: docs } });
    expect((await read(hr, cen)).sections.staff.effective.joiningDocuments).toEqual(docs);
    expect((await read(hr, nth)).sections.staff.effective.joiningDocuments).toMatchObject({ 'pan-card': 'OPTIONAL', education: 'OPTIONAL' });
  });
});
