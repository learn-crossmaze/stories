// One-off, for the move from storiesforall.in to storymaze.in (D92; docs/DEPLOYMENT.md, "One-off: moving staff to a
// new email domain"): staff who sign in with name@<from> keep their account, roles and employee record under
// name@<to> (tools/staffEmails.ts says what it changes). Run from your computer with your own Google sign-in (an
// owner or editor of the project), after the new mailboxes exist and before anyone signs in with one:
//
//   gcloud auth application-default login
//   npm --prefix functions run migrate:staff-emails -- --project stories-for-all --from storiesforall.in --to storymaze.in           # dry run
//   npm --prefix functions run migrate:staff-emails -- --project stories-for-all --from storiesforall.in --to storymaze.in --apply   # moves them
//   ... --map old@storiesforall.in=new@storymaze.in   (repeat it) for someone whose new mailbox has another name
//   ... --by <email>   who you are, when the Google account of your sign-in can't be found (and on the emulators)
//
// The dry run writes nothing and prints what would change. Safe to stop and run again: an account already moved is
// no longer on the old domain, and one stopped half-way is finished. Every move is recorded in the platform's audit
// log (and in each organization whose records change) with who ran it; with no one to name, --apply refuses. With
// FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST set it works on the emulators instead (and says so).

const args = process.argv.slice(2);
const valued = ['--project', '--from', '--to', '--map', '--by'];
const valueOf = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const project = valueOf('--project');
const by = valueOf('--by');
const apply = args.includes('--apply');
const maps = args.flatMap((a, i) => (a === '--map' ? [args[i + 1] ?? ''] : []));
const unknown = args.filter((a, i) => !valued.includes(args[i - 1]) && ![...valued, '--apply'].includes(a));
const missingValue = args.some((a, i) => valued.includes(a) && (!args[i + 1] || args[i + 1].startsWith('--')));
const usage = () => {
  console.error(
    'Usage: npm --prefix functions run migrate:staff-emails -- --project <alias or project id> --from <old domain> --to <new domain> [--map old@<old domain>=new@<new domain> ...] [--apply [--by <your email>]]',
  );
  process.exit(2);
};
if (!project || !valueOf('--from') || !valueOf('--to') || missingValue || unknown.length) usage();

const { z } = await import('zod');
// Firebase-free: nothing that starts the Admin SDK loads before the project is set below.
const { parseDomain, parseMap } = await import('./staffEmailArgs.js');
const from = parseDomain(valueOf('--from')!);
const to = parseDomain(valueOf('--to')!);
if (!from || !to || from === to) {
  console.error('--from and --to must be two different domains, such as storiesforall.in and storymaze.in.');
  process.exit(2);
}
const { map, errors } = parseMap(maps, from, to);
if (errors.length) {
  for (const e of errors) console.error(e);
  process.exit(2);
}
if (by !== undefined && !z.email().safeParse(by).success) {
  console.error(`--by needs an email address, not "${by}".`);
  process.exit(2);
}

// A Firebase alias (.firebaserc, e.g. stories-for-all) stands for its project ID, as in the repository's other commands.
const { readFileSync } = await import('node:fs');
const aliases = (JSON.parse(readFileSync(new URL('../../../.firebaserc', import.meta.url), 'utf8')) as { projects?: Record<string, string> }).projects ?? {};
const projectId = aliases[project!] ?? project!;
// The Admin SDK reads the project when it starts, so it is set before anything loads it.
process.env.GCLOUD_PROJECT = projectId;
process.env.GOOGLE_CLOUD_PROJECT = projectId;

const { randomUUID } = await import('node:crypto');
const { googleAccount } = await import('./operator.js');
const { moveStaffEmails } = await import('./staffEmails.js');

