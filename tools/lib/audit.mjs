// The verdict on `npm audit` reports, measured against tools/audit-allowlist.json. Used by tools/audit-deps.mjs
// (`npm run audit:deps`, which runs npm and prints) and tested in tools/test/tools.test.mjs with made-up reports and
// dates, so a mistake here can't quietly let an advisory through or block every deploy on an expiry date.
//
// Imported, never run: the script runs unconditionally (tools/lib/deploy.mjs says why).

/** Severities that are listed but never fail the check. Anything else, an unknown severity included, fails it. */
const MINOR = new Set(['info', 'low', 'moderate']);
/** An accepted advisory is decided again within this many days. */
export const MAX_DAYS = 90;
/** A GitHub advisory id: GHSA-xxxx-xxxx-xxxx. */
const GHSA = /GHSA-[\da-z]{4}-[\da-z]{4}-[\da-z]{4}/;

const DAY = 86_400_000;
const time = (iso) => Date.parse(`${iso}T00:00:00Z`);
/**
 * A real calendar date written YYYY-MM-DD. "2099-99-99" has the shape but no date: compared as text it would stay
 * in the future for ever, so it must not count as an expiry.
 */
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(time(s)) && new Date(time(s)).toISOString().startsWith(s);

/** The entries that accept an advisory on `today`: well formed and not expired. */
const inForce = (allow, today) =>
  (Array.isArray(allow) ? allow : []).filter((a) => a && typeof a === 'object' && isDate(a.expires) && a.expires >= today);

/** What is wrong with the allow-list itself on `today` (YYYY-MM-DD): a malformed entry, an expired one, one too far ahead. */
export function allowlistProblems(allow, today) {
  if (!Array.isArray(allow)) return ['tools/audit-allowlist.json must be a list of entries'];
  const problems = [];
  for (const a of allow) {
    if (!a || typeof a !== 'object') {
      problems.push(`tools/audit-allowlist.json: ${JSON.stringify(a)} is not an entry`);
      continue;
    }
    const where = `tools/audit-allowlist.json: ${a.id ?? '(no id)'}`;
    if (typeof a.id !== 'string' || GHSA.exec(a.id)?.[0] !== a.id) problems.push(`${where}: "id" must be the advisory's GHSA id`);
    if (!a.package) problems.push(`${where}: "package" is missing`);
    if (!String(a.reason ?? '').trim()) problems.push(`${where}: "reason" is missing (why it cannot be fixed now, and what would fix it)`);
    if (!isDate(a.expires)) problems.push(`${where}: "expires" must be a date (YYYY-MM-DD)`);
    else if (a.expires < today) problems.push(`${where} (${a.package}) was accepted until ${a.expires}: decide again (fix it, or renew it with a reason)`);
    else if ((time(a.expires) - time(today)) / DAY > MAX_DAYS) problems.push(`${where}: "expires" is more than ${MAX_DAYS} days away; accept it for ${MAX_DAYS} days at most`);
  }
  return problems;
}

/**
 * The verdict on `npm audit --json` reports (`{ where, report }` each, `where` naming the package audited) on
 * `today`. `problems` fail the check: the allow-list's own, a report this can't read, and every high or critical
 * advisory no entry in force accepts. `accepted` and `minor` are lines to show; `unused` are entries in force that
 * no report names any more (to remove).
 *
 * In a report, a vulnerable package's `via` holds the advisories themselves (objects) and the packages it is reached
 * through (names): only the advisories are counted, at their own severity, so one flaw deep in the tree counts once
 * per report, not again for every package above it.
 */
export function judgeAudit(reports, allow, today) {
  const problems = allowlistProblems(allow, today);
  const entries = inForce(allow, today);
  const accepted = new Map();
  const minor = new Set();
  for (const { where, report } of reports) {
    if (report?.auditReportVersion !== 2 || !report.vulnerabilities || typeof report.vulnerabilities !== 'object') {
      problems.push(`npm audit gave a report for the ${where} that this check can't read (expected auditReportVersion 2)`);
      continue;
    }
    for (const v of Object.values(report.vulnerabilities)) {
      for (const via of v?.via ?? []) {
        if (!via || typeof via !== 'object') continue;
        const id = GHSA.exec(via.url ?? '')?.[0] ?? `${via.name}@${via.range}`;
        const line = `${via.severity} ${via.name} ${via.range}: ${via.title} (${id}) in the ${where}`;
        if (MINOR.has(via.severity)) {
          minor.add(line);
          continue;
        }
        const ok = entries.find((a) => a.id === id);
        if (ok) accepted.set(id, `${id} (${via.name}), accepted until ${ok.expires}: ${ok.reason}`);
        else problems.push(`${line} ${via.url ?? ''}`.trim());
      }
    }
  }
  const unused = entries.filter((a) => !accepted.has(a.id)).map((a) => `${a.id} (${a.package})`);
  return { problems: [...new Set(problems)], accepted: [...accepted.values()], minor: [...minor], unused };
}
