#!/usr/bin/env node
// Known vulnerabilities in what Stories ships: `npm run audit:deps` (in CI and in `npm run ci`).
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

const root = fileURLToPath(new URL('..', import.meta.url));
const SERIOUS = new Set(['high', 'critical']);
const MAX_DAYS = 90;
/** A GitHub advisory id: GHSA-xxxx-xxxx-xxxx. */
const GHSA = /GHSA-[\da-z]{4}-[\da-z]{4}-[\da-z]{4}/;
const today = new Date().toISOString().slice(0, 10);
const daysFromToday = (iso) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);

const allow = JSON.parse(readFileSync(new URL('./audit-allowlist.json', import.meta.url), 'utf8'));
const problems = [];
for (const a of allow) {
  const where = `tools/audit-allowlist.json: ${a.id ?? '(no id)'}`;
  if (GHSA.exec(a.id ?? '')?.[0] !== a.id) problems.push(`${where}: "id" must be the advisory's GHSA id`);
  if (!a.package) problems.push(`${where}: "package" is missing`);
  if (!(a.reason ?? '').trim()) problems.push(`${where}: "reason" is missing (why it cannot be fixed now, and what would fix it)`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.expires ?? '')) problems.push(`${where}: "expires" must be a date (YYYY-MM-DD)`);
  else if (a.expires < today) problems.push(`${where} (${a.package}) was accepted until ${a.expires}: decide again (fix it, or renew it with a reason)`);
  else if (daysFromToday(a.expires) > MAX_DAYS) problems.push(`${where}: "expires" is more than ${MAX_DAYS} days away; accept it for ${MAX_DAYS} days at most`);
}

const accepted = new Map();
const minor = new Set();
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
  for (const v of Object.values(report.vulnerabilities ?? {})) {
    // `via` holds the advisories themselves (objects) and the packages they reach this one through (names): only the
    // advisories are counted, once each, at their own severity.
    for (const via of v.via) {
      if (typeof via !== 'object') continue;
      const id = GHSA.exec(via.url ?? '')?.[0] ?? `${via.name}@${via.range}`;
      const line = `${via.severity} ${via.name} ${via.range}: ${via.title} (${id}) in the ${where}`;
      if (!SERIOUS.has(via.severity)) {
        minor.add(line);
        continue;
      }
      const ok = allow.find((a) => a.id === id && a.expires >= today);
      if (ok) accepted.set(id, `${id} (${via.name}), accepted until ${ok.expires}: ${ok.reason}`);
      else problems.push(`${line} ${via.url ?? ''}`.trim());
    }
  }
}

for (const a of allow) if (a.expires >= today && !accepted.has(a.id)) console.log(`no longer reported: ${a.id} (${a.package}); remove it from tools/audit-allowlist.json`);
for (const line of minor) console.log(`not blocking  ${line}`);
for (const line of accepted.values()) console.log(`accepted      ${line}`);
if (problems.length) {
  console.error(`\nHigh or critical vulnerabilities, or allow-list entries, to deal with:\n- ${[...new Set(problems)].join('\n- ')}`);
  process.exit(1);
}
console.log('No high or critical vulnerability outside the accepted list.');
