import type { Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { bucket } from '../catalogue/covers.js';
import { type AfterContext, type CallContext, type CommandContext, command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { saveFile } from '../core/storage.js';

/** A file in the default bucket. */
export type StoredFile = ReturnType<ReturnType<typeof bucket>['file']>;

/** What `stage` produced, and how to undo it if the command does not commit. */
export interface Staged<P> {
  value: P;
  discard: () => Promise<void>;
}

/**
 * A command (core/callable.ts) with slow side effects, such as generating a PDF
 * or uploading a file to Storage, that must not run inside its transaction
 * (a transaction body runs again on contention, and a failed one would leave
 * the file behind). `stage` is the command's `prepare` step: it runs once per
 * call, outside any transaction, must check permissions first (read-only; the
 * pipeline refuses a stage that decided nothing) and puts the file at its
 * final, unguessable path. The handler then runs in the
 * command's transaction with the staged value and must re-check everything it
 * relies on. If the transaction does not commit (or the call turns out to be a
 * replay), the staged work is discarded; once it committed it never is.
 */
export function stagedCommand<S extends z.ZodObject, R, P>(
  name: string,
  schema: S,
  stage: (ctx: CallContext<z.infer<S>>) => Promise<Staged<P>>,
  handler: (ctx: CommandContext<z.infer<S>>, tx: Transaction, staged: P) => Promise<R>,
  after?: (result: R, ctx: AfterContext<z.infer<S>>) => Promise<void>,
) {
  return command<S, R, Staged<P>>(name, schema, (ctx, tx) => handler(ctx, tx, ctx.prepared!.value), after ?? null, {
    prepare: stage,
    discard: (staged) => staged.discard(),
  });
}

/**
 * Saves a new file at `path` (default: private, never cached), refusing to
 * replace a file already there. Stage files under a fresh random name, at a
 * place in the file register (`filePath`, core/files.ts).
 */
export async function storeNew(path: string, bytes: Buffer, contentType: string, metadata: Record<string, unknown> = { cacheControl: 'private, no-store' }): Promise<StoredFile> {
  const [exists] = await bucket().file(path).exists();
  if (exists) throw errors.conflict('RETRY', 'Something went wrong on our side. Please try again.');
  return saveFile(path, bytes, { contentType, metadata });
}

export async function deleteFile(file: StoredFile): Promise<void> {
  await file.delete({ ignoreNotFound: true });
}
