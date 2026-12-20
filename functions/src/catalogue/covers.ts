import { randomUUID } from 'node:crypto';

import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { query, requestIdSchema } from '../core/callable.js';
import { AppError, errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import type { Actor } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { filePath } from '../core/files.js';
import { bucket, downloadUrl, IMAGE_TYPES, saveFile } from '../core/storage.js';

/** Largest cover accepted; the console shrinks photos to ~100 KB before sending. */
export const MAX_COVER_BYTES = 1_500_000;

// Shared with HR photos, site images and organization logos, so they live in the core (core/storage.ts); still
// exported here for the modules that import them from the catalogue.
export { bucket, downloadUrl, IMAGE_TYPES };

/** Public catalogues whose cover images staff may import by URL (no other hosts: no fetching arbitrary addresses). */
const COVER_HOSTS = new Set(['books.google.com', 'books.googleusercontent.com', 'covers.openlibrary.org']);
/** Open Library serves its covers from the Internet Archive: a redirect may go there, and nowhere else new. */
const allowedHop = (url: URL, first: boolean) => url.protocol === 'https:' && (COVER_HOSTS.has(url.hostname) || (!first && (url.hostname === 'archive.org' || url.hostname.endsWith('.archive.org'))));
const MAX_REDIRECTS = 3;

const unavailable = () => errors.conflict('COVER_UNAVAILABLE', "The cover couldn't be downloaded. Add it from a photo instead.");

/**
 * Downloads a cover. Redirects are followed by hand so every hop's host is checked (a catalogue redirecting to an
 * internal address must not be fetched), and the body is read as it arrives and abandoned past the size limit.
 */
export async function download(url: string): Promise<Buffer> {
  let at = new URL(url);
  if (!allowedHop(at, true)) throw errors.invalid('Covers can only be imported from Google Books or Open Library.');
  const signal = AbortSignal.timeout(8000);
  let res: Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    try {
      res = await fetch(at, { signal, redirect: 'manual' });
    } catch {
      throw unavailable();
    }
    if (res.status < 300 || res.status >= 400) break;
    const next = res.headers.get('location');
    await res.body?.cancel().catch(() => undefined);
    if (!next) throw unavailable();
    at = new URL(next, at);
    if (!allowedHop(at, false) || hop === MAX_REDIRECTS) throw unavailable();
  }
  if (!res?.ok || !res.body) throw unavailable();
  if (Number(res.headers.get('content-length') ?? 0) > MAX_COVER_BYTES) {
    await res.body.cancel().catch(() => undefined);
    throw errors.invalid('The cover image is too large (1.5 MB at most).');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_COVER_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw errors.invalid('The cover image is too large (1.5 MB at most).');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw unavailable();
  }
  const bytes = Buffer.concat(chunks);
  // Tiny images are "no cover" placeholders.
  if (bytes.length < 2000) throw errors.conflict('COVER_UNAVAILABLE', 'This book has no usable cover image online.');
  return bytes;
}

/**
 * Who may do what with a cover: book creators (e.g. branch managers) may add
 * a missing cover; changing or removing one is for catalogue editors.
 */
async function checkCoverRights(actor: Actor, tx: Transaction, previousPath: string | null, removing: boolean) {
  const editor = await actor.canCatalog('books.edit', tx);
  if (!editor) await actor.requireCatalog('books.create', tx);
  if (!editor && (previousPath || removing)) throw errors.forbidden('Only head office can change or remove a cover.');
}

/**
 * Sets (image: base64 JPEG/PNG/WebP) or removes (image: null) a title's cover.
 *
 * Storage can't take part in a Firestore transaction (which may also run more
 * than once), so the image is downloaded and uploaded first, once, to its
 * final path covers/{bookId}/{requestId}.{ext}; then a short transaction
 * re-checks the rights and the book and points it at the new file. If that
 * transaction fails, the uploaded file is deleted; once it commits, the
 * previous file is. A retried request finds its own file already set and
 * returns it (naturally idempotent, keyed by the requestId in the path).
 */
export const setCover = query(
  'books-setCover',
  z.strictObject({
    bookId: id,
    image: z
      .string()
      .max(Math.ceil((MAX_COVER_BYTES * 4) / 3) + 4)
      .nullable()
      .default(null),
    /** Instead of `image`: a cover from a book-details search (Google Books / Open Library only). */
    imageUrl: z
      .url({ protocol: /^https$/ })
      .max(500)
      .optional(),
    requestId: requestIdSchema,
  }),
  async ({ actor, input }) => {
    const ref = db.doc(`books/${input.bookId}`);
    const removing = input.image === null && !input.imageUrl;
    // Read and check before downloading or uploading anything.
    const current = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw errors.notFound('Book');
      await checkCoverRights(actor, tx, (snap.get('coverPath') as string | undefined) ?? null, removing);
      return snap;
    });
    actor.assertDecided();
    const currentPath = (current.get('coverPath') as string | undefined) ?? null;
    if (currentPath?.startsWith(`covers/${input.bookId}/${input.requestId}.`)) {
      return { bookId: input.bookId, coverUrl: current.get('coverUrl') as string }; // this request already set it
    }
    if (removing && !currentPath) return { bookId: input.bookId, coverUrl: null };

    let cover: { coverUrl: string; coverPath: string } | null = null;
    if (!removing) {
      const bytes = input.imageUrl ? await download(input.imageUrl) : Buffer.from(input.image!, 'base64');
      const kind = IMAGE_TYPES.find((t) => t.matches(bytes));
      if (!kind) throw errors.invalid('The cover must be a JPEG, PNG or WebP image.');
      if (bytes.length > MAX_COVER_BYTES) throw errors.invalid('The cover image is too large (1.5 MB at most).');
      const path = filePath('cover', { bookId: input.bookId, file: `${input.requestId}.${kind.ext}` });
      const token = randomUUID();
      const file = await saveFile(path, bytes, {
        contentType: kind.type,
        metadata: { cacheControl: 'public, max-age=31536000, immutable', metadata: { firebaseStorageDownloadTokens: token } },
      });
      cover = { coverUrl: downloadUrl(file.bucket.name, path, token), coverPath: path };
    }

    let previousPath: string | null;
    try {
      previousPath = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw errors.notFound('Book');
        const previous = (snap.get('coverPath') as string | undefined) ?? null;
        await checkCoverRights(actor, tx, previous, removing);
        tx.update(ref, { coverUrl: cover?.coverUrl ?? null, coverPath: cover?.coverPath ?? null, updatedAt: FieldValue.serverTimestamp() });
        recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId: input.requestId }, null, {
          action: cover ? 'book.cover.set' : 'book.cover.remove',
          entityType: 'book',
          entityId: input.bookId,
          before: { coverPath: previous },
          after: { coverPath: cover?.coverPath ?? null },
        });
        return previous;
      });
    } catch (e) {
      // Not saved: remove the file just uploaded (unless a retry of this request saved it meanwhile).
      if (cover) {
        const now = await ref.get().catch(() => null);
        if (now?.get('coverPath') !== cover.coverPath)
          await bucket()
            .file(cover.coverPath)
            .delete({ ignoreNotFound: true })
            .catch(() => undefined);
      }
      throw e;
    }
    // Best effort: an orphaned old image is harmless; a failed delete must not fail the call.
    if (previousPath && previousPath !== cover?.coverPath)
      await bucket()
        .file(previousPath)
        .delete({ ignoreNotFound: true })
        .catch(() => undefined);
    return { bookId: input.bookId, coverUrl: cover?.coverUrl ?? null };
  },
);
