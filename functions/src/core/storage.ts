import { getStorage } from 'firebase-admin/storage';

import { fileAreaOf } from './files.js';

// Cloud Storage helpers every module that keeps files uses (book covers, employee photos, website images,
// organization logos). In the core so a module can store a file without depending on another module.

/** Images accepted from staff, recognised by their first bytes (never by the name or type the browser sent). */
export const IMAGE_TYPES: { type: string; ext: string; matches: (b: Buffer) => boolean }[] = [
  { type: 'image/jpeg', ext: 'jpg', matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'image/png', ext: 'png', matches: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { type: 'image/webp', ext: 'webp', matches: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
];

export function bucket() {
  const configured = process.env.FIREBASE_CONFIG ? (JSON.parse(process.env.FIREBASE_CONFIG) as { storageBucket?: string }).storageBucket : undefined;
  const project = process.env.GCLOUD_PROJECT ?? process.env.GCP_PROJECT ?? 'demo-storymaze';
  return getStorage().bucket(configured || `${project}.firebasestorage.app`);
}

/** Public URL that works without Storage rules (Firebase download-token URL, emulator-aware). */
export function downloadUrl(bucketName: string, path: string, token: string) {
  const host = process.env.FIREBASE_STORAGE_EMULATOR_HOST ? `http://${process.env.FIREBASE_STORAGE_EMULATOR_HOST}` : 'https://firebasestorage.googleapis.com';
  return `${host}/v0/b/${bucketName}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
}

/** How a file is saved: its type, and the metadata it is served with (cache rules, a download token). */
export interface SaveOptions {
  contentType: string;
  metadata?: Record<string, unknown>;
}

/**
 * Saves a file. The only way the functions write to Storage (test/unit/files.test.ts checks): the path must be a
 * place in the file register (core/files.ts, built with `filePath`), so every stored file has a known owner and the
 * leftover-files tools can tell when nothing owns it any more. A path the register doesn't know is a bug: it throws
 * before anything is written.
 */
export async function saveFile(path: string, bytes: Buffer, opts: SaveOptions) {
  if (!fileAreaOf(path)) throw new Error(`saveFile: ${path} is not a place in the file register (core/files.ts)`);
  const file = bucket().file(path);
  await file.save(bytes, { resumable: false, contentType: opts.contentType, ...(opts.metadata ? { metadata: opts.metadata } : {}) });
  return file;
}
