// The asset register (docs/BRANCH_OPS.md §4): what an asset holds, its history, its documents, and who sees it.
import { randomUUID } from 'node:crypto';

import { type DocumentSnapshot, FieldValue, type Transaction } from 'firebase-admin/firestore';
import { discardFile, placeIsFree, readUpload, savedAs, storedFile, type Upload } from '../cashbook/files.js';
import type { Doer, Receipt } from '../cashbook/model.js';
import { assetsCol } from '../core/assetHolders.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { filePath } from '../core/files.js';
import type { Actor } from '../core/rbac.js';
import { saveFile } from '../core/storage.js';
import type { AssetStatus } from '../machines/branchOps.js';

// The collection is named in core/assetHolders.ts, which answers HR what someone holds (D27).
export { assetsCol };
/** What happened to each asset, newest last: one record per event, naming the employee when there is one. */
export const eventsCol = (orgId: string) => db.collection(`orgs/${orgId}/assetEvents`);
// Not "documents": the rules open every collection of that name to HR as employees' documents ({path=**}/documents).
export const documentsCol = (orgId: string, assetId: string) => db.collection(`orgs/${orgId}/assets/${assetId}/attachments`);

export const CATEGORIES = ['SCANNER', 'PC', 'PRINTER', 'BIKE', 'OTHER'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CONDITIONS = ['GOOD', 'FAIR', 'POOR'] as const;
export type Condition = (typeof CONDITIONS)[number];
export const DOCUMENT_KINDS = ['INVOICE', 'WARRANTY', 'AMC', 'OTHER'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const EVENT_KINDS = ['ADDED', 'EDITED', 'HANDED_OUT', 'RETURNED', 'MOVED', 'REPAIR_SENT', 'REPAIR_BACK', 'REPAIRED', 'DISPOSED'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
/** The most documents one asset keeps. */
export const MAX_DOCUMENTS = 20;
/** Reminders go this many days before a warranty or AMC ends (and again a week before). */
export const EXPIRY_DAYS = [30, 7] as const;

export interface Holder {
  employeeId: string;
  uid: string | null;
  name: string;
  since: string;
}

export interface Asset {
  tag: string;
  name: string;
  category: Category;
  make: string;
  model: string;
  serial: string;
  branchId: string;
  status: AssetStatus;
  holder: Holder | null;
  purchase: { date: string | null; priceMinor: number | null; vendorId: string | null; vendorName: string; invoiceNumber: string };
  warrantyUntil: string | null;
  amcUntil: string | null;
  condition: Condition;
  notes: string;
  disposal: { on: string; reason: string; valueMinor: number | null; by: Doer } | null;
  documentCount: number;
}

export interface AssetEvent {
  assetId: string;
  tag: string;
  branchId: string;
  kind: EventKind;
  employeeId: string | null;
  name: string | null;
  condition: Condition | null;
  note: string;
  costMinor: number | null;
  fromBranchId: string | null;
  toBranchId: string | null;
  by: Doer;
}

export interface AssetDocument extends Receipt {
  kind: DocumentKind;
  by: Doer;
}

const iso = (t: FirebaseFirestore.Timestamp | null | undefined) => t?.toDate().toISOString() ?? null;

/** Within `days` of a date (a warranty or AMC end), from `today`: not yet past it. */
export const endsWithin = (until: string | null, today: string, days: number) =>
  !!until && until >= today && until <= new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** An asset as the console shows it. */
export function assetView(d: DocumentSnapshot, today: string) {
  const a = d.data() as Asset & { createdAt?: FirebaseFirestore.Timestamp; updatedAt?: FirebaseFirestore.Timestamp };
  const live = a.status !== 'DISPOSED';
  return {
    assetId: d.id,
    tag: a.tag,
    name: a.name,
    category: a.category,
    make: a.make,
    model: a.model,
    serial: a.serial,
    branchId: a.branchId,
    status: a.status,
    holder: a.holder,
    purchase: a.purchase,
    warrantyUntil: a.warrantyUntil,
    amcUntil: a.amcUntil,
    warrantyEndingSoon: live && endsWithin(a.warrantyUntil, today, EXPIRY_DAYS[0]),
    amcEndingSoon: live && endsWithin(a.amcUntil, today, EXPIRY_DAYS[0]),
    condition: a.condition,
    notes: a.notes,
    disposal: a.disposal,
    documentCount: a.documentCount ?? 0,
    createdAt: iso(a.createdAt),
    updatedAt: iso(a.updatedAt),
  };
}

export async function readAsset(tx: Transaction, orgId: string, assetId: string) {
  const snap = await tx.get(assetsCol(orgId).doc(assetId));
  if (!snap.exists) throw errors.notFound('Asset');
  return { snap, a: snap.data() as Asset };
}

/** Whether the caller manages the assets of a branch (sees them too); else refuses those who don't see them. */
export async function requireViewer(actor: Actor, orgId: string, branchId: string, tx?: Transaction): Promise<boolean> {
  if (await actor.can('assets.manage', orgId, branchId, tx)) return true;
  if (await actor.can('assets.view', orgId, branchId, tx)) return false;
  throw errors.forbidden();
}

/** Writes one event of an asset's history (in the write phase of a transaction). */
export function writeEvent(
  tx: Transaction,
  orgId: string,
  assetId: string,
  a: Pick<Asset, 'tag' | 'branchId'>,
  e: Partial<Omit<AssetEvent, 'assetId' | 'tag' | 'by'>> & { kind: EventKind; by: Doer },
) {
  tx.create(eventsCol(orgId).doc(), {
    assetId,
    tag: a.tag,
    branchId: e.branchId ?? a.branchId,
    kind: e.kind,
    employeeId: e.employeeId ?? null,
    name: e.name ?? null,
    condition: e.condition ?? null,
    note: e.note ?? '',
    costMinor: e.costMinor ?? null,
    fromBranchId: e.fromBranchId ?? null,
    toBranchId: e.toBranchId ?? null,
    by: e.by,
    at: FieldValue.serverTimestamp(),
  });
}

/** Saves an asset's document before the transaction (the command's prepare step): a PDF or a photo. */
export async function stageDocument(orgId: string, assetId: string, upload: Upload): Promise<Receipt & { documentId: string }> {
  const read = readUpload(upload);
  const documentId = `d-${randomUUID()}`;
  const path = filePath('assetFile', { orgId, assetId, file: `${documentId}.${read.ext}` });
  await placeIsFree(path);
  const saved = await saveFile(path, read.bytes, savedAs(read));
  return { ...storedFile(saved, upload, read), documentId };
}

export const discardDocument = (staged: Pick<Receipt, 'path' | 'bucket'> | null | undefined) => discardFile(staged);
