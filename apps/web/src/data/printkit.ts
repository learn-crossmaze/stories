// The print & brand kit (docs/PRINT_KIT.md, D84, D160): head office's print-ready files and each organisation's own,
// their versions and files, and the copies branches take, some filled in with the branch's details. Files go
// straight to Storage from the browser (resumable) into a slot the server opened, and are read back with a pass the
// server gives. Server: functions/src/printkit.
import { call, command } from './api';
import { downloadFile, fileFromBase64, saveFile } from './files';
import { loadBlob, uploadResumable } from './storage';

/** The standard categories (Master Control → Print & brand kit categories adds more and switches them off). */
export const PRINT_CATEGORIES = [
  'POSTER',
  'STANDEE',
  'VISITING_CARD',
  'ID_CARD',
  'SOCIAL',
  'LOGO',
  'OTHER',
  'BOOKMARK',
  'SHELF_SIGN',
  'SIGNAGE',
  'MEMBERSHIP_CARD',
  'CERTIFICATE',
  'BANNER',
  'STATIONERY',
  'TOTE_BAG',
  'MERCHANDISE',
] as const;
export type PrintCategory = (typeof PRINT_CATEGORIES)[number];
export const FILL_PLACES = ['TOP', 'BOTTOM'] as const;
export type FillPlace = (typeof FILL_PLACES)[number];
export const QR_TARGETS = ['JOIN', 'WEBSITE', 'NONE'] as const;
export type QrTarget = (typeof QR_TARGETS)[number];
export type Kit = 'HEAD_OFFICE' | 'OWN';
export type FileRole = 'PRINT' | 'CDR' | 'AI';
export type SourceRole = 'CDR' | 'AI';
/** Largest file of the kit (storage.rules says the same). */
export const MAX_KIT_BYTES = 30 * 1024 * 1024;
/** Largest PDF of an item branches fill in. */
export const MAX_FILL_BYTES = 7_000_000;
/** The types a print file may be. */
export const PRINT_TYPES = ['application/pdf', 'image/png', 'image/jpeg'];
/** Where own items may be added: "*" is every branch and the organisation's own. */
export const ALL_BRANCHES = '*';

export interface Fill {
  place: FillPlace;
  qr: QrTarget;
}

export interface Choice {
  key: string;
  label: string;
  off: boolean;
}

export interface KitFile {
  fileName: string;
  contentType: string;
  size: number;
}

export interface Version {
  versionId: string;
  number: number;
  note: string;
  by: { uid: string; name: string };
  at: string | null;
  print: KitFile | null;
  cdr: KitFile | null;
  ai: KitFile | null;
  thumbUrl: string | null;
}

export interface PrintItem {
  id: string;
  kit: Kit;
  /** An own item's branch; null for head office's items and the organisation's own. */
  branchId: string | null;
  title: string;
  category: string;
  categoryLabel: string;
  size: string;
  material: string;
  colours: string;
  finish: string;
  description: string;
  status: 'ACTIVE' | 'ARCHIVED';
  version: number;
  fill: Fill | null;
  current: Version | null;
  isNew: boolean;
  downloads: number;
  fills: number;
  /** Whether the caller keeps this item (adds versions, changes it, archives it). */
  canManage: boolean;
}

export interface ItemInput {
  title: string;
  category: string;
  size: string;
  material: string;
  colours: string;
  finish: string;
  description: string;
  fill: Fill | null;
}

export interface Use {
  orgId: string;
  orgName: string;
  downloads: number;
  fills: number;
}

export interface KitList {
  items: PrintItem[];
  /** Keeps head office's kit. */
  canManage: boolean;
  /** Where the caller may add own items: branch ids, or ["*"] for every branch and the organisation's. */
  ownBranches: string[];
  categories: Choice[];
  headOfficeCategories: Choice[];
}

/** Names an item to the server. */
const ref = (orgId: string, item: Pick<PrintItem, 'id' | 'kit'>) => ({ orgId, kit: item.kit, printItemId: item.id });

