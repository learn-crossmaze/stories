// Member letters and certificates (docs/MEMBER_LETTERS.md): templates, issuing to one member or many at once, the
// numbered register, withdrawing one, and the member's own download. Sending to the member (email with the PDF,
// WhatsApp) happens after the commit and is finished by the maintenance job if a call stops half way (D24).
import { FieldValue, type DocumentSnapshot, Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { brandingOf } from '../core/branding.js';
import { command, query } from '../core/callable.js';
import { queueEventsNow } from '../core/channels.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { db } from '../core/firebase.js';
import { letterheadBrand } from '../core/letterhead.js';
import { cachedModules, requireModuleAt, stateAt } from '../core/modules.js';
import { channelWanted, primeNotifySettings } from '../core/notifySettings.js';
import { DEFAULT_PATTERNS, reserveCodes } from '../core/numbering.js';
import { ALL_BRANCHES, type Actor } from '../core/rbac.js';
import { RetryLater } from '../core/retry.js';
import { id, reason } from '../core/schemas.js';
import { saveFile } from '../core/storage.js';
import { sweep } from '../core/sweep.js';
import { dateKeyIST } from '../core/time.js';
import { ME_LIMITS } from '../members/limits.js';
import { requireOwner, requireOwnerOf } from '../members/me.js';
import type { Member } from '../members/model.js';
import { emailSettingsRef, emailSetUp } from '../messaging/email.js';
import {
  BUILT_IN,
  type DocTemplate,
  fill,
  isBuiltIn,
  LAYOUTS,
  letterCodeRef,
  lettersCol,
  MAX_BULK,
  type MemberLetter,
  newVerifyCode,
  type Placeholder,
  TEMPLATE_KINDS,
  templatesCol,
  unknownPlaceholders,
  usedPlaceholders,
  verifyLink,
} from './model.js';
import { featuredLines, letterPdf } from './pdf.js';

const EVENT = 'member_letter';
const doer = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** "19 December 2026" from a day key. */
export const longDate = (d: string) => {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};
const dayOf = (t: unknown) => (t instanceof Timestamp ? longDate(dateKeyIST(t.toDate())) : '');

// ------------------------------------------------------------------ templates

const templateSchema = z.strictObject({
  title: z.string().trim().min(3).max(80),
  kind: z.enum(TEMPLATE_KINDS),
  layout: z.enum(LAYOUTS),
  heading: z.string().trim().min(3).max(120),
  body: z.string().trim().min(10).max(2500),
});

/** A template by its id: the library's own copy, or a built-in one not yet changed. */
async function readTemplate(get: (ref: FirebaseFirestore.DocumentReference) => Promise<DocumentSnapshot>, orgId: string, docTemplateId: string): Promise<DocTemplate> {
  const snap = await get(templatesCol(orgId).doc(docTemplateId));
  if (snap.exists) return snap.data() as DocTemplate;
  if (isBuiltIn(docTemplateId)) return BUILT_IN[docTemplateId];
  throw errors.notFound('Template');
}

/** Holds the permission at some branch (templates belong to the organization; they are read by anyone who issues). */
async function requireAnywhere(actor: Actor, orgId: string, ...perms: ('memberLetters.issue' | 'memberLetters.manage')[]) {
  const { perms: held } = await actor.permissions(orgId);
  if (!perms.some((p) => held.has(p))) throw errors.forbidden();
}

/** The organization's templates: its own, and the built-in ones it has not changed. */
export const templates = query('memberLetters-templates', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await requireAnywhere(actor, input.orgId, 'memberLetters.issue', 'memberLetters.manage');
  const own = await templatesCol(input.orgId).limit(100).get();
  const saved = new Map(own.docs.map((d) => [d.id, d.data() as DocTemplate]));
  const builtIns = Object.entries(BUILT_IN)
    .filter(([k]) => !saved.has(k))
    .map(([k, t]) => ({ id: k, builtIn: true, ...t }));
  return { templates: [...builtIns, ...[...saved].map(([k, t]) => ({ id: k, builtIn: isBuiltIn(k), ...t }))] };
});