const emulators = !!process.env.FIRESTORE_EMULATOR_HOST;
if (emulators !== !!process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  console.error('Set both FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST (the emulators), or neither (production).');
  process.exit(2);
}
const where = emulators ? `the emulators (Firestore ${process.env.FIRESTORE_EMULATOR_HOST}, Auth ${process.env.FIREBASE_AUTH_EMULATOR_HOST})` : 'production';

// Who moves is settled before anything is read: a change no audit entry can name is not made.
let operator: string | null = null;
if (apply) {
  const account = await googleAccount();
  operator = account ?? by ?? null;
  if (!operator) {
    console.error(
      'Could not tell who you are, so nothing will be changed: the audit entries must name who ran it. ' +
        'Sign in with "gcloud auth application-default login", or name yourself with --by <your email>.',
    );
    process.exit(2);
  }
  console.log(`Running as ${operator}${account ? ' (your Google sign-in)' : ' (as given with --by)'}.`);
}

console.log(`${apply ? 'Moving' : 'Dry run (nothing is written)'}: staff on @${from} to @${to}, project ${projectId}, ${where}.`);
for (const [old, next] of map) console.log(`  given: ${old} → ${next}`);
const r = await moveStaffEmails({ from, to, map, apply, operator, runId: randomUUID(), log: (line) => console.log(`  ${line}`) });

const did = (done: string, todo: string) => (apply ? done : todo);
console.log(`\n${r.accounts} sign-in accounts on @${from}:`);
console.log(`  ${r.moved.length} ${did('moved', 'to move')}`);
for (const s of r.skipped) console.log(`  left as it is: ${s.email} (→ ${s.to}): ${s.why}`);
for (const f of r.failed) console.log(`  FAILED, run again: ${f.email}: ${f.why}`);
for (const a of r.afterSteps) console.log(`  moved, but: ${a.email}: ${a.why}`);
for (const c of r.copiesLeft) {
  const fix = c.signIn?.endsWith(`@${to}`)
    ? `if that is their new address, run again with --map ${c.copy}=${c.signIn}`
    : `set its email back to ${c.copy} in the Firebase console (Authentication), then run again`;
  console.log(`  left as it is: uid ${c.uid} signs in as ${c.signIn ?? '(no email)'} but its roles or records still say ${c.copy}: ${fix}`);
}
const onlyZoho = r.moved.filter((m) => m.onlyZoho);
if (onlyZoho.length) {
  console.log(
    '  These signed in only with Zoho Mail. Each sets a password with "Forgot password?" on the sign-in page (the email goes to the new mailbox), then presses Continue with Zoho Mail and signs in with that password when asked: the new mailbox is then linked.',
  );
  for (const m of onlyZoho) console.log(`    ${m.to}`);
}
console.log(`${r.invites.length + r.invitesSkipped.length} invitations waiting for an @${from} address:`);
console.log(`  ${r.invites.length} ${did('moved', 'to move')}${r.invites.length ? `: ${did('press', 'after --apply, press')} Resend on each, the old link went to the old mailbox` : ''}`);
for (const i of r.invites) console.log(`    ${i.orgName || '(new franchise owner)'}: ${i.to} (invitation ${i.inviteId})`);
for (const s of r.invitesSkipped) console.log(`  left as it is: invitation ${s.inviteId} for ${s.email} (→ ${s.to}): ${s.why}`);
if (r.employeesLeft.length) {
  console.log(`${r.employeesLeft.length} employee records keep an @${from} address (no sign-in of theirs moves): change it in People if it should:`);
  for (const p of r.employeesLeft) console.log(`  ${p}`);
}
if (r.members.length) {
  console.log(`${r.members.length} library members have an @${from} address: theirs to change, left as they are:`);
  for (const m of r.members) console.log(`  ${m}`);
}
for (const old of r.unusedMap) console.log(`--map ${old}: no account or waiting invitation has this address.`);
if (!apply && r.moved.length + r.invites.length) console.log('\nRun again with --apply to make these changes.');
if (r.failed.length) process.exitCode = 1;
