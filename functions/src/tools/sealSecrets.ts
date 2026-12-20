// One-off, after the deploy that seals stored secrets and keys the Aadhaar index (docs/DEPLOYMENT.md, "One-off:
// sealing stored secrets"): seals the integration secrets saved before it (Razorpay, WhatsApp, courier keys) and moves
// each member's Aadhaar index entry to its keyed id (tools/sealing.ts). Run from your computer with your own Google
// sign-in (an owner or editor of the project), with the functions' own key in STORIES_SEALING_KEY:
//
//   gcloud auth application-default login
//   npx firebase functions:secrets:get STORIES_SEALING_KEY --project stories-for-all   # one version: 1, ENABLED
//   export STORIES_SEALING_KEY="$(npx firebase functions:secrets:access STORIES_SEALING_KEY@1 --project stories-for-all)"
//   npm --prefix functions run migrate:seal-secrets -- --project stories-for-all           # dry run: counts only
//   npm --prefix functions run migrate:seal-secrets -- --project stories-for-all --apply   # seals and re-keys
//
// Safe to stop and run again: what is already sealed or keyed is left alone. Before writing anything it checks the
// key against values the functions have sealed (the maintenance job's check value, platform/sealingCheck.ts, and
// settings saved since the deploy), and --apply stops if there is none to check against yet. --no-key-check skips
// that stop: only for data no function has run on (a local emulator). With FIRESTORE_EMULATOR_HOST set it works on
// the emulator instead (and says so).

const args = process.argv.slice(2);
const project = args[args.indexOf('--project') + 1];
const apply = args.includes('--apply');
const allowUncheckedKey = args.includes('--no-key-check');
const unknown = args.filter((a, i) => a.startsWith('--') && !['--project', '--apply', '--no-key-check'].includes(a) && args[i - 1] !== '--project');
if (!args.includes('--project') || !project || project.startsWith('--') || unknown.length) {
  console.error('Usage: npm --prefix functions run migrate:seal-secrets -- --project <project id> [--apply] [--no-key-check]');
  process.exit(2);
}
if (!process.env.STORIES_SEALING_KEY?.trim()) {
  console.error('Set STORIES_SEALING_KEY to the functions\' key first (docs/DEPLOYMENT.md, "One-off: sealing stored secrets").');
  process.exit(2);
}
// A Firebase alias (.firebaserc, e.g. stories-for-all) stands for its project ID, as in the repository's other commands.
const { readFileSync } = await import('node:fs');
const aliases = (JSON.parse(readFileSync(new URL('../../../.firebaserc', import.meta.url), 'utf8')) as { projects?: Record<string, string> }).projects ?? {};
const projectId = aliases[project] ?? project;
// The Admin SDK reads the project when it starts, so it is set before anything loads it.
process.env.GCLOUD_PROJECT = projectId;
process.env.GOOGLE_CLOUD_PROJECT = projectId;

const { sealStoredSecrets } = await import('./sealing.js');

const where = process.env.FIRESTORE_EMULATOR_HOST ? `the emulator at ${process.env.FIRESTORE_EMULATOR_HOST}` : 'production';
console.log(`${apply ? 'Sealing' : 'Dry run (nothing is written)'}: stored secrets and the Aadhaar index in project ${projectId}, ${where}.`);
const c = await sealStoredSecrets({ apply, allowUncheckedKey, log: (line) => console.log(`  ${line}`) });
console.log(`\n${c.orgs} organizations, ${c.branches} branches:`);
console.log(
  c.keyChecked
    ? `  the key opened all ${c.keyChecked} values the functions have sealed so far`
    : `  nothing sealed by the functions yet to check the key against${apply ? ' (--no-key-check)' : ': --apply waits for the maintenance job to seal its check value (within 15 minutes of the deploy)'}`,
);
console.log(`  ${c.sealed} secrets ${apply ? 'sealed' : 'to seal'}, ${c.alreadySealed} already sealed`);
for (const f of c.unknownFields) console.log(`  not a known secret, left as it is: ${f}`);
console.log(`${c.members} members with an Aadhaar number:`);
console.log(
  `  ${c.rekeyed} index entries ${apply ? 'written under the keyed id' : 'to write under the keyed id'}, ${c.legacyRemoved} old entries ${apply ? 'removed' : 'to remove'}, ${c.indexDone} already done`,
);
for (const m of c.conflicts) console.log(`  the index entry for this member's number names another member, left as it is: ${m}`);
if (c.strays) console.log(`  ${c.strays} index entries match no member's number on file (left as they are)`);
if (!apply && c.sealed + c.rekeyed + c.legacyRemoved) console.log('\nRun again with --apply to make these changes.');
