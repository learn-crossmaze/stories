// Leftover files (docs/ARCHITECTURE.md §5, Stored files): lists the files in the file register's places that no record
// owns any more (platform/leftovers.ts), writes them to a CSV file, and deletes them only once you type the
// confirmation. Master control → Leftover files does the same in the console; this is for a bucket too large to go
// through there, or a computer with no browser. Run from your computer with your own Google sign-in (an owner or
// editor of the project):
//
//   gcloud auth application-default login
//   npm --prefix functions run files:leftovers -- --project stories-for-all                # lists them: changes nothing
//   npm --prefix functions run files:leftovers -- --project stories-for-all --delete       # deletes, after you confirm
//   ... --bucket <name>   for a bucket other than <project id>.firebasestorage.app
//   ... --by <email>      who you are, when the Google account of your sign-in can't be found (and on the emulators)
//
// The list goes to leftover-files/ at the top of the repository (git-ignored: it names people's files). Just before
// deleting it looks again, and deletes only files that are still leftovers. The deletion is recorded in the platform's
// audit log before any file goes, with who ran it: the Google account your sign-in belongs to (asked of Google), or
// the email given with --by; with neither it refuses to delete. Files that could not be deleted are recorded in a
// second entry. Files newer than two days are left (an upload may be on its way). Deleted files cannot be brought
// back. With FIRESTORE_EMULATOR_HOST and FIREBASE_STORAGE_EMULATOR_HOST set it works on the emulators (and says so).

const args = process.argv.slice(2);
const valueOf = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const project = valueOf('--project');
const bucketName = valueOf('--bucket');
const by = valueOf('--by');
const remove = args.includes('--delete');
const valued = ['--project', '--bucket', '--by'];
const known = [...valued, '--delete'];
const unknown = args.filter((a, i) => a.startsWith('--') && !known.includes(a) && !valued.includes(args[i - 1]));
const missingValue = valued.some((f) => args.includes(f) && (!valueOf(f) || valueOf(f)!.startsWith('--')));
if (!project || missingValue || unknown.length) {
  console.error('Usage: npm --prefix functions run files:leftovers -- --project <project id> [--bucket <name>] [--delete [--by <your email>]]');
  process.exit(2);
}
// A Firebase alias (.firebaserc, e.g. stories-for-all) stands for its project ID, as in the repository's other commands.
const { mkdirSync, readFileSync, writeFileSync } = await import('node:fs');
const aliases = (JSON.parse(readFileSync(new URL('../../../.firebaserc', import.meta.url), 'utf8')) as { projects?: Record<string, string> }).projects ?? {};
const projectId = aliases[project] ?? project;
// The Admin SDK reads the project when it starts, so it is set before anything loads it.
process.env.GCLOUD_PROJECT = projectId;
process.env.GOOGLE_CLOUD_PROJECT = projectId;

const { getStorage } = await import('firebase-admin/storage');
const { applicationDefault } = await import('firebase-admin/app');
const { z } = await import('zod');
await import('../core/firebase.js');
const { recordAuditNow } = await import('../core/audit.js');
const { leftoversCsv, removeAll, scanAll, storageFiles, judge, plainReader, tally } = await import('../platform/leftovers.js');

const name = bucketName ?? `${projectId}.firebasestorage.app`;
const store = storageFiles(getStorage().bucket(name));
const where = process.env.FIRESTORE_EMULATOR_HOST
  ? `the emulators (Firestore ${process.env.FIRESTORE_EMULATOR_HOST}, Storage ${process.env.FIREBASE_STORAGE_EMULATOR_HOST ?? 'not set'})`
  : 'production';
const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

/** The Google account the credentials belong to, as Google tells it (null: it can't be found, or on the emulators). */
async function googleAccount(): Promise<string | null> {
  if (process.env.FIRESTORE_EMULATOR_HOST) return null;
  try {
    const { access_token: token } = await applicationDefault().getAccessToken();
    // The token goes in the body, never in a web address (which ends up in logs).
    const res = await fetch('https://oauth2.googleapis.com/tokeninfo', { method: 'POST', body: new URLSearchParams({ access_token: token }) });
    const info = (await res.json()) as { email?: unknown };
    return res.ok && typeof info.email === 'string' ? info.email : null;
  } catch {
    return null;
  }
}

