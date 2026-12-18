import type { DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import { areaFolder, FILE_AREA_KEYS, type FileAreaKey, fileAreaOf, holdsFile, ownerOf, showsFile, SITE_COLLECTIONS } from '../core/files.js';
import { db } from '../core/firebase.js';
import { bucket } from '../core/storage.js';

// Leftover files: files in a place of the file register (core/files.ts) that no record owns any more. Its record was
// deleted, or the file was replaced, removed or never recorded (an upload whose change did not commit). Master control
// → Leftover files (platform/files.ts, Super Admins) and the leftover-files script (tools/leftoverFiles.ts) share
// what is here: they list them first (changing nothing), then delete only after the person confirms, looking again
// just before, and the deletion is recorded in the platform's audit log. Files anywhere else in the bucket are never
// looked at.

/**
 * Files newer than this are left alone: an upload whose record is still being saved, or a website picture not yet in
 * a saved draft. Tests set it to 0, as they can't make old files. One page of a listing is at most `pageSize` files.
 */
export const LEFTOVER_RULES = { minAgeHours: 48, pageSize: 1000 };

/** A stored file as the tools see it. */
export interface StoredFile {
  path: string;
  size: number;
  /** When it was stored (ISO), or null when Storage doesn't say. */
  created: string | null;
}

/** Why a file is a leftover. */
export type LeftoverWhy =
  /** The record that owned it no longer exists. */
  | 'RECORD_GONE'
  /** Its record no longer uses it: replaced, removed, or an upload that was never recorded. */
  | 'NOT_USED'
  /** In an area's folder, but not under a name Stories gives its files. */
  | 'UNKNOWN_NAME';

export interface Leftover extends StoredFile {
  area: FileAreaKey;
  why: LeftoverWhy;
}

/** The bucket, as the tools use it (a stand-in in tests). */
export interface FileStore {
  /** One page of the files whose path starts with `prefix`, and the token of the next page (null: none). */
  list(prefix: string, pageToken: string | null, max: number): Promise<{ files: StoredFile[]; next: string | null }>;
  /** The files that exist among `paths`. */
  stat(paths: readonly string[]): Promise<StoredFile[]>;
  /** Deletes a file; one already gone is no error. */
  remove(path: string): Promise<void>;
}

type Bucket = ReturnType<typeof bucket>;

/** Files whose details are asked of Storage at once. */
const STAT_AT_ONCE = 50;

const described = (path: string, meta: { size?: string | number; timeCreated?: string }): StoredFile => ({
  path,
  size: Number(meta.size ?? 0) || 0,
  created: meta.timeCreated ?? null,
});

/** The project's bucket (or another one, for the script's `--bucket`). */
export function storageFiles(b: Bucket = bucket()): FileStore {
  return {
    async list(prefix, pageToken, max) {
      const [files, next] = await b.getFiles({ prefix, maxResults: max, autoPaginate: false, ...(pageToken ? { pageToken } : {}) });
      return { files: files.map((f) => described(f.name, f.metadata)), next: (next as { pageToken?: string } | null)?.pageToken ?? null };
    },
    async stat(paths) {
      const found: StoredFile[] = [];
      // A few at a time: the script looks at every leftover again before deleting, thousands in a large bucket.
      for (let i = 0; i < paths.length; i += STAT_AT_ONCE) {
        const some = await Promise.all(
          paths.slice(i, i + STAT_AT_ONCE).map(async (path) => {
            try {
              const [meta] = await b.file(path).getMetadata();
              return described(path, meta);
            } catch (e) {
              if ((e as { code?: unknown }).code === 404) return null;
              throw e;
            }
          }),
        );
        for (const f of some) if (f) found.push(f);
      }
      return found;
    },
    async remove(path) {
      await b.file(path).delete({ ignoreNotFound: true });
    },
  };
}

/** How the owners are read: plainly (a listing) or through the transaction that deletes (core/callable.ts). */
export interface OwnerReader {
  docs(paths: readonly string[]): Promise<DocumentSnapshot[]>;
  collection(name: string): Promise<DocumentSnapshot[]>;
}

export const plainReader: OwnerReader = {
  async docs(paths) {
    const out: DocumentSnapshot[] = [];
    for (let i = 0; i < paths.length; i += 300) out.push(...(await db.getAll(...paths.slice(i, i + 300).map((p) => db.doc(p)))));
    return out;
  },
  async collection(name) {
    return (await db.collection(name).get()).docs;
  },
};

export const transactionReader = (tx: Transaction): OwnerReader => ({
  docs: async (paths) => (paths.length ? tx.getAll(...paths.map((p) => db.doc(p))) : []),
  collection: async (name) => (await tx.get(db.collection(name))).docs,
});

/** The area whose folder a path is in (null: outside every area: never looked at, never deleted). */
const folderArea = (path: string): FileAreaKey | null => FILE_AREA_KEYS.find((a) => path.startsWith(areaFolder(a))) ?? null;

export interface Verdicts {
  leftovers: Leftover[];
  /** Files a record uses. */
  inUse: number;
  /** Files newer than `LEFTOVER_RULES.minAgeHours` (left: an upload may be on its way). */
  tooNew: number;
  /** Files outside every area's folder (never deleted). */
  outside: number;
}

/**
 * Which of these files are leftovers, by reading their owners now: the owning documents (one read each, shared by
 * files of the same record) and, for website pictures, every item of the website.
 */
export async function judge(reader: OwnerReader, files: readonly StoredFile[], now: Date): Promise<Verdicts> {
  const minAge = LEFTOVER_RULES.minAgeHours * 3_600_000;
  const out: Verdicts = { leftovers: [], inUse: 0, tooNew: 0, outside: 0 };
  const placed: { file: StoredFile; area: FileAreaKey; owner: ReturnType<typeof ownerOf> | null }[] = [];
  for (const file of files) {
    const area = folderArea(file.path);
    if (!area) {
      out.outside++;
      continue;
    }
    const created = file.created ? Date.parse(file.created) : NaN;
    if (!Number.isFinite(created) || now.getTime() - created < minAge) {
      out.tooNew++;
      continue;
    }
    const place = fileAreaOf(file.path);
    placed.push({ file, area, owner: place && place.area === area ? ownerOf(place) : null });
  }
  const docPaths = [...new Set(placed.flatMap((p) => (p.owner && 'doc' in p.owner ? [p.owner.doc] : [])))];
  const needSite = placed.some((p) => p.owner && 'shownOn' in p.owner);
  const [docs, site] = await Promise.all([
    reader.docs(docPaths),
    needSite ? Promise.all(SITE_COLLECTIONS.map((c) => reader.collection(c))) : Promise.resolve([]),
  ]);
  const byPath = new Map(docs.map((d) => [d.ref.path, d]));
  const siteText = site.flat().map((d) => JSON.stringify(d.data() ?? {}));
  for (const { file, area, owner } of placed) {
    let why: LeftoverWhy | null;
    if (!owner) why = 'UNKNOWN_NAME';
    else if ('shownOn' in owner) why = siteText.some((t) => showsFile(t, file.path)) ? null : 'NOT_USED';
    else {
      const snap = byPath.get(owner.doc);
      why = !snap?.exists ? 'RECORD_GONE' : holdsFile(snap.data(), owner.field, file.path) ? null : 'NOT_USED';
    }
    if (why) out.leftovers.push({ ...file, area, why });
    else out.inUse++;
  }
  return out;
}

export interface ScanPage extends Verdicts {
  area: FileAreaKey;
  /** The next page of this area's files (null: the area is done). */
  next: string | null;
}

/** One page of an area's files, judged (nothing is changed). */
export async function scanPage(store: FileStore, area: FileAreaKey, pageToken: string | null, now = new Date(), reader: OwnerReader = plainReader): Promise<ScanPage> {
  const page = await store.list(areaFolder(area), pageToken, LEFTOVER_RULES.pageSize);
  return { area, next: page.next, ...(await judge(reader, page.files, now)) };
}

/** Every area, every page (the script: no time limit). */
export async function scanAll(store: FileStore, now = new Date(), onPage?: (page: ScanPage) => void): Promise<Verdicts> {
  const all: Verdicts = { leftovers: [], inUse: 0, tooNew: 0, outside: 0 };
  for (const area of FILE_AREA_KEYS) {
    let token: string | null = null;
    do {
      const page: ScanPage = await scanPage(store, area, token, now);
      onPage?.(page);
      all.leftovers.push(...page.leftovers);
      all.inUse += page.inUse;
      all.tooNew += page.tooNew;
      all.outside += page.outside;
      token = page.next;
    } while (token);
  }
  return all;
}

/** Counts by area and by why, and the bytes, of files deleted (what the audit entry keeps besides their paths). */
export function tally(files: readonly Leftover[]) {
  const byArea: Partial<Record<FileAreaKey, number>> = {};
  const byWhy: Partial<Record<LeftoverWhy, number>> = {};
  let bytes = 0;
  for (const f of files) {
    byArea[f.area] = (byArea[f.area] ?? 0) + 1;
    byWhy[f.why] = (byWhy[f.why] ?? 0) + 1;
    bytes += f.size;
  }
  return { files: files.length, bytes, byArea, byWhy };
}

/** Deletes files one by one; those that failed are returned with the reason (the rest are gone). */
export async function removeAll(store: FileStore, paths: readonly string[]): Promise<{ path: string; error: string }[]> {
  const failed: { path: string; error: string }[] = [];
  for (let i = 0; i < paths.length; i += 20) {
    await Promise.all(
      paths.slice(i, i + 20).map((path) =>
        store.remove(path).catch((e: unknown) => {
          failed.push({ path, error: e instanceof Error ? e.message : String(e) });
        }),
      ),
    );
  }
  return failed;
}

const csvCell = (v: string | number) => (typeof v === 'number' || !/[",\n\r]/.test(v) ? String(v) : `"${v.replace(/"/g, '""')}"`);

/** The leftovers as CSV (the script's report): area, why, path, size in bytes, when stored. */
export function leftoversCsv(files: readonly Leftover[]): string {
  const rows = [['area', 'why', 'path', 'bytes', 'stored'], ...files.map((f) => [f.area, f.why, f.path, f.size, f.created ?? ''])];
  return `${rows.map((r) => r.map(csvCell).join(',')).join('\n')}\n`;
}
