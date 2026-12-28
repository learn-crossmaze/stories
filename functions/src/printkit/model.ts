// The print & brand kit (docs/PRINT_KIT.md, D84, D160): items, their versions and files, and what each organization
// has taken of them. Two kinds of kit:
//   - head office's, seen by every organization: one platform collection (`printKitItems`), changed by those who hold
//     `printkit.manage` in the corporate organization (core/rbac.ts `canCatalog`), in the platform audit log;
//   - an organization's own (`orgs/{o}/printKitItems`): a branch's items (its signage with its address), seen only at
//     that branch, or the whole organization's, seen at all its branches; kept with `printkit.own` at the item's
//     branch (all branches for the organization's items), in the organization's audit log. No other organization
//     reads them, head office included, nor a Super Admin: rights to own items come from a membership of the
//     organization alone (`ownRights`), never from being a Super Admin.
import type { DocumentReference, DocumentSnapshot, Timestamp, Transaction } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';

import { controlRef, printCategoriesOf } from '../core/control.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { type Actor, ALL_BRANCHES, type BranchScope, coversBranch, holds } from '../core/rbac.js';
import { cachedDoc } from '../core/readCache.js';
import { id } from '../core/schemas.js';
import type { StaffRef } from '../core/staff.js';
import { downloadUrl } from '../core/storage.js';
import type { StoredFile } from '../core/uploads.js';
import type { PrintItemStatus } from '../machines/printkit.js';

/** Which kit an item is in: head office's, or the caller's organization's own. */
export const KITS = ['HEAD_OFFICE', 'OWN'] as const;
export type Kit = (typeof KITS)[number];
export const kitField = z.enum(KITS).default('HEAD_OFFICE');

/** Where the branch's details go on a filled item, and what its QR code opens. */
export const FILL_PLACES = ['TOP', 'BOTTOM'] as const;
export const QR_TARGETS = ['JOIN', 'WEBSITE', 'NONE'] as const;

/** A version's files: the one to print (a PDF, or a PNG or JPEG picture), and the designer's CorelDRAW and Illustrator files. */
export const FILE_ROLES = ['PRINT', 'CDR', 'AI'] as const;
export type FileRole = (typeof FILE_ROLES)[number];
export const SOURCE_ROLES = ['CDR', 'AI'] as const;
export type SourceRole = (typeof SOURCE_ROLES)[number];

/** Largest file of the kit: uploaded by the browser straight to Storage (storage.rules says the same). */
export const MAX_KIT_BYTES = 30 * 1024 * 1024;
/**
 * Largest PDF of an item branches fill in: the filled copy goes back in a function's answer (base64), which carries
 * about 10 MB. Also the most a file sent with a command could be, before files went straight to Storage.
 */
export const MAX_FILL_BYTES = 7_000_000;
/** Versions one item keeps (each a file in Storage). */
export const MAX_VERSIONS = 50;
/** An item is "new" to branches for this many days after a version is added. */
export const NEW_FOR_DAYS = 30;

export interface Fill {
  place: (typeof FILL_PLACES)[number];
  qr: (typeof QR_TARGETS)[number];
}

/** A file of the kit uploaded straight to Storage: its record is its upload slot (`printKitFiles/{slotId}`). */
export interface KitFile extends StoredFile {
  slotId: string;
}

/** A print file's preview picture: its first page, at most 640 px, read by an address with a token (D160). */
export interface Thumb {
  path: string;
  bucket: string;
  token: string;
  width: number;
  height: number;
}

/**
 * One version as the item keeps it: its print file (path, bucket, type, size, name; where it is in Storage never
 * leaves the server), the CorelDRAW and Illustrator files kept with it, and its preview. Versions added before files
 * went straight to Storage have no `slotId`, no source files and no preview.
 */
export interface Version extends StoredFile {
  versionId: string;
  number: number;
  note: string;
  by: StaffRef;
  at: Timestamp;
  slotId?: string;
  cdr?: KitFile | null;
  ai?: KitFile | null;
  thumb?: Thumb | null;
  /**
   * Whether its print file can be filled in with a branch's details: a PDF of MAX_FILL_BYTES at most that pdf-lib
   * opens (not locked or damaged), checked when it was added. Absent on versions added before it was recorded.
   */
  fillable?: boolean;
}