export const listKit = (orgId: string, show: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE') => call<KitList>('printkit-list', { orgId, show });

export interface SaveTarget {
  orgId: string;
  kit: Kit;
  /** null: a new item. */
  printItemId: string | null;
  branchId: string | null;
}
export const saveKitItem = (target: SaveTarget, input: ItemInput) => command<{ printItemId: string }>('printkit-save', { ...target, ...input });
export const archiveKitItem = (orgId: string, item: PrintItem, reason: string) => command('printkit-archive', { ...ref(orgId, item), reason });
export const restoreKitItem = (orgId: string, item: PrintItem, reason: string) => command('printkit-restore', { ...ref(orgId, item), reason });
export const kitVersions = (orgId: string, item: PrintItem) => call<{ versions: Version[]; use: Use[] }>('printkit-versions', ref(orgId, item));

/** What a browser gives as a print file's type, or the type its name says when it gives none. */
export function printTypeOf(file: File): string {
  if (file.type) return file.type;
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) return 'application/pdf';
  if (name.endsWith('.png')) return 'image/png';
  return name.endsWith('.jpg') || name.endsWith('.jpeg') ? 'image/jpeg' : '';
}

interface Slot {
  role: FileRole;
  slotId: string;
  path: string;
  contentType: string;
}

/**
 * Uploads files of a new version (or a designer's file for one) straight to Storage: the server opens a slot for each
 * after checking the caller keeps the item, then each goes up resumable. `onProgress` gets each file's share sent.
 */
async function uploadAll(orgId: string, item: PrintItem, files: { role: FileRole; file: File }[], onProgress: (role: FileRole, share: number) => void): Promise<Partial<Record<FileRole, string>>> {
  const { uploads } = await command<{ uploads: Slot[] }>('printkit-startUpload', {
    ...ref(orgId, item),
    files: files.map((f) => ({ role: f.role, fileName: f.file.name.slice(0, 120), size: f.file.size, contentType: f.role === 'PRINT' ? printTypeOf(f.file) : '' })),
  });
  const slots: Partial<Record<FileRole, string>> = {};
  await Promise.all(
    uploads.map(async (u) => {
      const f = files.find((x) => x.role === u.role);
      if (!f) return;
      await uploadResumable(u.path, f.file, u.contentType, (share) => onProgress(u.role, share));
      slots[u.role] = u.slotId;
    }),
  );
  return slots;
}

/** A new version of an item: its print file, and the CorelDRAW and Illustrator files if any. */
export async function addKitVersion(orgId: string, item: PrintItem, files: { print: File; cdr: File | null; ai: File | null }, note: string, onProgress: (role: FileRole, share: number) => void) {
  const list: { role: FileRole; file: File }[] = [{ role: 'PRINT', file: files.print }];
  if (files.cdr) list.push({ role: 'CDR', file: files.cdr });
  if (files.ai) list.push({ role: 'AI', file: files.ai });
  const slots = await uploadAll(orgId, item, list, onProgress);
  return command<{ versionId: string; number: number }>('printkit-addVersion', { ...ref(orgId, item), note, print: slots.PRINT, cdr: slots.CDR ?? null, ai: slots.AI ?? null });
}

/** A CorelDRAW or Illustrator file added to a version that has none. */
export async function addKitSource(orgId: string, item: PrintItem, versionId: string, role: SourceRole, file: File, onProgress: (share: number) => void) {
  const slots = await uploadAll(orgId, item, [{ role, file }], (_r, share) => onProgress(share));
  return command('printkit-addSource', { ...ref(orgId, item), versionId, role, slotId: slots[role] });
}

type Downloaded = { path: string; fileName: string; contentType: string; size: number } | { fileName: string; contentType: string; content: string };

/**
 * Saves a file of an item (counted once): its current print file, or a designer's file; an earlier version's only for
 * those who keep it. A file uploaded straight to Storage is read there with the pass the server gives; one sent
 * before that comes in the answer.
 */
export async function downloadKitFile(orgId: string, item: PrintItem, versionId: string | null = null, role: FileRole = 'PRINT') {
  const got = await call<Downloaded>('printkit-download', { ...ref(orgId, item), versionId, role });
  const file =
    'path' in got ? { url: URL.createObjectURL(new Blob([await loadBlob(got.path)], { type: got.contentType })), fileName: got.fileName } : fileFromBase64(got.content, got.contentType, got.fileName);
  saveFile(file);
  setTimeout(() => URL.revokeObjectURL(file.url), 60_000);
}

/** Saves an item filled in with the branch's details, as a PDF (counted). */
export const fillKitItem = (orgId: string, branchId: string, item: PrintItem) => downloadFile('printkit-fill', { orgId, branchId, kit: item.kit, printItemId: item.id });
