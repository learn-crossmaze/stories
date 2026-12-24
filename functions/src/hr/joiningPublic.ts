// The website's joining page (apps/site/join, docs/HRMS.md §18, D144): a new joiner opens the link HR sent and fills
// in their own personal details, emergency contact, ID and bank details, and uploads their photo and documents,
// without signing in. GET /api/join?o=&l=&c= shows what the form asks for; POST /api/join uploads one file
// (`action: 'upload'`) or sends the form (`action: 'submit'`). Both reach the sitePublic function through a Hosting
// rewrite (joined in functions/src/index.ts, so the site module doesn't import this one).
//
// Anyone can call it, so: the link's code is checked in constant time against the keyed digest of its id
// (hr/joining.ts); every try counts against hourly limits per visitor and for everyone together (core/limits.ts, D21);
// a link that doesn't fit, has expired, was stopped or is used up says no more than "not available"; only what Master
// Control → Staff asks for is taken; files are checked by size and by their first bytes, never by what the browser
// says they are; the numbers are sealed (core/secrets.ts) the moment they arrive, and nothing reaches the employee
// record until HR accepts it.
import { randomUUID } from 'node:crypto';

import { FieldValue, type DocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type { Request } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { brandingOf, publicBranding } from '../core/branding.js';
import { clientOf } from '../core/callable.js';
import type { IdDetail, JoiningDocument } from '../core/control.js';
import { AppError } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { db } from '../core/firebase.js';
import { type Limit, take, visitorKey } from '../core/limits.js';
import { cachedModules, stateAt } from '../core/modules.js';
import { id } from '../core/schemas.js';
import { bucket, IMAGE_TYPES } from '../core/storage.js';
import { joiningLinkMachine } from '../machines/hr.js';
import { FILE_TYPES } from './documents.js';
import { bankFields, privateFields } from './employeePrivate.js';
import {
  JOINING_PERSONAL,
  type JoiningAsks,
  joiningCodeMatches,
  joiningFilesCol,
  joiningLinkRef,
  joiningValuesRef,
  linkStatusNow,
  MAX_JOINING_FILE_BYTES,
  MAX_JOINING_PHOTO_BYTES,
  OPEN_LINK,
  REQUIRED_PERSONAL,
  sealValues,
  tellSubmitted,
} from './joining.js';
import { storeNew } from './staged.js';

/** Tries per clock hour: from one visitor, and from everyone together across every library (far above real use). */
export const JOIN_LINK_LIMITS = { perVisitor: 60, all: 1200 } as const;
export const JOIN_LINK_KEYS = { all: 'join-link:all' } as const;

type Res = { status: (n: number) => Res; set: (k: string, v: string) => Res; json: (b: unknown) => void; send: (b?: unknown) => void };

/** The same answer whether the organization, the link, the code or the module is wrong, or the link no longer works. */
const UNAVAILABLE = 'This joining link is not available. Please ask HR for a new one.';

const link = z.object({ o: id, l: id, c: z.string().regex(/^[0-9a-f]{64}$/) });

const pick = <K extends keyof typeof privateFields>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, privateFields[k]])) as Pick<typeof privateFields, K>;
const ID_FIELDS = ['aadhaar', 'pan', 'uan', 'esiNumber'] as const;

const uploadBody = link.extend({
  action: z.literal('upload'),
  kind: z.enum(['photo', 'aadhaar', 'pan-card', 'address-proof', 'bank-proof', 'education']),
  fileName: z.string().trim().min(1).max(120),
  /** The file, base64 (at most 5 MB once decoded; checked again after decoding). */
  content: z
    .string()
    .min(1)
    .max(Math.ceil((MAX_JOINING_FILE_BYTES * 4) / 3) + 8),
});
const submitBody = link.extend({
  action: z.literal('submit'),
  details: z.strictObject(pick(JOINING_PERSONAL)),
  ids: z.strictObject(pick(ID_FIELDS)).default({ aadhaar: '', pan: '', uan: '', esiNumber: '' }),
  bank: z.strictObject(bankFields).nullable().default(null),
});
const postBody = z.discriminatedUnion('action', [uploadBody, submitBody]);

const parseBody = (req: Request) => {
  const b = req.body as unknown;
  if (typeof b === 'string') return JSON.parse(b) as unknown;
  if (Buffer.isBuffer(b)) return JSON.parse(b.toString('utf8')) as unknown;
  return b;
};

/** The link a request names, if the organization is open, the code is right and People is On where the person is. */
async function linkOf(o: string, l: string, c: string) {
  if (!joiningCodeMatches(l, c)) return null;
  const [org, found] = await db.getAll(db.doc(`orgs/${o}`), joiningLinkRef(o, l));
  if (!org.exists || org.get('status') !== 'ACTIVE' || !found.exists) return null;
  if (stateAt(await cachedModules(o), 'people', (found.get('branchId') as string | null | undefined) ?? null) !== 'ON') return null;
  return { org, link: found };
}

