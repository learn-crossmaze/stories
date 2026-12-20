// Facebook and Instagram lead ads (docs/ENQUIRIES.md §7). A Super Admin connects the organization's Facebook page
// (its id, a page access token, the Meta app's secret and a verify token, the three sealed with core/secrets.ts and
// never shown again) and says which lead form's people go to which branch. Meta then calls the webhook
// (…/metaLeadsWebhook?o=<orgId>) for each new lead: the call is checked against the app secret, the lead is noted once
// (orgs/{o}/metaLeads/{leadgen id}: Meta delivers some leads twice), and only after that is written is the person's
// details asked of the Graph API (D24) and an enquiry made at the form's branch. A lead whose details could not be
// fetched is tried again by the hourly enquiries job, and after several tries waits for a Super Admin to retry it.
import { createHmac } from 'node:crypto';

import { FieldValue, type DocumentSnapshot, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type { Request } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { hmacHexMatches, safeEqual } from '../core/crypto.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { moduleStateAt } from '../core/modules.js';
import { id } from '../core/schemas.js';
import { inspectSecret, readSecret, sealSecret } from '../core/secrets.js';
import { metaLeadMachine } from '../machines/enquiries.js';
import { announce, noteAskedAgain, openWithPhone, phoneOrNull, readActiveBranch, sourceRef, writeNewEnquiry } from './model.js';

export const GRAPH = 'https://graph.facebook.com/v23.0';
const TIMEOUT_MS = 10_000;
/** Tries at fetching a lead before it waits for a Super Admin (Facebook leads → Retry). */
export const MAX_TRIES = 5;

export const metaConfigRef = (orgId: string) => db.doc(`orgs/${orgId}/config/metaLeads`);
export const metaPrivateRef = (orgId: string) => db.doc(`orgs/${orgId}/private/metaLeads`);
export const metaLeadsCol = (orgId: string) => db.collection(`orgs/${orgId}/metaLeads`);

/** Graph ids are long numbers: kept as text. */
const graphId = z.string().regex(/^\d{1,32}$/, 'must be the number Meta shows');

export interface MetaConfig {
  enabled: boolean;
  pageId: string;
  pageName: string;
  /** Where a lead from a form not listed goes (null: such leads are kept, and wait). */
  defaultBranchId: string | null;
  /** Lead form id → the branch its people go to (and the form's name, for the page). */
  forms: Record<string, { branchId: string; name: string }>;
}

export function metaConfigOf(snap: DocumentSnapshot | undefined): MetaConfig {
  return {
    enabled: snap?.get('enabled') === true,
    pageId: String(snap?.get('pageId') ?? ''),
    pageName: String(snap?.get('pageName') ?? ''),
    defaultBranchId: (snap?.get('defaultBranchId') as string | null | undefined) ?? null,
    forms: (snap?.get('forms') as MetaConfig['forms'] | undefined) ?? {},
  };
}

/** The branch a form's leads go to. */
const branchFor = (cfg: MetaConfig, formId: string) => cfg.forms[formId]?.branchId ?? cfg.defaultBranchId;

/** Why a call to the Graph API failed, in words a Super Admin can act on. */
export class GraphError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Calls the Graph API with the page token, proving with `appsecret_proof` (the token's HMAC with the app secret) that
 * the call comes from the app's own server, as Meta asks of apps that turn on "Require App Secret".
 */
export async function graphGet<T>(path: string, params: Record<string, string>, token: string, appSecret: string): Promise<T> {
  const proof = createHmac('sha256', appSecret).update(token).digest('hex');
  const url = `${GRAPH}${path}?${new URLSearchParams({ ...params, appsecret_proof: proof }).toString()}`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GraphError(0, "Facebook didn't answer. It is tried again later.");
  }
  const json = (await res.json().catch(() => ({}))) as { error?: { code?: number; message?: string; error_user_msg?: string } };
  if (!res.ok) {
    const e = json.error ?? {};
    const message =
      res.status === 401 || e.code === 190
        ? 'Facebook rejected the page access token (it may have expired). Save a new one.'
        : e.code === 10 || e.code === 200
          ? 'The page access token may not read leads. It needs the leads_retrieval permission, which the Meta app gets in App Review.'
          : (e.error_user_msg ?? e.message ?? `Facebook answered ${res.status}.`);
    throw new GraphError(res.status, message);
  }
  return json as T;
}

/** The sealed keys (null: not saved, or saved with another sealing key). */
async function loadKeys(orgId: string) {
  const snap = await metaPrivateRef(orgId).get();
  return { pageToken: readSecret(snap, 'pageToken'), appSecret: readSecret(snap, 'appSecret'), verifyToken: readSecret(snap, 'verifyToken') };
}

// ------------------------------------------------------------------ Master control → Facebook leads (Super Admin)

/** What the page shows: the settings, which keys are saved (never the keys), and the leads lately received. */
export const settings = query('enquiries-metaSettings', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  actor.requireSuperAdmin();
  const [cfg, keys, leads] = await Promise.all([metaConfigRef(input.orgId).get(), metaPrivateRef(input.orgId).get(), metaLeadsCol(input.orgId).orderBy('receivedAt', 'desc').limit(50).get()]);
  const key = (field: string) => {
    const k = inspectSecret(keys, field);
    return { saved: !!k.value, unreadable: k.unopenable };
  };
  return {
    ...metaConfigOf(cfg),
    keys: { pageToken: key('pageToken'), appSecret: key('appSecret'), verifyToken: key('verifyToken') },
    leads: leads.docs.map((d) => ({
      id: d.id,
      status: d.get('status') as string,
      formId: String(d.get('formId') ?? ''),
      branchId: (d.get('branchId') as string | null) ?? null,
      enquiryId: (d.get('enquiryId') as string | null) ?? null,
      tries: Number(d.get('tries') ?? 0),
      error: (d.get('error') as string | null) ?? null,
      receivedAt: (d.get('receivedAt') as Timestamp | undefined)?.toMillis() ?? null,
    })),
  };
});