// Who deletes is settled before anything is looked at: a deletion no audit entry can name is not made.
let operator: { email: string; checked: boolean } | null = null;
if (remove) {
  const account = await googleAccount();
  if (by !== undefined && !z.email().safeParse(by).success) {
    console.error(`--by needs an email address, not "${by}".`);
    process.exit(2);
  }
  operator = account ? { email: account, checked: true } : by ? { email: by, checked: false } : null;
  if (!operator) {
    console.error(
      'Could not tell who you are, so nothing will be deleted: the audit entry must name who deleted the files. ' +
        'Sign in with "gcloud auth application-default login", or name yourself with --by <your email>.',
    );
    process.exit(2);
  }
  console.log(`Deleting as ${operator.email}${operator.checked ? ' (your Google sign-in)' : ' (as given with --by)'}.`);
}

console.log(`Project ${projectId}, bucket ${name}, ${where}. Looking for leftover files…`);
const found = await scanAll(store, new Date(), (page) => {
  if (page.leftovers.length) console.log(`  ${page.area}: ${page.leftovers.length} leftovers on this page`);
});
const sum = tally(found.leftovers);
console.log(`\n${sum.files} leftover files (${mb(sum.bytes)}); ${found.inUse} in use, ${found.tooNew} newer than two days (left).`);
for (const [area, n] of Object.entries(sum.byArea)) console.log(`  ${area}: ${n}`);
for (const [why, n] of Object.entries(sum.byWhy)) console.log(`  ${why}: ${n}`);

const folder = new URL('../../../leftover-files/', import.meta.url);
mkdirSync(folder, { recursive: true });
const report = new URL(`${projectId}-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`, folder);
writeFileSync(report, leftoversCsv(found.leftovers));
console.log(`The full list: ${report.pathname}`);

if (!found.leftovers.length) {
  console.log('\nNothing to delete.');
  process.exit(0);
}
if (!remove) {
  console.log('\nNothing was deleted. To delete them, run again with --delete.');
  process.exit(0);
}

const phrase = `delete leftover files in ${projectId}`;
const { createInterface } = await import('node:readline/promises');
const rl = createInterface({ input: process.stdin, output: process.stdout });
const typed = await rl.question(`\nDeleted files cannot be brought back. Type "${phrase}" to delete ${sum.files} files: `);
rl.close();
if (typed.trim() !== phrase) {
  console.log('Stopped: nothing was deleted.');
  process.exit(1);
}

// Looked at again: only what is still a leftover now goes.
const still = await judge(plainReader, await store.stat(found.leftovers.map((f) => f.path)), new Date());
const shown = new Set(found.leftovers.map((f) => f.path));
const going = still.leftovers.filter((f) => shown.has(f.path));
if (!going.length) {
  console.log('\nNone of them is a leftover any more: nothing was deleted.');
  process.exit(0);
}
// Recorded first, as the console records it in the transaction before its files go: if this fails, nothing is deleted.
const ctx = { actorUid: 'tools/leftoverFiles', actorEmail: operator!.email };
const who = { operator: operator!.email, operatorChecked: operator!.checked, bucket: name };
await recordAuditNow(ctx, null, {
  action: 'files.leftovers.delete',
  entityType: 'storage',
  entityId: 'leftovers',
  after: { ...tally(going), ...who, kept: { inUse: still.inUse, tooNew: still.tooNew }, paths: going.map((f) => f.path) },
  reason: 'leftover-files script',
});
const failed = await removeAll(
  store,
  going.map((f) => f.path),
);
const failedPaths = new Set(failed.map((f) => f.path));
const gone = going.filter((f) => !failedPaths.has(f.path));
console.log(`\nDeleted ${gone.length} files (${mb(tally(gone).bytes)}).`);
if (failed.length) {
  console.log(`Could not delete ${failed.length}:\n  ${failed.map((f) => `${f.path}: ${f.error}`).join('\n  ')}`);
  // The first entry names them as deleted: this one says which stayed. Run the script again to delete them.
  await recordAuditNow(ctx, null, {
    action: 'files.leftovers.deleteFailed',
    entityType: 'storage',
    entityId: 'leftovers',
    after: { files: failed.length, ...who, failed: failed.map((f) => ({ path: f.path, error: f.error.slice(0, 300) })) },
    reason: 'leftover-files script',
  }).catch((e: unknown) => console.error(`The audit log could not record which files stayed: ${e instanceof Error ? e.message : String(e)}`));
  process.exitCode = 1;
}
