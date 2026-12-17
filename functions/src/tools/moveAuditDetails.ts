// One-off, after the deploy that keeps audit details apart (docs/DEPLOYMENT.md, "One-off: audit details"): moves
// `before` and `after` off the audit entries written before it, into `orgs/{o}/auditDetails` (tools/auditDetails.ts).
// Run from your computer with your own Google sign-in (an owner or editor of the project):
//
//   gcloud auth application-default login
//   npm --prefix functions run migrate:audit-details -- --project stories-for-all           # dry run: counts only
//   npm --prefix functions run migrate:audit-details -- --project stories-for-all --apply   # moves them
//
// Safe to stop and run again: an entry already moved is skipped. With FIRESTORE_EMULATOR_HOST set it works on the
// emulator instead (and says so).

const args = process.argv.slice(2);
const project = args[args.indexOf('--project') + 1];
const apply = args.includes('--apply');
const unknown = args.filter((a, i) => a.startsWith('--') && !['--project', '--apply'].includes(a) && args[i - 1] !== '--project');
if (!args.includes('--project') || !project || project.startsWith('--') || unknown.length) {
  console.error('Usage: npm --prefix functions run migrate:audit-details -- --project <project id> [--apply]');
  process.exit(2);
}
// A Firebase alias (.firebaserc, e.g. stories-for-all) stands for its project ID, as in the repository's other commands.
const { readFileSync } = await import('node:fs');
const aliases = (JSON.parse(readFileSync(new URL('../../../.firebaserc', import.meta.url), 'utf8')) as { projects?: Record<string, string> }).projects ?? {};
const projectId = aliases[project] ?? project;
// The Admin SDK reads the project when it starts, so it is set before anything loads it.
process.env.GCLOUD_PROJECT = projectId;
process.env.GOOGLE_CLOUD_PROJECT = projectId;

const { moveAuditDetails } = await import('./auditDetails.js');
const { UNLISTED } = await import('../core/audit.js');

const where = process.env.FIRESTORE_EMULATOR_HOST ? `the emulator at ${process.env.FIRESTORE_EMULATOR_HOST}` : 'production';
console.log(`${apply ? 'Moving' : 'Dry run (nothing is written)'}: audit details in project ${projectId}, ${where}.`);
const counts = await moveAuditDetails({ apply, log: (line) => console.log(`  ${line}`) });
console.log(`\n${counts.orgs} organizations, ${counts.entries} entries:`);
console.log(`  ${counts.moved} ${apply ? 'moved to auditDetails' : 'to move to auditDetails'}`);
console.log(`  ${counts.cleared} with empty details (${apply ? 'the empty fields removed' : 'only the empty fields to remove'})`);
console.log(`  ${counts.done} already done`);
for (const [need, n] of Object.entries(counts.byNeed).sort()) console.log(`  details readable with ${need}${need === UNLISTED ? ' (Super Admins only)' : ''}: ${n}`);
for (const [action, n] of Object.entries(counts.unlisted).sort()) console.log(`  action no longer listed (Super Admins only): ${action} × ${n}`);
if (!apply && counts.moved + counts.cleared) console.log('\nRun again with --apply to make these changes.');
