#!/usr/bin/env node
// Known vulnerabilities in what StoryMaze ships: `npm run audit:deps` (in CI and in `npm run ci`).
//
// Runs `npm audit` on the production dependencies of the root workspace (the staff app, the member area and the
// public website) and of the Cloud Functions package, and fails on any high or critical advisory that is not in
// tools/audit-allowlist.json. An entry there is a decision with a reason and an end date: once the date passes the
// check fails again, so the decision is taken again instead of forgotten. Entries may run 90 days at most.
//
// Fix with `npm audit fix` (and `npm --prefix functions audit fix`) when that is not a major upgrade; otherwise
// decide, and record the decision in the allow-list. Moderate and low advisories are listed, never fatal.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { judgeAudit } from './lib/audit.mjs';

// Runs unconditionally; what passes and what fails is decided in tools/lib/audit.mjs, which the tools' tests cover.
const root = fileURLToPath(new URL('..', import.meta.url));
const today = new Date().toISOString().slice(0, 10);
const allow = JSON.parse(readFileSync(new URL('./audit-allowlist.json', import.meta.url), 'utf8'));

const reports = [];
for (const [where, cwd] of [
  ['root workspace', root],
  ['functions', `${root}functions`],
]) {
  const r = spawnSync('npm', ['audit', '--omit=dev', '--json'], { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
  let report;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    console.error(`npm audit gave no report for the ${where}:\n${r.stderr || r.stdout}`);
    process.exit(1);
  }
  if (report.error) {
    console.error(`npm audit failed for the ${where}: ${report.error.summary ?? JSON.stringify(report.error)}`);
    process.exit(1);
  }
  reports.push({ where, report });
}

const { problems, accepted, minor, unused } = judgeAudit(reports, allow, today);
for (const entry of unused) console.log(`no longer reported: ${entry}; remove it from tools/audit-allowlist.json`);
for (const line of minor) console.log(`not blocking  ${line}`);
for (const line of accepted) console.log(`accepted      ${line}`);
if (problems.length) {
  console.error(`\nHigh or critical vulnerabilities, or allow-list entries, to deal with:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('No high or critical vulnerability outside the accepted list.');
