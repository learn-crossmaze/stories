// The print and brand kit (docs/PRINT_KIT.md, D84): head office's items, their versions and files, and what each
// organization has taken of them. The kit is head office's, like the shared catalogue: one platform collection,
// changed by those who hold `printkit.manage` in the corporate organization (core/rbac.ts `canCatalog`).
import type { DocumentReference, DocumentSnapshot, Timestamp, Transaction } from 'firebase-admin/firestore';

import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { Actor } from '../core/rbac.js';
import type { StaffRef } from '../core/staff.js';
import type { StoredFile } from '../core/uploads.js';
import type { PrintItemStatus } from '../machines/printkit.js';

export const CATEGORIES = ['POSTER', 'STANDEE', 'VISITING_CARD', 'ID_CARD', 'SOCIAL', 'LOGO', 'OTHER'] as const;
export type Category = (typeof CATEGORIES)[number];
/** Where the branch's details go on a filled item, and what its QR code opens. */
export const FILL_PLACES = ['TOP', 'BOTTOM'] as const;
export const QR_TARGETS = ['JOIN', 'WEBSITE', 'NONE'] as const;

/** Largest print-ready file (a callable request carries 10 MB at most; base64 adds a third). */
export const MAX_PRINT_BYTES = 7_000_000;
/** Versions one item keeps (each a file in Storage). */
export const MAX_VERSIONS = 50;
/** An item is "new" to branches for this many days after a version is added. */
export const NEW_FOR_DAYS = 30;

export interface Fill {
  place: (typeof FILL_PLACES)[number];
  qr: (typeof QR_TARGETS)[number];
}

/** One version's file as the item keeps it (where it is in Storage never leaves the server). */
export interface Version extends StoredFile {
  versionId: string;
  number: number;
  note: string;
  by: StaffRef;
  at: Timestamp;
}

export interface PrintItem {
  title: string;
  category: Category;
  /** Its size as printed, in words ("A3 poster", "85 × 55 mm card", "1080 × 1080 px"). */
  size: string;
  description: string;
  status: PrintItemStatus;
  /** Versions added so far; the newest is `current` (null until the first is added). */
  version: number;
  current: Version | null;
  /** null: downloaded as it is; else a PDF the branch's details are added to (docs/PRINT_KIT.md). */
  fill: Fill | null;
  downloads: number;
  fills: number;
  createdBy: StaffRef;
}

export const itemsCol = () => db.collection('printKitItems');
export const versionsCol = (itemId: string) => db.collection(`printKitItems/${itemId}/versions`);
/** What one organization has taken of an item: its downloads and filled copies, counted for head office. */
export const useRef = (orgId: string, itemId: string) => db.doc(`orgs/${orgId}/printKitUse/${itemId}`);

export async function loadItem(tx: Pick<Transaction, 'get'> | null, itemId: string): Promise<{ ref: DocumentReference; snap: DocumentSnapshot; item: PrintItem }> {
  const ref = itemsCol().doc(itemId);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw errors.notFound('Item');
  return { ref, snap, item: snap.data() as PrintItem };
}

/** Whether the caller keeps the kit (head office's `printkit.manage`, or a Super Admin). */
export const keepsKit = (actor: Actor, tx?: Transaction) => actor.canCatalog('printkit.manage', tx);

/**
 * Whether the caller may take items for an organization: `printkit.use` there (at `branchId`, when given; else at any
 * of their branches), or keeps the kit.
 */
export async function mayUse(actor: Actor, orgId: string, branchId?: string): Promise<boolean> {
  return (await actor.can('printkit.use', orgId, branchId)) || (await keepsKit(actor));
}

/**
 * The organization a download or fill counts for: the one asked about, only when the caller takes the kit's items
 * there as its staff (`printkit.use` in an active membership). Head office's keepers looking at the kit for another
 * organization, and Super Admins, count for the item alone: no organization's use is changed by someone outside it,
 * nor kept for one that doesn't exist.
 */
export async function countsFor(actor: Actor, orgId: string): Promise<string | null> {
  if (actor.isSuperAdmin) return null;
  return (await actor.can('printkit.use', orgId)) ? orgId : null;
}

const iso = (t: unknown) => (t && typeof (t as Timestamp).toDate === 'function' ? (t as Timestamp).toDate().toISOString() : null);

/** An item as the kit's page shows it (never where its files are kept). */
export function itemRow(d: DocumentSnapshot, now = Date.now()) {
  const i = d.data() as PrintItem & { updatedAt?: unknown };
  const at = i.current ? iso(i.current.at) : null;
  return {
    id: d.id,
    title: i.title,
    category: i.category,
    size: i.size,
    description: i.description,
    status: i.status,
    version: i.version,
    fill: i.fill,
    current: i.current
      ? { versionId: i.current.versionId, number: i.current.number, fileName: i.current.fileName, contentType: i.current.contentType, size: i.current.size, note: i.current.note, at }
      : null,
    isNew: at !== null && now - Date.parse(at) < NEW_FOR_DAYS * 86_400_000,
    downloads: i.downloads,
    fills: i.fills,
  };
}