const formsInput = z
  .array(z.strictObject({ formId: graphId, branchId: id, name: z.string().trim().max(120).default('') }))
  .max(100)
  .refine((list) => new Set(list.map((f) => f.formId)).size === list.length, 'lists a form twice');

/**
 * Saves the connection: the page, which form goes to which branch, and the keys (write-only: left blank, the saved
 * one is kept). It can be switched on only with all three keys and a branch for every form or a default branch.
 */
export const save = command(
  'enquiries-metaSave',
  z.strictObject({
    orgId: id,
    enabled: z.boolean(),
    pageId: graphId.or(z.literal('')),
    pageName: z.string().trim().max(120).default(''),
    defaultBranchId: id.nullable().default(null),
    forms: formsInput.default([]),
    pageToken: z.string().trim().max(1000).default(''),
    appSecret: z.string().trim().max(200).default(''),
    verifyToken: z.string().trim().max(200).default(''),
  }),
  async ({ actor, input, requestId }, tx) => {
    actor.requireSuperAdmin();
    const branchIds = [...new Set([...(input.defaultBranchId ? [input.defaultBranchId] : []), ...input.forms.map((f) => f.branchId)])];
    const [cfgSnap, keysSnap] = await Promise.all([tx.get(metaConfigRef(input.orgId)), tx.get(metaPrivateRef(input.orgId))]);
    await Promise.all(branchIds.map((b) => readActiveBranch(tx, input.orgId, b)));
    const keys = {
      pageToken: input.pageToken || inspectSecret(keysSnap, 'pageToken').value,
      appSecret: input.appSecret || inspectSecret(keysSnap, 'appSecret').value,
      verifyToken: input.verifyToken || inspectSecret(keysSnap, 'verifyToken').value,
    };
    if (input.enabled) {
      if (!input.pageId) throw errors.invalid('Enter the Facebook page id before switching leads on.', 'pageId');
      if (!keys.pageToken) throw errors.invalid('Paste the page access token before switching leads on.', 'pageToken');
      if (!keys.appSecret) throw errors.invalid("Paste the Meta app's secret before switching leads on.", 'appSecret');
      if (!keys.verifyToken) throw errors.invalid('Choose a verify token before switching leads on.', 'verifyToken');
      if (!input.defaultBranchId && !input.forms.length) throw errors.invalid('Choose the branch leads go to.', 'defaultBranchId');
    }
    const before = cfgSnap.exists ? metaConfigOf(cfgSnap) : null;
    const after: MetaConfig = {
      enabled: input.enabled,
      pageId: input.pageId,
      pageName: input.pageName,
      defaultBranchId: input.defaultBranchId,
      forms: Object.fromEntries(input.forms.map((f) => [f.formId, { branchId: f.branchId, name: f.name }])),
    };
    tx.set(metaConfigRef(input.orgId), { ...after, updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
    const ref = metaPrivateRef(input.orgId);
    // Sealed for this document and field (core/secrets.ts); never returned to a browser.
    tx.set(ref, {
      pageToken: keys.pageToken ? sealSecret(keys.pageToken, ref, 'pageToken') : null,
      appSecret: keys.appSecret ? sealSecret(keys.appSecret, ref, 'appSecret') : null,
      verifyToken: keys.verifyToken ? sealSecret(keys.verifyToken, ref, 'verifyToken') : null,
      updatedAt: FieldValue.serverTimestamp(),
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.metaLeads',
      entityType: 'config',
      entityId: 'metaLeads',
      before,
      after: { ...after, keysChanged: { pageToken: !!input.pageToken, appSecret: !!input.appSecret, verifyToken: !!input.verifyToken } },
    });
    return { enabled: after.enabled };
  },
);

/**
 * Checks the saved page and token with Facebook: the page's name and its lead forms (to choose their branches). It
 * calls Facebook, so who may is settled first.
 */
export const check = query('enquiries-metaCheck', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  actor.requireSuperAdmin();
  actor.assertDecided();
  const [cfgSnap, keys] = await Promise.all([metaConfigRef(input.orgId).get(), loadKeys(input.orgId)]);
  const cfg = metaConfigOf(cfgSnap);
  if (!cfg.pageId || !keys.pageToken || !keys.appSecret) throw errors.conflict('META_NOT_CONFIGURED');
  try {
    const page = await graphGet<{ name?: string }>(`/${cfg.pageId}`, { fields: 'name' }, keys.pageToken, keys.appSecret);
    const forms = await graphGet<{ data?: { id: string; name?: string; status?: string }[] }>(
      `/${cfg.pageId}/leadgen_forms`,
      { fields: 'id,name,status', limit: '100' },
      keys.pageToken,
      keys.appSecret,
    );
    return { pageName: page.name ?? '', forms: (forms.data ?? []).map((f) => ({ id: String(f.id), name: f.name ?? '', status: f.status ?? '' })) };
  } catch (e) {
    if (e instanceof GraphError) throw errors.conflict('META_ERROR', `Facebook: ${e.message}`);
    throw e;
  }
});

/** Tries a lead again that waits after its tries ran out (it goes back to "received"; its details are fetched after the commit). */
export const retry = command(
  'enquiries-metaRetry',
  z.strictObject({ orgId: id, leadId: graphId }),
  async ({ actor, input, requestId }, tx) => {
    actor.requireSuperAdmin();
    const snap = await tx.get(metaLeadsCol(input.orgId).doc(input.leadId));
    if (!snap.exists) throw errors.notFound('Lead');
    const status = metaLeadMachine.assert(snap.get('status') as string, 'RECEIVED', { action: 'config.metaLeadRetry' });
    tx.update(snap.ref, { status, tries: 0, error: null, nextTryAt: Timestamp.now() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'config.metaLeadRetry',
      entityType: 'metaLead',
      entityId: input.leadId,
      before: { status: snap.get('status') },
      after: { status },
    });
    return { orgId: input.orgId, leadId: input.leadId };
  },
  async (r) => {
    await processLead(r.orgId, r.leadId);
  },
);

// ------------------------------------------------------------------ the webhook

type Res = { status: (n: number) => { send: (b?: unknown) => void } };

/** The ids in Meta's body as text: they can be longer than a JavaScript number holds exactly. */
export const idsAsText = (raw: string) => raw.replace(/"(leadgen_id|page_id|form_id|ad_id|adgroup_id)"\s*:\s*(\d+)/g, '"$1":"$2"');

interface LeadChange {
  field?: string;
  value?: { leadgen_id?: string; page_id?: string; form_id?: string; ad_id?: string; created_time?: number };
}

/**
 * Meta's calls (…/metaLeadsWebhook?o=<orgId>): GET to verify the URL (the verify token), POST for new leads (signed
 * with the app secret). Once a call is known to be Meta's it is answered 200 whatever came of the leads in it, so Meta
 * doesn't send it again for a lead that is already noted (the job tries those again).
 */
export async function handleMetaLeadsWebhook(req: Request, res: Res) {
  const orgId = String(req.query.o ?? '');
  if (!/^[\w-]{1,64}$/.test(orgId)) return res.status(400).send('missing organization');
  const [cfgSnap, keys] = await Promise.all([metaConfigRef(orgId).get(), loadKeys(orgId)]);
  if (!cfgSnap.exists || !keys.appSecret || !keys.verifyToken) return res.status(404).send('not set up');
  if (req.method === 'GET') {
    const ok = req.query['hub.mode'] === 'subscribe' && safeEqual(String(req.query['hub.verify_token'] ?? ''), keys.verifyToken);
    return ok ? res.status(200).send(String(req.query['hub.challenge'] ?? '')) : res.status(403).send('bad verify token');
  }
  if (req.method !== 'POST') return res.status(405).send('GET or POST only');
  const signature = req.headers['x-hub-signature-256'];
  if (!hmacHexMatches(req.rawBody, Array.isArray(signature) ? signature[0] : signature, keys.appSecret, 'sha256=')) {
    logger.warn('meta leads webhook: bad signature', { orgId });
    return res.status(401).send('bad signature');
  }
  let body: { object?: string; entry?: { id?: string; changes?: LeadChange[] }[] };
  try {
    body = JSON.parse(idsAsText(req.rawBody.toString('utf8')));
  } catch {
    return res.status(400).send('bad json');
  }
  const cfg = metaConfigOf(cfgSnap);
  const noted: string[] = [];
  for (const change of body.entry?.flatMap((e) => e.changes ?? []) ?? []) {
    const v = change.value;
    if (change.field !== 'leadgen' || !v?.leadgen_id || !/^\d{1,32}$/.test(String(v.leadgen_id))) continue;
    // Another page's lead (the app may serve several pages): not this organization's.
    if (!cfg.pageId || String(v.page_id ?? '') !== cfg.pageId) continue;
    if (!cfg.enabled) continue;
    if (await noteLead(orgId, cfg, String(v.leadgen_id), String(v.form_id ?? ''), String(v.ad_id ?? ''))) noted.push(String(v.leadgen_id));
  }
  // After each lead is noted (committed): its details from Facebook, and its enquiry.
  for (const leadId of noted)
    await processLead(orgId, leadId).catch((e: unknown) => logger.warn('meta leads: lead not taken in yet', { orgId, leadId, error: e instanceof Error ? e.message : String(e) }));
  return res.status(200).send('ok');
}

/** Notes a lead once (a delivery Meta repeats finds it noted, and does nothing). Resolves to whether it is new. */
async function noteLead(orgId: string, cfg: MetaConfig, leadId: string, formId: string, adId: string): Promise<boolean> {
  const ref = metaLeadsCol(orgId).doc(leadId);
  return db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return false;
    tx.create(ref, {
      status: metaLeadMachine.start('RECEIVED'),
      pageId: cfg.pageId,
      formId,
      adId,
      branchId: branchFor(cfg, formId),
      tries: 0,
      error: null,
      enquiryId: null,
      receivedAt: FieldValue.serverTimestamp(),
      nextTryAt: Timestamp.now(),
    });
    return true;
  });
}

