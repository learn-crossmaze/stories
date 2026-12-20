// The print and brand kit (docs/PRINT_KIT.md, D84): head office's print-ready files, their versions, and the copies
// branches take, some filled in with the branch's details. Server: functions/src/printkit.
import { call, command } from './api';
import { downloadFile, toBase64 } from './files';

export const PRINT_CATEGORIES = ['POSTER', 'STANDEE', 'VISITING_CARD', 'ID_CARD', 'SOCIAL', 'LOGO', 'OTHER'] as const;
export type PrintCategory = (typeof PRINT_CATEGORIES)[number];
export const FILL_PLACES = ['TOP', 'BOTTOM'] as const;
export type FillPlace = (typeof FILL_PLACES)[number];
export const QR_TARGETS = ['JOIN', 'WEBSITE', 'NONE'] as const;
export type QrTarget = (typeof QR_TARGETS)[number];
/** Largest print-ready file the server takes. */
export const MAX_PRINT_BYTES = 7_000_000;

export interface Fill {
  place: FillPlace;
  qr: QrTarget;
}

export interface PrintItem {
  id: string;
  title: string;
  category: PrintCategory;
  size: string;
  description: string;
  status: 'ACTIVE' | 'ARCHIVED';
  version: number;
  fill: Fill | null;
  current: { versionId: string; number: number; fileName: string; contentType: string; size: number; note: string; at: string | null } | null;
  isNew: boolean;
  downloads: number;
  fills: number;
}

export interface ItemInput {
  title: string;
  category: PrintCategory;
  size: string;
  description: string;
  fill: Fill | null;
}

export interface Version {
  versionId: string;
  number: number;
  fileName: string;
  contentType: string;
  size: number;
  note: string;
  by: { uid: string; name: string };
  at: string;
}

export interface Use {
  orgId: string;
  orgName: string;
  downloads: number;
  fills: number;
}

export const listKit = (orgId: string, show: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE') => call<{ items: PrintItem[]; canManage: boolean }>('printkit-list', { orgId, show });
export const saveKitItem = (printItemId: string | null, input: ItemInput) => command<{ printItemId: string }>('printkit-save', { printItemId, ...input });
export async function addKitVersion(printItemId: string, file: File, note: string) {
  return command<{ versionId: string; number: number }>('printkit-addVersion', { printItemId, note, file: { fileName: file.name.slice(0, 120), content: await toBase64(file) } });
}
export const archiveKitItem = (printItemId: string, reason: string) => command('printkit-archive', { printItemId, reason });
export const restoreKitItem = (printItemId: string, reason: string) => command('printkit-restore', { printItemId, reason });
export const kitVersions = (printItemId: string) => call<{ versions: Version[]; use: Use[] }>('printkit-versions', { printItemId });
/** Saves an item's file (counted for head office); an earlier version only for head office. */
export const downloadKitItem = (orgId: string, printItemId: string, versionId: string | null = null) => downloadFile('printkit-download', { orgId, printItemId, versionId });
/** Saves an item filled in with the branch's details, as a PDF (counted for head office). */
export const fillKitItem = (orgId: string, branchId: string, printItemId: string) => downloadFile('printkit-fill', { orgId, branchId, printItemId });