/**
 * Saves a template (a new one, a change to one, or the library's own copy of a built-in one). Placeholders must be
 * ones StoryMaze knows. Templates belong to the whole organization: only those who manage them at every branch.
 */
export const saveTemplate = command('memberLetters-saveTemplate', z.strictObject({ orgId: id, docTemplateId: id.optional(), ...templateSchema.shape }), async ({ actor, input, requestId }, tx) => {
  await actor.require('memberLetters.manage', input.orgId, ALL_BRANCHES, tx);
  const { orgId, docTemplateId, ...t } = input;
  const unknown = unknownPlaceholders(`${t.heading}\n${t.body}`);
  if (unknown.length) throw errors.invalid(`StoryMaze doesn't know ${unknown.map((u) => `{{${u}}}`).join(', ')}. Use the placeholders listed beside the text.`, 'body');
  const ref = docTemplateId ? templatesCol(orgId).doc(docTemplateId) : templatesCol(orgId).doc();
  const before = docTemplateId ? await tx.get(ref) : null;
  if (docTemplateId && !before?.exists && !isBuiltIn(docTemplateId)) throw errors.notFound('Template');
  tx.set(ref, { ...t, status: 'ACTIVE', updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  recordAudit(tx, doer(actor, requestId), orgId, {
    action: 'memberLetterTemplate.save',
    entityType: 'memberLetterTemplate',
    entityId: ref.id,
    before: before?.exists ? { title: before.get('title'), status: before.get('status') } : null,
    after: { title: t.title, kind: t.kind, layout: t.layout },
  });
  return { docTemplateId: ref.id };
});

/** Archives a template (documents issued from it stay as they are) or makes it active again. */
export const setTemplateStatus = command(
  'memberLetters-setTemplateStatus',
  z.strictObject({ orgId: id, docTemplateId: id, status: z.enum(['ACTIVE', 'ARCHIVED']) }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('memberLetters.manage', input.orgId, ALL_BRANCHES, tx);
    const ref = templatesCol(input.orgId).doc(input.docTemplateId);
    const snap = await tx.get(ref);
    const t = snap.exists ? (snap.data() as DocTemplate) : isBuiltIn(input.docTemplateId) ? BUILT_IN[input.docTemplateId] : null;
    if (!t) throw errors.notFound('Template');
    if (t.status === input.status) return { status: t.status };
    tx.set(ref, { ...t, status: input.status, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: 'memberLetterTemplate.status',
      entityType: 'memberLetterTemplate',
      entityId: input.docTemplateId,
      before: { status: t.status },
      after: { status: input.status },
    });
    return { status: input.status };
  },
);

// ------------------------------------------------------------------ issuing

/** What a member's placeholders come to today. */
export function valuesFor(m: Member & { createdAt?: unknown }, ctx: { orgName: string; branchName: string; issuedOn: string; challenge: string }): Record<Placeholder, string> {
  return {
    member_name: m.fullName,
    member_number: m.code,
    plan_name: m.planName ?? '',
    plan_ends: dayOf(m.subscriptionEndsAt),
    member_since: dayOf(m.createdAt),
    branch_name: ctx.branchName,
    books_read: String(m.lifetimeLoans ?? 0),
    organization_name: ctx.orgName,
    issue_date: longDate(ctx.issuedOn),
    challenge_name: ctx.challenge,
  };
}

/** A placeholder the template uses that has nothing to put in it for this member, refused in plain words. */
function requireFilled(t: Pick<DocTemplate, 'heading' | 'body'>, values: Record<Placeholder, string>, memberName: string) {
  const empty = usedPlaceholders(`${t.heading}\n${t.body}`).filter((p) => !values[p as Placeholder]);
  if (empty.includes('challenge_name')) throw errors.invalid('Enter the name of the reading challenge.', 'challenge');
  if (empty.includes('plan_name') || empty.includes('plan_ends'))
    throw errors.invalid(`${memberName} has no current plan, which this template mentions. Choose another template, or leave them out.`, 'memberIds');
}

const issueSchema = z.strictObject({
  orgId: id,
  docTemplateId: id,
  memberIds: z.array(id).min(1).max(MAX_BULK, `can be up to ${MAX_BULK} members at a time`),
  challenge: z.string().trim().max(120).default(''),
  /** Send it to the member by email (with the PDF) and WhatsApp, where those are on. */
  send: z.boolean().default(true),
});

/**
 * Issues a document from a template to one member or many (the member list's Bulk actions): each gets its number from
 * the register (core/numbering.ts) and a code anyone can check on the website. The text is filled in now and never
 * changes. Who issues needs the permission at each member's home branch; closed memberships are left out.
 */
export const issue = command(
  'memberLetters-issue',
  issueSchema,
  async ({ actor, input, requestId }, tx) => {
    const memberIds = [...new Set(input.memberIds)];
    const memberSnaps = await Promise.all(memberIds.map((m) => tx.get(db.doc(`orgs/${input.orgId}/members/${m}`))));
    if (memberSnaps.some((s) => !s.exists)) throw errors.notFound('Member');
    const members = memberSnaps.map((s) => ({ id: s.id, m: s.data() as Member & { createdAt?: unknown } }));
    const homes = [...new Set(members.map((x) => x.m.homeBranchId))];
    for (const branchId of homes) await actor.require('memberLetters.issue', input.orgId, branchId, tx);
    // The call names members, not a branch: the router can't see where they are, so the switch is checked at each home.
    for (const branchId of homes) await requireModuleAt(input.orgId, 'memberLetters', branchId, actor);
    const t = await readTemplate((r) => tx.get(r), input.orgId, input.docTemplateId);
    if (t.status !== 'ACTIVE') throw errors.conflict('TEMPLATE_NOT_ACTIVE');
    const open = members.filter((x) => x.m.status !== 'CLOSED');
    if (!open.length) throw errors.conflict('MEMBER_INACTIVE', 'These memberships are closed.');
    const [org, ...branches] = await Promise.all([
      tx.get(db.doc(`orgs/${input.orgId}`)),
      ...[...new Set(open.map((x) => x.m.homeBranchId))].map((b) => tx.get(db.doc(`orgs/${input.orgId}/branches/${b}`))),
    ]);
    const branchName = new Map(branches.map((b) => [b.id, String(b.get('name') ?? '')]));
    const orgName = String(org.get('name') ?? '');
    const issuedOn = dateKeyIST(new Date());
    const filled = open.map((x) => {
      const values = valuesFor(x.m, { orgName, branchName: branchName.get(x.m.homeBranchId) ?? '', issuedOn, challenge: input.challenge });
      requireFilled(t, values, x.m.fullName);
      return { ...x, heading: fill(t.heading, values), body: fill(t.body, values) };
    });
    // Codes: random, each checked unused through the platform-wide index (read before any write).
    const codes = filled.map(() => newVerifyCode());
    const taken = await Promise.all(codes.map((c) => tx.get(letterCodeRef(c))));
    if (taken.some((s) => s.exists) || new Set(codes).size !== codes.length) throw errors.busy();
    const numbers = await reserveCodes(tx, { kind: 'memberLetter', pattern: DEFAULT_PATTERNS.memberLetter, values: {}, base: `orgs/${input.orgId}/counters`, count: filled.length });
    numbers.commit();
    const issued = filled.map((x, i) => {
      const ref = lettersCol(input.orgId).doc();
      const letter: MemberLetter = {
        number: numbers.codes[i],
        verifyCode: codes[i],
        docTemplateId: input.docTemplateId,
        kind: t.kind,
        title: t.title,
        layout: t.layout,
        heading: x.heading,
        body: x.body,
        memberId: x.id,
        memberCode: x.m.code,
        memberName: x.m.fullName,
        branchId: x.m.homeBranchId,
        branchName: branchName.get(x.m.homeBranchId) ?? '',
        issuedOn,
        status: 'ISSUED',
        send: input.send ? 'PENDING' : 'OFF',
        pdfPath: null,
        issuedBy: actor.uid,
      };
      tx.create(ref, { ...letter, featured: featuredLines(t.body), issuedAt: FieldValue.serverTimestamp() });
      tx.create(letterCodeRef(codes[i]), { orgId: input.orgId, letterId: ref.id });
      recordAudit(tx, doer(actor, requestId), input.orgId, {
        action: 'memberLetter.issue',
        entityType: 'memberLetter',
        entityId: ref.id,
        branchId: letter.branchId,
        memberId: x.id,
        after: { number: letter.number, title: t.title, send: input.send, ...(input.challenge ? { challenge: input.challenge } : {}) },
      });
      return { letterId: ref.id, number: letter.number, memberId: x.id };
    });
    return { issued, skipped: members.length - open.length };
  },
  // Sending it to each member, once (the maintenance job finishes any this leaves).
  async (r, ctx) => {
    const failed: string[] = [];
    for (const l of r.issued) await finishLetter(ctx.orgId, l.letterId).catch(() => failed.push(l.letterId));
    if (failed.length) throw new RetryLater(`member letters: ${failed.length} not sent yet`);
  },
);

/** Whether email can go out from a branch now: set up by a Super Admin and the Email module On there. */
async function emailOn(orgId: string, branchId: string) {
  const [platform, modules] = await Promise.all([emailSettingsRef().get(), cachedModules(orgId)]);
  return emailSetUp(platform) && stateAt(modules, 'email', branchId) === 'ON';
}

/** The PDF of an issued document (made afresh from what was issued: the same every time). */
export async function renderLetter(orgId: string, snap: DocumentSnapshot, preview = false) {
  const l = snap.data() as MemberLetter & { featured?: number[] };
  const org = await db.doc(`orgs/${orgId}`).get();
  const bytes = await letterPdf(
    {
      layout: l.layout,
      number: l.number,
      issuedOn: longDate(l.issuedOn),
      heading: l.heading,
      body: l.body,
      featured: l.featured ?? [],
      signOff: l.branchName || String(org.get('name') ?? ''),
      verifyCode: l.verifyCode,
      verifyUrl: verifyLink(l.verifyCode).split('?')[0],
    },
    { orgName: String(org.get('name') ?? ''), branchName: l.branchName, brand: await letterheadBrand(brandingOf(org)), preview },
  );
  return { bytes, fileName: `${l.number}.pdf` };
}

/**
 * Sends an issued document to its member (safe to run more than once, and by the maintenance job): the PDF saved in
 * the file register for the email, then the email and WhatsApp message queued once (their id is the document's).
 */
export async function finishLetter(orgId: string, letterId: string): Promise<boolean> {
  const ref = lettersCol(orgId).doc(letterId);
  const snap = await ref.get();
  if (!snap.exists || snap.get('send') !== 'PENDING') return false;
  const l = snap.data() as MemberLetter;
  if (l.status !== 'ISSUED') {
    await ref.update({ send: 'OFF' });
    return true;
  }
  await primeNotifySettings(orgId);
  let attachment: { path: string; fileName: string; contentType: string } | undefined;
  if (channelWanted(orgId, l.branchId, EVENT, 'email') && (await emailOn(orgId, l.branchId))) {
    const { bytes, fileName } = await renderLetter(orgId, snap);
    const path = filePath('memberLetterPdf', { orgId, letterId, file: fileName });
    await saveFile(path, Buffer.from(bytes), { contentType: 'application/pdf' });
    await ref.update({ pdfPath: path });
    attachment = { path, fileName, contentType: 'application/pdf' };
  }
  await queueEventsNow([
    {
      id: `letter_${letterId}`,
      orgId,
      branchId: l.branchId,
      event: EVENT,
      memberId: l.memberId,
      ...(attachment ? { attachment } : {}),
      vars: { document_title: l.title, document_number: l.number, verify_link: verifyLink(l.verifyCode) },
      ref: { letterId },
    },
  ]);
  await ref.update({ send: 'QUEUED' });
  return true;
}

/** The maintenance job: documents whose sending a call left unfinished. */
export async function finishPendingLetters(): Promise<number> {
  const run = await sweep('memberLetters.finish', db.collectionGroup('memberLetters').where('send', '==', 'PENDING'), (doc) => finishLetter(doc.ref.parent.parent!.id, doc.id));
  return run.changed;
}

/** A preview of a template filled in for one member, before issuing (marked PREVIEW). */
export const preview = query('memberLetters-preview', z.strictObject({ orgId: id, docTemplateId: id, memberId: id, challenge: z.string().trim().max(120).default('') }), async ({ actor, input }) => {
  const m = await db.doc(`orgs/${input.orgId}/members/${input.memberId}`).get();
  if (!m.exists) throw errors.notFound('Member');
  const member = m.data() as Member & { createdAt?: unknown };
  await actor.require('memberLetters.issue', input.orgId, member.homeBranchId);
  await requireModuleAt(input.orgId, 'memberLetters', member.homeBranchId, actor);
  const [t, org, branch] = await Promise.all([
    readTemplate((r) => r.get(), input.orgId, input.docTemplateId),
    db.doc(`orgs/${input.orgId}`).get(),
    db.doc(`orgs/${input.orgId}/branches/${member.homeBranchId}`).get(),
  ]);
  const issuedOn = dateKeyIST(new Date());
  const values = valuesFor(member, { orgName: String(org.get('name') ?? ''), branchName: String(branch.get('name') ?? ''), issuedOn, challenge: input.challenge || '...' });
  const bytes = await letterPdf(
    {
      layout: t.layout,
      number: 'DOC-0000-00000',
      issuedOn: longDate(issuedOn),
      heading: fill(t.heading, values),
      body: fill(t.body, values),
      featured: featuredLines(t.body),
      signOff: values.branch_name || values.organization_name,
      verifyCode: 'XXXXXXXXXX',
      verifyUrl: verifyLink('X').split('?')[0],
    },
    { orgName: values.organization_name, branchName: values.branch_name, brand: await letterheadBrand(brandingOf(org)), preview: true },
  );
  return { fileName: 'preview.pdf', contentType: 'application/pdf', content: Buffer.from(bytes).toString('base64') };
});

// ------------------------------------------------------------------ the register

function letterRow(d: DocumentSnapshot) {
  const l = d.data() as MemberLetter & { issuedAt?: Timestamp };
  return {
    id: d.id,
    number: l.number,
    title: l.title,
    kind: l.kind,
    layout: l.layout,
    memberId: l.memberId,
    memberCode: l.memberCode,
    memberName: l.memberName,
    branchId: l.branchId,
    issuedOn: l.issuedOn,
    status: l.status,
    send: l.send,
    withdrawnReason: l.withdrawnReason ?? null,
  };
}

/** The register: the documents issued at a branch (newest first), or to one member. */
export const list = query(
  'memberLetters-list',
  z.strictObject({ orgId: id, branchId: id.optional(), memberId: id.optional() }).refine((v) => !!v.branchId !== !!v.memberId, 'names a branch or a member'),
  async ({ actor, input }) => {
    if (input.memberId) {
      const m = await db.doc(`orgs/${input.orgId}/members/${input.memberId}`).get();
      if (!m.exists) throw errors.notFound('Member');
      await actor.require('memberLetters.issue', input.orgId, m.get('homeBranchId') as string);
      await requireModuleAt(input.orgId, 'memberLetters', m.get('homeBranchId') as string, actor);
      const snap = await lettersCol(input.orgId).where('memberId', '==', input.memberId).limit(100).get();
      return { letters: snap.docs.map(letterRow).sort((a, b) => b.number.localeCompare(a.number)) };
    }
    await actor.require('memberLetters.issue', input.orgId, input.branchId);
    const snap = await lettersCol(input.orgId).where('branchId', '==', input.branchId).orderBy('issuedAt', 'desc').limit(300).get();
    return { letters: snap.docs.map(letterRow) };
  },
);

/** One document's PDF, for staff who issue documents at its branch. */
export const pdf = query('memberLetters-pdf', z.strictObject({ orgId: id, letterId: id }), async ({ actor, input }) => {
  const snap = await lettersCol(input.orgId).doc(input.letterId).get();
  if (!snap.exists) throw errors.notFound('Document');
  await actor.require('memberLetters.issue', input.orgId, snap.get('branchId') as string);
  const { bytes, fileName } = await renderLetter(input.orgId, snap);
  return { fileName, contentType: 'application/pdf', content: Buffer.from(bytes).toString('base64') };
});

/** Withdraws a document issued by mistake, with a reason: the website then says it is no longer valid. */
export const withdraw = command('memberLetters-withdraw', z.strictObject({ orgId: id, letterId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const ref = lettersCol(input.orgId).doc(input.letterId);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Document');
  const l = snap.data() as MemberLetter;
  await actor.require('memberLetters.manage', input.orgId, l.branchId, tx);
  if (l.status === 'WITHDRAWN') throw errors.conflict('LETTER_WITHDRAWN');
  tx.update(ref, { status: 'WITHDRAWN', withdrawnReason: input.reason, withdrawnAt: FieldValue.serverTimestamp(), withdrawnBy: actor.uid });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: 'memberLetter.withdraw',
    entityType: 'memberLetter',
    entityId: input.letterId,
    branchId: l.branchId,
    memberId: l.memberId,
    before: { status: 'ISSUED' },
    after: { status: 'WITHDRAWN' },
    reason: input.reason,
  });
  return { status: 'WITHDRAWN' as const };
});

// ------------------------------------------------------------------ the member's own

/** The documents issued to a member (or their child), for the member app. */
export const mine = query(
  'me-letters',
  z.strictObject({ orgId: id, memberId: id }),
  async ({ actor, input }) => {
    const m = await db.doc(`orgs/${input.orgId}/members/${input.memberId}`).get();
    if (!m.exists) throw errors.notFound('Member');
    const member = m.data() as Member;
    await requireOwner(actor, member, input.orgId);
    // Names a member, not a branch: the switch is checked at their home branch here.
    await requireModuleAt(input.orgId, 'memberLetters', member.homeBranchId, actor);
    const snap = await lettersCol(input.orgId).where('memberId', '==', input.memberId).limit(100).get();
    return {
      letters: snap.docs
        .filter((d) => d.get('status') === 'ISSUED')
        .map((d) => ({ id: d.id, number: d.get('number') as string, title: d.get('title') as string, issuedOn: d.get('issuedOn') as string }))
        .sort((a, b) => b.number.localeCompare(a.number)),
    };
  },
  { limit: ME_LIMITS.letters },
);

/** One of the member's documents as a PDF. */
export const minePdf = query(
  'me-letterPdf',
  z.strictObject({ orgId: id, letterId: id }),
  async ({ actor, input }) => {
    const snap = await lettersCol(input.orgId).doc(input.letterId).get();
    if (!snap.exists) throw errors.notFound('Document');
    await requireOwnerOf(actor, input.orgId, snap.get('memberId') as string);
    if (snap.get('status') !== 'ISSUED') throw errors.conflict('LETTER_WITHDRAWN');
    const { bytes, fileName } = await renderLetter(input.orgId, snap);
    return { fileName, contentType: 'application/pdf', content: Buffer.from(bytes).toString('base64') };
  },
  { limit: ME_LIMITS.letterPdf },
);
