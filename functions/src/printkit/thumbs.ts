// The preview pictures of the print & brand kit (docs/PRINT_KIT.md §2, D160): the first page of each version's print
// file, drawn after the version is kept (its command's after-step), at most 640 px on its longer side, as a WebP kept
// beside the file (file register `printKitThumb`). Its record is the file's upload slot; the item and the version
// carry a copy, so the gallery reads it with the item. Read by an address with a token, given only with the items the
// caller may see: a preview is not the file itself, which needs a pass (storage.rules).
//
// PDFs are drawn by PDF.js (Mozilla's pdfjs-dist, Apache-2.0) onto @napi-rs/canvas (MIT, a prebuilt Skia binary with
// no system libraries to install); both are loaded here, on first use, never when the functions start
// (tools/check-functions-package.mjs). A PNG or JPEG print file is made smaller the same way.
//
// Drawn inside `api`, which serves other calls at the same time, so a preview must never take the instance's memory:
// a picture is decoded whole, so one larger than MAX_THUMB_PIXELS (read from its header first) gets no preview; PDF.js
// skips pictures inside a PDF above the same size; one preview is drawn at a time per instance; and a file whose
// drawing ended the instance (counted on its slot before each try) is given up after MAX_THUMB_TRIES. PDFs come from
// staff of any branch: PDF.js 6 compiles nothing from a file into code (its `eval` font and function paths, behind
// CVE-2024-4367, are gone along with the `isEvalSupported` option; check this when upgrading it), and XFA forms are
// left off.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';

import { filePath } from '../core/files.js';
import { db } from '../core/firebase.js';
import { RetryLater } from '../core/retry.js';
import { saveFile } from '../core/storage.js';
import { itemsCol, type Kit, type KitFile, slotsCol, type Thumb, versionsCol } from './model.js';

/** The longer side of a preview, in pixels. */
export const THUMB_SIDE = 640;
/**
 * The largest picture decoded for a preview, in pixels (about 100 MB once decoded): an A3 page at 300 dpi is 17.4
 * million. A larger print file, or a picture in a PDF, is left without one.
 */
export const MAX_THUMB_PIXELS = 25_000_000;
/** Tries at drawing one file's preview: a try that never finished (the instance ended) counts. */
export const MAX_THUMB_TRIES = 2;

/** A file that won't be drawn: the preview is given up, not tried again. */
export class CannotDraw extends Error {}

/**
 * A PNG's or JPEG's size in pixels, from its header (nothing decoded); null when the header can't be read. A JPEG's
 * size is in its first frame header (SOF0–SOF15 but DHT, JPG and DAC), after any number of other segments.
 */
export function imageSize(bytes: Uint8Array, contentType: string): { width: number; height: number } | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (contentType === 'image/png') {
    if (b.length < 24 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (contentType !== 'image/jpeg' || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    // Fill bytes before a marker.
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    // Markers with no length: restart markers, start of image, TEM.
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 > b.length) return null;
      return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    }
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

/** One preview at a time in an instance: the next waits for the one being drawn. */
let drawing: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = drawing.then(work, work);
  drawing = run.catch(() => undefined);
  return run;
}

export interface Drawn {
  bytes: Buffer;
  width: number;
  height: number;
}

const require = createRequire(import.meta.url);

/** PDF.js's own files: standard fonts (for PDFs that use them without carrying them), character maps, decoders. */
const pdfjsDir = (sub: string) => `${join(dirname(require.resolve('pdfjs-dist/package.json')), sub)}/`;

/**
 * A file's first page (a PDF) or the picture itself (PNG, JPEG), drawn on white at most THUMB_SIDE px, as WebP.
 * Pure (bytes in, bytes out) so it is tested without Storage. Throws on a file that can't be drawn: CannotDraw for a
 * picture too large to decode (before anything is decoded).
 */
export function drawThumb(bytes: Uint8Array, contentType: string): Promise<Drawn> {
  if (contentType !== 'application/pdf') {
    const size = imageSize(bytes, contentType);
    if (!size) return Promise.reject(new CannotDraw('the picture’s size could not be read from its header'));
    if (size.width * size.height > MAX_THUMB_PIXELS) return Promise.reject(new CannotDraw(`the picture is ${size.width} × ${size.height} px, too large for a preview`));
  }
  return oneAtATime(() => draw(bytes, contentType));
}