/** One lead's answers as Meta gives them. */
interface LeadData {
  created_time?: string;
  form_id?: string;
  platform?: string;
  field_data?: { name?: string; values?: string[] }[];
}

/** Who the lead is, from the form's answers: the standard questions by name, the rest kept as notes. */
export function personOf(lead: LeadData) {
  const answers = new Map((lead.field_data ?? []).map((f) => [String(f.name ?? '').toLowerCase(), (f.values ?? []).join(', ').trim()]));
  const take = (...keys: string[]) => {
    for (const k of keys) {
      const v = answers.get(k);
      if (v) {
        answers.delete(k);
        return v;
      }
    }
    return '';
  };
  const full = take('full_name', 'name');
  const first = take('first_name');
  const last = take('last_name');
  const name = (full || [first, last].filter(Boolean).join(' ') || 'Facebook lead').slice(0, 80);
  const phone = take('phone_number', 'phone', 'mobile_number');
  const email = take('email', 'work_email');
  const notes = [...answers]
    .filter(([, v]) => v)
    .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`)
    .join('\n')
    .slice(0, 2000);
  const platform = lead.platform === 'ig' ? 'ig' : lead.platform === 'fb' ? 'fb' : null;
  return { name, phone, email: z.email().max(120).safeParse(email).success ? email : '', notes, platform } as const;
}

/**
 * Takes in a noted lead (status RECEIVED): asks Facebook for the person's answers, then makes the enquiry at the
 * form's branch (or adds a note to their open one) in one transaction with the lead marked done. A failure counts a
 * try; after MAX_TRIES the lead is FAILED and waits for a Super Admin. Idempotent: a lead done already is left alone.
 */
export async function processLead(orgId: string, leadId: string): Promise<void> {
  const ref = metaLeadsCol(orgId).doc(leadId);
  const snap = await ref.get();
  if (!snap.exists || snap.get('status') !== 'RECEIVED') return;
  const branchId = (snap.get('branchId') as string | null) ?? null;
  try {
    if (!branchId) throw new GraphError(0, 'No branch is chosen for this lead form. Choose one (or a default branch), then retry it.');
    if ((await moduleStateAt(orgId, 'enquiries', branchId)) !== 'ON') throw new GraphError(0, 'Enquiries is not switched on at the branch for this form.');
    const keys = await loadKeys(orgId);
    if (!keys.pageToken || !keys.appSecret) throw new GraphError(0, 'The page access token or app secret is missing.');
    const lead = await graphGet<LeadData>(`/${leadId}`, { fields: 'created_time,field_data,form_id,platform' }, keys.pageToken, keys.appSecret);
    const p = personOf(lead);
    const phone = phoneOrNull(p.phone);
    const result = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(ref);
      if (fresh.get('status') !== 'RECEIVED') return null;
      const [done, same] = await Promise.all([tx.get(sourceRef(orgId, `meta_${leadId}`)), openWithPhone(tx, orgId, phone), readActiveBranch(tx, orgId, branchId)]);
      const n = {
        orgId,
        branchId,
        source: p.platform === 'ig' ? ('INSTAGRAM' as const) : ('FACEBOOK' as const),
        name: p.name,
        phone,
        email: p.email,
        interests: { children: false, adult: false, planId: null, planName: null },
        notes: [p.phone && !phone ? `Phone given: ${p.phone}` : '', p.notes].filter(Boolean).join('\n'),
        owner: null,
        referrer: null,
        origin: { kind: 'META' as const, leadId, formId: String(fresh.get('formId') ?? ''), platform: p.platform },
      };
      const by = { actorUid: 'system' };
      const existing = same.find((d) => d.get('branchId') === branchId) ?? same[0];
      const r = done.exists
        ? { enquiryId: done.get('enquiryId') as string, branchId, merged: false }
        : existing
          ? { ...noteAskedAgain(tx, orgId, existing, n, by), branchId: existing.get('branchId') as string, merged: true }
          : { ...writeNewEnquiry(tx, n, by), branchId, merged: false };
      if (!done.exists) tx.create(sourceRef(orgId, `meta_${leadId}`), { enquiryId: r.enquiryId, createdAt: FieldValue.serverTimestamp() });
      tx.update(ref, { status: metaLeadMachine.assert('RECEIVED', 'DONE'), enquiryId: r.enquiryId, error: null, doneAt: FieldValue.serverTimestamp() });
      return { ...r, name: n.name, source: n.source };
    });
    // Told at the branch whose enquiry it is (another branch's, when it joined their open one).
    if (result) await announce(orgId, result.branchId, result, result.name, result.source === 'INSTAGRAM' ? 'From an Instagram lead form' : 'From a Facebook lead form', `meta_${leadId}`);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await db.runTransaction(async (tx) => {
      const fresh = await tx.get(ref);
      if (fresh.get('status') !== 'RECEIVED') return;
      const tries = Number(fresh.get('tries') ?? 0) + 1;
      const failed = tries >= MAX_TRIES;
      tx.update(ref, {
        tries,
        error: message.slice(0, 300),
        // Waits longer after each try (5, 10, 20… minutes); the job picks it up when due.
        nextTryAt: Timestamp.fromMillis(Date.now() + 5 * 60_000 * 2 ** (tries - 1)),
        ...(failed ? { status: metaLeadMachine.assert('RECEIVED', 'FAILED') } : {}),
      });
    });
    if (!(e instanceof GraphError)) logger.error('meta leads: lead failed', { orgId, leadId, error: message });
  }
}

/** The leads due another try (the hourly job). */
export async function retryDueLeads(orgId: string, limit = 50) {
  const due = await metaLeadsCol(orgId).where('status', '==', 'RECEIVED').where('nextTryAt', '<=', Timestamp.now()).limit(limit).get();
  for (const d of due.docs) await processLead(orgId, d.id);
  return due.size;
}
