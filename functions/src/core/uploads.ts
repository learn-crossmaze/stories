// Files staff send with a command (receipts and bills, incident photos, print-ready files): uploaded as base64,
// recognised by their first bytes, kept private in Storage at a place in the file register (core/files.ts) and read
// back only through an action that checks who is asking. In the core so every module that takes an upload shares one
// set of rules (the cash book's receipts came first, cashbook/files.ts).
import { getStorage } from 'firebase-admin/storage';
import { z } from 'zod';

import { errors } from './errors.js';
import { bucket } from './storage.js';

/** Largest file accepted (a callable request carries at most 10 MB, and base64 adds a third). */
export const MAX_FILE_BYTES = 5_000_000;

/** What an upload may be, recognised by its first bytes (never by the name or type the browser sent). */
export const FILE_TYPES: { type: string; ext: string; matches: (b: Buffer) => boolean }[] = [
  { type: 'application/pdf', ext: 'pdf', matches: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { type: 'image/jpeg', ext: 'jpg', matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'image/png', ext: 'png', matches: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
];

/** A file sent with a command, of at most `maxBytes`: its name and its bytes in base64. */
export const uploadOf = (maxBytes: number) =>
  z.strictObject({
    fileName: z.string().trim().min(1).max(120),
    content: z
      .string()
      .min(8)
      .max(Math.ceil((maxBytes * 4) / 3) + 4),
  });

/** A file sent with a command (5 MB at most). */
export const upload = uploadOf(MAX_FILE_BYTES);
export type Upload = z.infer<typeof upload>;

/** What a stored upload is kept as on its record. */
export interface StoredFile {
  path: string;
  bucket: string;
  contentType: string;
  size: number;
  fileName: string;
}

/**
 * The bytes of an upload and what they are; refuses anything but a PDF, JPEG or PNG (or the `types` given) of
 * `maxBytes` at most.
 */
export function readUpload(u: Upload, maxBytes = MAX_FILE_BYTES, types = FILE_TYPES): { bytes: Buffer; type: string; ext: string } {
  const bytes = Buffer.from(u.content, 'base64');
  const kind = types.find((t) => t.matches(bytes));
  if (!kind) throw errors.invalid(types.length === FILE_TYPES.length ? 'Upload a photo (JPEG or PNG) or a PDF.' : `Upload a ${types.map((t) => t.ext.toUpperCase()).join(' or ')} file.`, 'content');
  if (bytes.length > maxBytes) throw errors.invalid(`The file is too large (${Math.floor(maxBytes / 1_000_000)} MB at most).`, 'content');
  return { bytes, type: kind.type, ext: kind.ext };
}

/**
 * Refuses to put an upload where a file already is (each place is new and unguessable, so one there means a retry
 * raced this one). Called in a command's prepare step, before its transaction, just before `saveFile`;
 * `discardFile` removes the saved file if the change does not commit.
 */
export async function placeIsFree(path: string): Promise<void> {
  const [exists] = await bucket().file(path).exists();
  if (exists) throw errors.conflict('RETRY');
}

/** How an upload is saved: private, never cached. */
export const savedAs = (read: { type: string }) => ({ contentType: read.type, metadata: { cacheControl: 'private, no-store' } });

/** What the record keeps about a saved upload. */
export function storedFile(file: { name: string; bucket: { name: string } }, u: Upload, read: { bytes: Buffer; type: string }): StoredFile {
  return { path: file.name, bucket: file.bucket.name, contentType: read.type, size: read.bytes.length, fileName: u.fileName };
}

export async function discardFile(stored: Pick<StoredFile, 'path' | 'bucket'> | null | undefined): Promise<void> {
  if (stored) await getStorage().bucket(stored.bucket).file(stored.path).delete({ ignoreNotFound: true });
}

/** A stored file's bytes, to send to someone allowed to see it. */
export async function readStored(stored: Pick<StoredFile, 'path' | 'bucket' | 'contentType' | 'fileName'>) {
  const [bytes] = await getStorage().bucket(stored.bucket).file(stored.path).download();
  return { fileName: stored.fileName, contentType: stored.contentType, content: bytes.toString('base64') };
}
