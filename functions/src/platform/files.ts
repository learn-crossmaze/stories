import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { FILE_AREA_KEYS } from '../core/files.js';
import { RetryLater } from '../core/retry.js';
import { judge, removeAll, scanPage, storageFiles, type StoredFile, tally, transactionReader } from './leftovers.js';

// Master control → Leftover files (Super Admins; docs/ARCHITECTURE.md §5, Stored files): the files in the file
// register's places that no record owns any more (platform/leftovers.ts). The page lists them a page of one area at a
// time (`platform-leftoverFiles`, which changes nothing), offers them as a CSV, and deletes the ones the Super Admin
// confirms (`platform-deleteLeftoverFiles`): each is looked at again in the delete's transaction, and only those still
// owned by nothing go, after the commit. tools/leftoverFiles.ts does the same from a computer.

/** A file's path as the listing gave it: the register's characters only, no folder of `.` or `..`. */
const storedPath = z
  .string()
  .regex(/^[\w./-]{3,400}$/, 'must be a stored file’s path')
  .refine((p) => !p.split('/').some((part) => part === '' || part === '.' || part === '..'), 'must be a stored file’s path');

/** At most this many files are deleted in one call (one transaction reads each one's owner). */
export const DELETE_BATCH = 300;

export const leftoverFiles = query(
  'platform-leftoverFiles',
  z.strictObject({ area: z.enum(FILE_AREA_KEYS), pageToken: z.string().min(1).max(2000).nullable().default(null) }),
  async ({ actor, input }) => {
    actor.requireSuperAdmin();
    // Storage is asked only once the check is made (a query's answer can be withheld, not its calls undone).
    actor.assertDecided();
    return scanPage(storageFiles(), input.area, input.pageToken);
  },
);

const deleteInput = z.strictObject({
  paths: z
    .array(storedPath)
    .min(1)
    .max(DELETE_BATCH)
    .refine((p) => new Set(p).size === p.length, 'lists a file twice'),
});

/** What a delete did: the files that go after the commit, and why the others stayed. */
export interface LeftoversDeleted {
  deleted: string[];
  bytes: number;
  kept: { inUse: number; tooNew: number; outside: number; missing: number };
}

export const deleteLeftoverFiles = command<typeof deleteInput, LeftoversDeleted, StoredFile[]>(
  'platform-deleteLeftoverFiles',
  deleteInput,
  async ({ actor, input, requestId, prepared }, tx) => {
    actor.requireSuperAdmin();
    const found = prepared ?? [];
    // Looked at again now, in the transaction: a record that took a file meanwhile keeps it.
    const verdicts = await judge(transactionReader(tx), found, new Date());
    const going = verdicts.leftovers;
    const kept = { inUse: verdicts.inUse, tooNew: verdicts.tooNew, outside: verdicts.outside, missing: input.paths.length - found.length };
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
      action: 'files.leftovers.delete',
      entityType: 'storage',
      entityId: 'leftovers',
      after: { ...tally(going), kept, paths: going.map((f) => f.path) },
    });
    return { deleted: going.map((f) => f.path), bytes: tally(going).bytes, kept };
  },
  // After the commit (D24): deleting a file already gone is no error, so running this again changes nothing.
  async ({ deleted }) => {
    const failed = await removeAll(storageFiles(), deleted);
    if (failed.length) throw new RetryLater(`${failed.length} leftover files could not be deleted yet: ${failed[0].error}`);
  },
  {
    // Which of the files exist, and when each was stored: a call to Storage, so before the transaction.
    prepare: async ({ actor, input }) => {
      actor.requireSuperAdmin();
      return storageFiles().stat(input.paths);
    },
  },
);