/** Counts this try; a full limit answers 429. */
async function counted(req: Request, res: Res) {
  const visitor: Limit = { key: `join-link:visitor:${visitorKey(req, 'join-link')}`, max: JOIN_LINK_LIMITS.perVisitor };
  const full = await take([visitor, { key: JOIN_LINK_KEYS.all, max: JOIN_LINK_LIMITS.all }]);
  if (full) res.status(429).json({ ok: false, error: 'Too many tries from here this hour. Please try again later.' });
  return !full;
}

/** What the form asks for: every personal detail (some required), and the ID, bank and documents Master Control asks. */
function formOf(linkDoc: DocumentSnapshot) {
  const asks = (linkDoc.get('asks') as JoiningAsks | undefined) ?? { ids: {}, documents: {} };
  return {
    personal: JOINING_PERSONAL.map((key) => ({ key, required: REQUIRED_PERSONAL.includes(key) })),
    ids: asks.ids,
    documents: asks.documents,
  };
}

const fileRows = (files: FirebaseFirestore.QuerySnapshot) =>
  files.docs.map((f) => ({ fileId: f.id, kind: f.get('kind') as string, fileName: f.get('fileName') as string, size: f.get('size') as number }));

/**
 * Records a link that is past its last day as expired (the People list then says so), in its own transaction: the
 * status is read again, so a form sent a moment before is left alone.
 */
async function recordExpired(o: string, l: string) {
  await db.runTransaction(async (tx) => {
    const fresh = await tx.get(joiningLinkRef(o, l));
    if (!fresh.exists || !OPEN_LINK.includes(fresh.get('status') as never) || linkStatusNow(fresh) !== 'EXPIRED') return;
    const employee = await tx.get(db.doc(`orgs/${o}/employees/${fresh.get('employeeId')}`));
    tx.update(fresh.ref, { status: joiningLinkMachine.assert(fresh.get('status') as string, 'EXPIRED'), updatedAt: FieldValue.serverTimestamp() });
    if (employee.exists && employee.get('joiningLink.linkId') === l) tx.update(employee.ref, { 'joiningLink.status': 'EXPIRED' });
  });
}

/** GET: what the form asks for while the link works; after that, only that it no longer does. The first open is recorded. */
async function show(req: Request, res: Res) {
  res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
  const parsed = link.safeParse(req.query);
  if (!parsed.success) return res.status(404).json({ ok: false, error: UNAVAILABLE });
  if (!(await counted(req, res))) return;
  const { o, l, c } = parsed.data;
  const found = await linkOf(o, l, c);
  if (!found) return res.status(404).json({ ok: false, error: UNAVAILABLE });
  const { org, link: linkDoc } = found;
  const status = linkStatusNow(linkDoc);
  const orgPart = { name: String(org.get('name') ?? ''), ...publicBranding(brandingOf(org)) };
  if (status === 'EXPIRED' && linkDoc.get('status') !== 'EXPIRED') await recordExpired(o, l);
  // A used-up link says only that it was sent (so the joiner knows it arrived); any other closed link, nothing more.
  if (status === 'SUBMITTED' || status === 'ACCEPTED') return res.status(200).json({ ok: true, org: orgPart, sent: true, form: null });
  if (!OPEN_LINK.includes(status)) return res.status(404).json({ ok: false, error: UNAVAILABLE });
  if (status === 'SENT') {
    await db.runTransaction(async (tx) => {
      const fresh = await tx.get(linkDoc.ref);
      if (fresh.get('status') !== 'SENT') return;
      const employee = await tx.get(db.doc(`orgs/${o}/employees/${fresh.get('employeeId')}`));
      tx.update(fresh.ref, { status: joiningLinkMachine.assert('SENT', 'OPENED'), openedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      if (employee.exists && employee.get('joiningLink.linkId') === l) tx.update(employee.ref, { 'joiningLink.status': 'OPENED' });
    });
  }
  const files = await joiningFilesCol(o, l).get();
  return res.status(200).json({
    ok: true,
    org: orgPart,
    sent: false,
    // The first name only: whoever has the link sees no more of the record than that.
    person: { firstName: String(linkDoc.get('employeeName') ?? '').split(' ')[0] },
    expiresOn: linkDoc.get('expiresOn') as string,
    form: formOf(linkDoc),
    files: fileRows(files),
  });
}

/** Refused with a plain message the page shows (400), or as "not available" (404), or as "already sent" (409). */
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** POST upload: one file of a document the form asks for (a second of the same kind replaces the first). */
async function upload(o: string, l: string, body: z.infer<typeof uploadBody>, linkDoc: DocumentSnapshot) {
  const asks = (linkDoc.get('asks') as JoiningAsks | undefined) ?? { ids: {}, documents: {} };
  if (!asks.documents[body.kind as JoiningDocument]) throw new Refused(400, 'This form does not ask for that document.');
  const bytes = Buffer.from(body.content, 'base64');
  const photo = body.kind === 'photo';
  const max = photo ? MAX_JOINING_PHOTO_BYTES : MAX_JOINING_FILE_BYTES;
  if (bytes.length === 0) throw new Refused(400, 'The file is empty. Please choose it again.');
  if (bytes.length > max) throw new Refused(400, photo ? 'The photo is too large. Please choose one under 1 MB.' : 'The file is too large. Please choose one under 5 MB.');
  const type = (photo ? IMAGE_TYPES : FILE_TYPES).find((t) => t.matches(bytes));
  if (!type) throw new Refused(400, photo ? 'The photo must be a JPEG, PNG or WebP picture.' : 'The file must be a PDF, JPEG or PNG.');
  const stored = await storeNew(filePath('joiningFile', { orgId: o, linkId: l, file: `${randomUUID()}.${type.ext}` }), bytes, type.type);
  let replaced: string[] = [];
  try {
    replaced = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(linkDoc.ref);
      if (!OPEN_LINK.includes(linkStatusNow(fresh))) throw new Refused(404, UNAVAILABLE);
      const same = await tx.get(joiningFilesCol(o, l).where('kind', '==', body.kind));
      for (const f of same.docs) tx.delete(f.ref);
      tx.create(joiningFilesCol(o, l).doc(), {
        kind: body.kind,
        fileName: body.fileName,
        contentType: type.type,
        size: bytes.length,
        path: stored.name,
        bucket: stored.bucket.name,
        uploadedAt: FieldValue.serverTimestamp(),
      });
      return same.docs.map((f) => f.get('path') as string);
    });
  } catch (e) {
    await stored.delete({ ignoreNotFound: true });
    throw e;
  }
  await Promise.all(replaced.map((p) => bucket().file(p).delete({ ignoreNotFound: true })));
  return { kind: body.kind, fileName: body.fileName, size: bytes.length };
}