export interface PrintItem {
  title: string;
  category: string;
  /** The organization's words for a category it added ('' for a standard one: the console words it). */
  categoryLabel?: string;
  /** Its size as printed, in words ("A3 poster", "85 × 55 mm card", "1080 × 1080 px"). */
  size: string;
  material?: string;
  colours?: string;
  finish?: string;
  /** Notes: where it is used, who prints it, how many. */
  description: string;
  status: PrintItemStatus;
  /** An own item's organization and branch (null branch: the whole organization's); both null for head office's. */
  orgId?: string | null;
  branchId?: string | null;
  /** Versions added so far; the newest is `current` (null until the first is added). */
  version: number;
  current: Version | null;
  /** null: downloaded as it is; else a PDF the branch's details are added to (docs/PRINT_KIT.md). */
  fill: Fill | null;
  downloads: number;
  fills: number;
  createdBy: StaffRef;
}

/** Where a kit's items are: head office's for every organization, or the organization's own. */
export const itemsCol = (kit: Kit, orgId: string) => (kit === 'OWN' ? db.collection(`orgs/${orgId}/printKitItems`) : db.collection('printKitItems'));
export const versionsCol = (kit: Kit, orgId: string, itemId: string) => itemsCol(kit, orgId).doc(itemId).collection('versions');
/** What one organization has taken of a head office item: its downloads and filled copies, counted for head office. */
export const useRef = (orgId: string, itemId: string) => db.doc(`orgs/${orgId}/printKitUse/${itemId}`);
/** Upload slots, which become the records of the files kept (printkit/uploads.ts). */
export const slotsCol = () => db.collection('printKitFiles');
/** A pass to read one stored file from the browser, for a few minutes (storage.rules). */
export const passRef = (uid: string, slotId: string) => db.doc(`printKitPasses/${uid}_${slotId}`);
/** How long a pass to read a file lasts. */
export const PASS_MINUTES = 10;

/** Whether a print file is a PDF small enough to fill in (whether it opens is `fillable`). */
export const fillSized = (f: Pick<StoredFile, 'contentType' | 'size'>) => f.contentType === 'application/pdf' && f.size <= MAX_FILL_BYTES;

/** Whether pdf-lib opens a stored PDF: one that is locked or damaged can't be filled in. */
export async function opensForFill(f: Pick<StoredFile, 'path' | 'bucket'>): Promise<boolean> {
  const [bytes] = await getStorage().bucket(f.bucket).file(f.path).download();
  return PDFDocument.load(bytes).then(
    () => true,
    () => false,
  );
}

/** The inputs that name an item: the organization the caller works in, which kit, and the item. */
export const itemRef = { orgId: id, kit: kitField, printItemId: id };

export async function loadItem(tx: Pick<Transaction, 'get'> | null, kit: Kit, orgId: string, itemId: string): Promise<{ ref: DocumentReference; snap: DocumentSnapshot; item: PrintItem }> {
  const ref = itemsCol(kit, orgId).doc(itemId);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw errors.notFound('Item');
  return { ref, snap, item: snap.data() as PrintItem };
}

/** Whether the caller keeps head office's kit (head office's `printkit.manage`, or a Super Admin). */
export const keepsKit = (actor: Actor, tx?: Transaction) => actor.canCatalog('printkit.manage', tx);

/** What someone may do with an organization's own items (`ownRights`). */
export interface OwnRights {
  /** Whether they take own items shown at a branch, or (null) the organization's: `printkit.use` there. */
  uses(branchId: string | null): boolean;
  /** Whether they keep own items at a branch, or (null) the organization's: `printkit.own` there (all branches). */
  keeps(branchId: string | null): boolean;
  /** Whether they keep own items anywhere, and the branches of their membership. */
  keepsSome: boolean;
  branchIds: BranchScope;
}

/**
 * What the caller may do with an organization's own items, from their active membership of it alone: a Super Admin
 * with no membership there (or anyone of another organization) has none (D160: only the organization sees them).
 * Tests the rights it reads, so it is the call's decision.
 */
export async function ownRights(actor: Actor, orgId: string, tx?: Transaction): Promise<OwnRights> {
  const m = await actor.membership(orgId, tx);
  actor.recordDecision();
  const has = (perm: 'printkit.use' | 'printkit.own') => !!m && holds(m, perm);
  return {
    uses: (branchId) => has('printkit.use') && (branchId === null || coversBranch(m!.branchIds, branchId)),
    keeps: (branchId) => has('printkit.own') && coversBranch(m!.branchIds, branchId ?? ALL_BRANCHES),
    keepsSome: has('printkit.own'),
    branchIds: m?.branchIds ?? [],
  };
}

/** Whether the caller keeps an organization's own items at a branch, or (null) the whole organization's. */
export const keepsOwn = async (actor: Actor, orgId: string, branchId: string | null, tx?: Transaction) => (await ownRights(actor, orgId, tx)).keeps(branchId);