async function draw(bytes: Uint8Array, contentType: string): Promise<Drawn> {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  if (contentType === 'application/pdf') {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    // A copy: PDF.js takes over (detaches) the buffer it is given.
    const task = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      standardFontDataUrl: pdfjsDir('standard_fonts'),
      cMapUrl: pdfjsDir('cmaps'),
      wasmUrl: pdfjsDir('wasm'),
      iccUrl: pdfjsDir('iccs'),
      disableFontFace: true,
      enableXfa: false,
      maxImageSize: MAX_THUMB_PIXELS,
      canvasMaxAreaInBytes: MAX_THUMB_PIXELS * 4,
      verbosity: 0,
    });
    try {
      const doc = await task.promise;
      const page = await doc.getPage(1);
      const whole = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: THUMB_SIDE / Math.max(whole.width, whole.height) });
      const canvas = createCanvas(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height)));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // PDF.js names the browser's canvas types; @napi-rs/canvas draws the same calls.
      await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport }).promise;
      return { bytes: await canvas.encode('webp', 80), width: canvas.width, height: canvas.height };
    } finally {
      await task.destroy();
    }
  }
  const image = await loadImage(Buffer.from(bytes));
  const scale = Math.min(1, THUMB_SIDE / Math.max(image.width, image.height));
  const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { bytes: await canvas.encode('webp', 80), width: canvas.width, height: canvas.height };
}

/** What a version's after-step needs to make its preview: where the item is, and its print file. */
export interface ThumbJob {
  kit: Kit;
  orgId: string;
  itemId: string;
  versionId: string;
  file: KitFile;
}

/** Puts a preview on the version and, while it is the current one, on the item. */
async function attach(job: ThumbJob, thumb: Thumb) {
  const itemRef = itemsCol(job.kit, job.orgId).doc(job.itemId);
  const versionRef = versionsCol(job.kit, job.orgId, job.itemId).doc(job.versionId);
  await db.runTransaction(async (tx) => {
    const [item, version] = await Promise.all([tx.get(itemRef), tx.get(versionRef)]);
    if (version.exists) tx.update(versionRef, { thumb });
    if (item.exists && item.get('current.versionId') === job.versionId) tx.update(itemRef, { 'current.thumb': thumb });
  });
}

/**
 * Makes a version's preview once (the after-step may run again: a preview already made is only attached again). A
 * file that can't be drawn is marked so and left without one, as is one whose drawing never finished MAX_THUMB_TRIES
 * times; Storage not answering is tried again later.
 */
export async function keepThumb(job: ThumbJob): Promise<void> {
  const slotRef = slotsCol().doc(job.file.slotId);
  const slot = await slotRef.get();
  const made = slot.get('thumb') as Thumb | undefined;
  if (made) return attach(job, made);
  if (slot.get('thumbFailed')) return;
  if (((slot.get('thumbTries') as number | undefined) ?? 0) >= MAX_THUMB_TRIES) {
    logger.warn('printkit: a print file’s preview was given up (its drawing never finished)', { itemId: job.itemId, versionId: job.versionId });
    await slotRef.update({ thumbFailed: true });
    return;
  }
  let bytes: Buffer;
  try {
    [bytes] = await getStorage().bucket(job.file.bucket).file(job.file.path).download();
  } catch (e) {
    throw new RetryLater(`printkit: the print file of ${job.itemId} could not be read for its preview (${e instanceof Error ? e.message : String(e)})`);
  }
  // Counted before drawing: a try that ends the instance never reaches the catch below.
  await slotRef.update({ thumbTries: FieldValue.increment(1) });
  let drawn: Drawn;
  try {
    drawn = await drawThumb(bytes, job.file.contentType);
  } catch (e) {
    logger.warn('printkit: a print file could not be drawn for its preview', { itemId: job.itemId, versionId: job.versionId, error: e instanceof Error ? e.message : String(e) });
    await slotRef.update({ thumbFailed: true });
    return;
  }
  const token = randomUUID();
  const path = filePath('printKitThumb', { slotId: job.file.slotId, file: 'preview.webp' });
  let saved;
  try {
    saved = await saveFile(path, drawn.bytes, { contentType: 'image/webp', metadata: { cacheControl: 'private, max-age=86400', metadata: { firebaseStorageDownloadTokens: token } } });
  } catch (e) {
    throw new RetryLater(`printkit: the preview of ${job.itemId} could not be saved (${e instanceof Error ? e.message : String(e)})`);
  }
  const thumb: Thumb = { path, bucket: saved.bucket.name, token, width: drawn.width, height: drawn.height };
  await slotRef.update({ thumb, thumbAt: FieldValue.serverTimestamp() });
  await attach(job, thumb);
}
