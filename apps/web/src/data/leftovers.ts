// Master Control → Leftover files (Super Admins; docs/ARCHITECTURE.md §5, Stored files): files in the places the app
// stores files that no record owns any more. Server: functions/src/platform/files.ts and platform/leftovers.ts; the
// places are the file register, functions/src/core/files.ts (src/test/leftoverFiles.test.tsx checks this list
// against it).
import { call, command } from './api';

/** The places in the file register, in its order. */
export const FILE_AREAS = [
  'cover',
  'siteImage',
  'cv',
  'applicationCv',
  'hrFile',
  'joiningFile',
  'employeePhoto',
  'cashReceipt',
  'cashSpendFile',
  'staffCashFile',
  'expenseFile',
  'vendorDocument',
  'purchaseOrderPdf',
  'receiptPdf',
  'upkeepPhoto',
  'checklistPhoto',
  'circularPdf',
  'assetFile',
  'memberLetterPdf',
  'albumPhoto',
  'albumThumb',
  'incidentFile',
  'printKitFile',
  'printKitUpload',
  'printKitThumb',
  'kioskScanPhoto',
  'logo',
] as const;
export type FileArea = (typeof FILE_AREAS)[number];

/** Why a file is a leftover: its record is gone, its record no longer uses it, or it has a name StoryMaze never gives. */
export type LeftoverWhy = 'RECORD_GONE' | 'NOT_USED' | 'UNKNOWN_NAME';

export interface Leftover {
  path: string;
  /** In bytes. */
  size: number;
  /** When it was stored (ISO), or null. */
  created: string | null;
  area: FileArea;
  why: LeftoverWhy;
}

interface ScanPage {
  area: FileArea;
  next: string | null;
  leftovers: Leftover[];
  inUse: number;
  tooNew: number;
}

export interface LeftoverScan {
  leftovers: Leftover[];
  /** Files a record uses. */
  inUse: number;
  /** Files stored in the last two days, left alone (an upload may be on its way). */
  tooNew: number;
}

/** Where the search has got to, for the page to say. */
export interface ScanProgress {
  area: FileArea;
  page: number;
}

/** Every place, a page at a time (one page is one call, so no call runs long). Changes nothing. */
export async function findLeftovers(onProgress?: (p: ScanProgress) => void): Promise<LeftoverScan> {
  const out: LeftoverScan = { leftovers: [], inUse: 0, tooNew: 0 };
  for (const area of FILE_AREAS) {
    let pageToken: string | null = null;
    let page = 0;
    do {
      onProgress?.({ area, page: ++page });
      const found: ScanPage = await call<ScanPage>('platform-leftoverFiles', { area, pageToken });
      out.leftovers.push(...found.leftovers);
      out.inUse += found.inUse;
      out.tooNew += found.tooNew;
      pageToken = found.next;
    } while (pageToken);
  }
  return out;
}

/** At most this many files go in one call (the server's limit, functions/src/platform/files.ts DELETE_BATCH). */
export const DELETE_BATCH = 300;

interface Deleted {
  deleted: string[];
  bytes: number;
  kept: { inUse: number; tooNew: number; outside: number; missing: number };
}

export interface LeftoversDeleted {
  /** The files deleted. */
  deleted: string[];
  bytes: number;
  /** Files a record took since the list was made, which stay. */
  nowInUse: number;
  /** Files already gone. */
  missing: number;
}

/** Deletes the files, a batch at a time; each is looked at again first, and only those still leftovers go. */
export async function deleteLeftovers(paths: string[], onProgress?: (done: number) => void): Promise<LeftoversDeleted> {
  const out: LeftoversDeleted = { deleted: [], bytes: 0, nowInUse: 0, missing: 0 };
  for (let i = 0; i < paths.length; i += DELETE_BATCH) {
    const r = await command<Deleted>('platform-deleteLeftoverFiles', { paths: paths.slice(i, i + DELETE_BATCH) });
    out.deleted.push(...r.deleted);
    out.bytes += r.bytes;
    out.nowInUse += r.kept.inUse + r.kept.tooNew + r.kept.outside;
    out.missing += r.kept.missing;
    onProgress?.(Math.min(paths.length, i + DELETE_BATCH));
  }
  return out;
}