/** Whether the caller keeps this item: head office's kit, or an own item at its branch. */
export const keepsItem = (actor: Actor, kit: Kit, orgId: string, item: Pick<PrintItem, 'branchId'>, tx?: Transaction) =>
  kit === 'OWN' ? keepsOwn(actor, orgId, item.branchId ?? null, tx) : keepsKit(actor, tx);

/** Refuses someone who doesn't keep the item, in words that say whose it is. */
export async function requireKeeper(actor: Actor, kit: Kit, orgId: string, item: Pick<PrintItem, 'branchId'>, tx?: Transaction) {
  if (await keepsItem(actor, kit, orgId, item, tx)) return;
  throw errors.forbidden(
    kit === 'HEAD_OFFICE'
      ? 'Only head office changes its print & brand kit.'
      : item.branchId
        ? 'Only those who keep this branch’s own items change them.'
        : 'Only those who keep the organisation’s own items change them.',
  );
}

/**
 * Whether the caller may see and take an item for their organization. Head office's: `printkit.use` anywhere in the
 * organization, or keeping the kit. An own item: `printkit.use` at its branch (anywhere in the organization for the
 * organization's), or keeping it.
 */
export async function maySee(actor: Actor, kit: Kit, orgId: string, item: Pick<PrintItem, 'branchId'>): Promise<boolean> {
  if (kit === 'HEAD_OFFICE') return (await actor.can('printkit.use', orgId)) || (await keepsKit(actor));
  const branchId = item.branchId ?? null;
  const own = await ownRights(actor, orgId);
  return own.uses(branchId) || own.keeps(branchId);
}

/** Whether an own item is shown at a branch (its own branch, or every branch for the organization's). */
export const shownAt = (item: Pick<PrintItem, 'branchId'>, branchId: string) => !item.branchId || item.branchId === branchId;

/**
 * The organization a head office item's download or fill counts for: the one asked about, only when the caller takes
 * the kit's items there as its staff (`printkit.use` in an active membership). Head office's keepers looking at the kit
 * for another organization, and Super Admins, count for the item alone. An own item counts for the item alone.
 */
export async function countsFor(actor: Actor, kit: Kit, orgId: string): Promise<string | null> {
  if (kit === 'OWN' || actor.isSuperAdmin) return null;
  return (await actor.can('printkit.use', orgId)) ? orgId : null;
}

/** Head office: the corporate organization, whose Master Control lists the categories of head office's kit. */
export async function headOfficeId(): Promise<string | null> {
  const snap = await db.collection('orgs').where('type', '==', 'CORPORATE').limit(1).get();
  return snap.docs[0]?.id ?? null;
}

/** The categories a kit's items may be given: head office's list for its kit, else the organization's. */
export async function categoriesFor(kit: Kit, orgId: string, tx?: Transaction) {
  const owner = kit === 'OWN' ? orgId : await headOfficeId();
  if (!owner) return printCategoriesOf(undefined);
  return printCategoriesOf(tx ? await tx.get(controlRef(owner)) : await cachedDoc(controlRef(owner)));
}

const iso = (t: unknown) => (t && typeof (t as Timestamp).toDate === 'function' ? (t as Timestamp).toDate().toISOString() : null);

/** A preview's address (none for a version without one). */
export const thumbUrl = (t: Thumb | null | undefined) => (t ? downloadUrl(t.bucket, t.path, t.token) : null);

/** A file of a version as screens show it: its name, type and size (never where it is kept). */
const fileRow = (f: StoredFile | null | undefined) => (f ? { fileName: f.fileName, contentType: f.contentType, size: f.size } : null);

/** A version as screens show it. */
export function versionRow(v: Version) {
  return {
    versionId: v.versionId,
    number: v.number,
    note: v.note,
    by: v.by,
    at: iso(v.at),
    print: fileRow(v),
    cdr: fileRow(v.cdr),
    ai: fileRow(v.ai),
    thumbUrl: thumbUrl(v.thumb),
  };
}

/** An item as the kit's page shows it. */
export function itemRow(d: DocumentSnapshot, kit: Kit, canManage: boolean, now = Date.now()) {
  const i = d.data() as PrintItem;
  const at = i.current ? iso(i.current.at) : null;
  return {
    id: d.id,
    kit,
    branchId: i.branchId ?? null,
    title: i.title,
    category: i.category,
    categoryLabel: i.categoryLabel ?? '',
    size: i.size,
    material: i.material ?? '',
    colours: i.colours ?? '',
    finish: i.finish ?? '',
    description: i.description,
    status: i.status,
    version: i.version,
    fill: i.fill,
    current: i.current ? versionRow(i.current) : null,
    isNew: at !== null && now - Date.parse(at) < NEW_FOR_DAYS * 86_400_000,
    downloads: i.downloads,
    fills: i.fills,
    canManage,
  };
}