const REQUIRED_WORDS: Record<string, string> = {
  dob: 'date of birth',
  gender: 'gender',
  currentAddress: 'current address',
  emergencyName: "emergency contact's name",
  emergencyPhone: "emergency contact's phone",
  aadhaar: 'Aadhaar number',
  pan: 'PAN',
  uan: 'UAN',
  esiNumber: 'ESI number',
  bank: 'bank account',
};
const DOCUMENT_WORDS: Record<JoiningDocument, string> = {
  photo: 'photo',
  aadhaar: 'Aadhaar card',
  'pan-card': 'PAN card',
  'address-proof': 'address proof',
  'bank-proof': 'bank proof (a cancelled cheque or passbook page)',
  education: 'education certificate',
};

/** POST submit: the form, checked against what it asks; once only. */
async function submit(req: Request, o: string, l: string, body: z.infer<typeof submitBody>, linkDoc: DocumentSnapshot) {
  const asks = (linkDoc.get('asks') as JoiningAsks | undefined) ?? { ids: {}, documents: {} };
  const asked = (k: IdDetail) => asks.ids[k];
  // What the form doesn't ask for is not taken, whatever was sent.
  const ids = Object.fromEntries(ID_FIELDS.map((k) => [k, asked(k) ? body.ids[k] : ''])) as Record<(typeof ID_FIELDS)[number], string>;
  const bank = asked('bank') ? body.bank : null;
  const missing = [...REQUIRED_PERSONAL.filter((k) => !body.details[k]), ...ID_FIELDS.filter((k) => asked(k) === 'REQUIRED' && !ids[k]), ...(asked('bank') === 'REQUIRED' && !bank ? ['bank'] : [])];
  if (missing.length) throw new Refused(400, `Please fill in: ${missing.map((k) => REQUIRED_WORDS[k] ?? k).join(', ')}.`);

  const client = clientOf(req);
  const masked = {
    aadhaarLast4: ids.aadhaar ? ids.aadhaar.slice(-4) : null,
    panLast4: ids.pan ? ids.pan.slice(-4) : null,
    uanLast4: ids.uan ? ids.uan.slice(-4) : null,
    esiLast4: ids.esiNumber ? ids.esiNumber.slice(-4) : null,
    bank: bank ? { accountHolder: bank.accountHolder, bankName: bank.bankName, ifsc: bank.ifsc, last4: bank.accountNumber.slice(-4) } : null,
  };
  const sealed = sealValues(o, l, { ...Object.fromEntries(Object.entries(ids).filter(([, v]) => v)), bank });
  const linkAfter = await db.runTransaction(async (tx) => {
    const fresh = await tx.get(linkDoc.ref);
    const now = linkStatusNow(fresh);
    if (now === 'SUBMITTED') throw new Refused(409, 'This form has been sent already. HR will check it.');
    if (!OPEN_LINK.includes(now)) throw new Refused(404, UNAVAILABLE);
    const [files, employee] = await Promise.all([tx.get(joiningFilesCol(o, l)), tx.get(db.doc(`orgs/${o}/employees/${fresh.get('employeeId')}`))]);
    const have = new Set(files.docs.map((f) => f.get('kind') as string));
    const needed = (Object.entries(asks.documents) as [JoiningDocument, string][]).filter(([k, level]) => level === 'REQUIRED' && !have.has(k)).map(([k]) => DOCUMENT_WORDS[k]);
    if (needed.length) throw new Refused(400, `Please upload: ${needed.join(', ')}.`);
    tx.update(fresh.ref, {
      status: joiningLinkMachine.assert(fresh.get('status') as string, 'SUBMITTED', { action: 'employee.joining.submit' }),
      submitted: { ...body.details, masked },
      submittedAt: FieldValue.serverTimestamp(),
      submittedFrom: { ip: client.ip, userAgent: client.userAgent },
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(joiningValuesRef(o, l), { values: sealed, createdAt: FieldValue.serverTimestamp() });
    if (employee.exists && employee.get('joiningLink.linkId') === l) tx.update(employee.ref, { 'joiningLink.status': 'SUBMITTED' });
    recordAudit(tx, { actorUid: 'joining-link', actorEmail: null }, o, {
      action: 'employee.joining.submit',
      entityType: 'employee',
      entityId: fresh.get('employeeId') as string,
      branchId: (fresh.get('branchId') as string | null) ?? null,
      // What was filled in and sent, never the values.
      after: {
        linkId: l,
        fields: [...JOINING_PERSONAL.filter((k) => body.details[k]), ...ID_FIELDS.filter((k) => ids[k]), ...(bank ? ['bank'] : [])],
        documents: [...have],
        ip: client.ip,
        userAgent: client.userAgent,
      },
    });
    return fresh;
  });
  // Once per link (keyed by it), so a retry after a failed notice tells nobody twice.
  await tellSubmitted(o, linkAfter).catch((e: unknown) => logger.error('joining link: could not tell HR', { orgId: o, linkId: l, error: e instanceof Error ? e.message : String(e) }));
  return { sent: true };
}

/** POST: an upload or the form. */
async function post(req: Request, res: Res) {
  res.set('Cache-Control', 'no-store');
  let body: z.infer<typeof postBody>;
  try {
    const parsed = postBody.safeParse(parseBody(req));
    if (!parsed.success) {
      const issue = parsed.error.issues.find((i) => i.path.length > 1);
      const where = issue ? String(issue.path[issue.path.length - 1]) : null;
      return res
        .status(400)
        .json({ ok: false, error: where ? `Please check: ${REQUIRED_WORDS[where] ?? where} (${issue?.message ?? 'not valid'}).` : 'Please check the form and try again.', field: where });
    }
    body = parsed.data;
  } catch {
    return res.status(400).json({ ok: false, error: 'Please check the form and try again.' });
  }
  if (!(await counted(req, res))) return;
  const found = await linkOf(body.o, body.l, body.c);
  if (!found) return res.status(404).json({ ok: false, error: UNAVAILABLE });
  const status = linkStatusNow(found.link);
  if (status === 'SUBMITTED' && body.action === 'submit') return res.status(409).json({ ok: false, error: 'This form has been sent already. HR will check it.' });
  if (!OPEN_LINK.includes(status)) {
    if (status === 'EXPIRED' && found.link.get('status') !== 'EXPIRED') await recordExpired(body.o, body.l);
    return res.status(404).json({ ok: false, error: UNAVAILABLE });
  }
  try {
    const out = body.action === 'upload' ? await upload(body.o, body.l, body, found.link) : await submit(req, body.o, body.l, body, found.link);
    return res.status(200).json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof Refused) return res.status(e.status).json({ ok: false, error: e.message });
    if (e instanceof AppError) return res.status(e.reason === 'INVALID_INPUT' ? 400 : e.reason === 'NOT_FOUND' ? 404 : 409).json({ ok: false, error: e.message });
    throw e;
  }
}

/** GET and POST /api/join. */
export async function handleJoinPublic(req: Request, res: Res) {
  try {
    if (req.method === 'POST') return await post(req, res);
    if (req.method === 'GET' || req.method === 'HEAD') return await show(req, res);
    return res.status(405).set('Allow', 'GET, POST').send('method not allowed');
  } catch (e) {
    logger.error('joining link: page failed', { error: e instanceof Error ? e.message : String(e) });
    return res.status(503).set('Cache-Control', 'no-store').json({ ok: false, error: 'Something went wrong. Please try again in a little while.' });
  }
}
