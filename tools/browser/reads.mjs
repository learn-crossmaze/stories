// `npm run reads` (docs/TESTING.md, "Browser checks"): how many Firestore documents the main pages read when they
// load, as each person who uses them, in a real browser on the demo data. A page's reads are its browser's (what its
// Firestore listens and counts receive, taken from the network) and its server calls' (each action's own count, from
// the functions' performance log lines, core/perf.ts). Prints a table and fails when a page reads more than its
// budget in tools/browser/read-budgets.json, set from a day's numbers with room to spare. Each page is measured in a
// fresh window once the server's short read cache (core/readCache.ts, 5 seconds) has emptied, so a page's count is
// what it reads cold, whatever page came before it.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { aggregationReads, budgetOf, budgetProblems, ListenReads, table } from '../lib/browser.mjs';
import { findDocs, launch, OUT, root, settle, windowFor } from './kit.mjs';
import { CORP } from './pages.mjs';

const BUDGETS = 'tools/browser/read-budgets.json';
/** How long a page must be quiet (nothing loading, no request) before its reads are counted. */
const QUIET_MS = 1500;
/** Longer than an instance remembers a document it was asked for (functions/src/core/readCache.ts). */
const CACHE_MS = 5500;

/** The main pages, each as the person who uses it most. `:member` is a demo member's own page. */
const PAGES = [
  ['librarian', '/'],
  ['librarian', '/ops/desk'],
  ['librarian', '/ops/members'],
  ['librarian', '/ops/members/:member'],
  ['librarian', '/ops/books'],
  ['librarian', '/ops/inventory'],
  ['librarian', '/ops/reservations'],
  ['librarian', '/ops/deliveries'],
  ['owner', '/'],
  ['owner', '/admin/branch-report'],
  ['hr', '/admin/people'],
  ['hr', '/admin/attendance'],
  ['hr', '/admin/leave'],
  ['hr', '/admin/payroll'],
  ['finance', '/admin/payroll'],
  ['employee', '/me'],
  ['employee', '/me/attendance'],
  ['employee', '/me/leave'],
  ['member', '/account'],
  ['member', '/account/explore'],
  ['member', '/account/my-books'],
  ['member', '/account/membership'],
  ['visitor', '/'],
  ['visitor', '/books'],
  ['visitor', '/branches'],
];

/** The actions' read counts as the functions log them (core/perf.ts), from the Logging emulator's stream. */
async function serverLog(s) {
  if (!s.logging) throw new Error('The Logging emulator is not running: start the checks with tools/browser.mjs.');
  const entries = [];
  const ws = new WebSocket(`ws://${s.logging}/`);
  ws.onmessage = (m) => {
    let entry;
    try {
      entry = JSON.parse(String(m.data));
    } catch {
      return;
    }
    const user = entry?.data?.user;
    if (user?.perf === true && typeof user.reads === 'number') entries.push({ at: Number(entry.timestamp), call: user.call, reads: user.reads });
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`could not follow the Logging emulator at ${s.logging}`));
  });
  return { entries, close: () => ws.close() };
}

/**
 * Follows what a window's Firestore receives: the Listen channel's answers (documents and empty results; the SDK's
 * getDoc and getDocs listen too) and counts (runAggregationQuery).
 */
async function browserReads(w) {
  const listen = new ListenReads();
  let counts = 0;
  const cdp = await w.context.newCDPSession(w.page);
  await cdp.send('Network.enable');
  const streams = new Set();
  const gets = new Set();
  cdp.on('Network.requestWillBeSent', (e) => {
    if (e.request.method === 'GET' && e.request.url.includes('/Listen/channel')) gets.add(e.requestId);
  });
  cdp.on('Network.responseReceived', (e) => {
    if (!gets.has(e.requestId)) return;
    streams.add(e.requestId);
    // The long-lived answer arrives in pieces: ask for them as they come (Network.dataReceived carries them).
    cdp
      .send('Network.streamResourceContent', { requestId: e.requestId })
      .then((r) => listen.push(Buffer.from(r.bufferedData, 'base64').toString('utf8')))
      .catch(() => undefined);
  });
  cdp.on('Network.dataReceived', (e) => {
    if (streams.has(e.requestId) && e.data) listen.push(Buffer.from(e.data, 'base64').toString('utf8'));
  });
  const pending = [];
  w.page.on('response', (r) => {
    if (r.request().method() === 'POST' && r.url().includes(':runAggregationQuery'))
      pending.push(
        r.text().then(
          (t) => (counts += aggregationReads(t)),
          () => (counts += 1),
        ),
      );
  });
  return async () => {
    await Promise.all(pending);
    return listen.reads + counts;
  };
}

async function load(browser, s, who, path, log) {
  const w = await windowFor(browser, s, { who: who === 'visitor' ? null : who });
  const done = await browserReads(w);
  const site = who === 'member' || who === 'visitor';
  // After the person's first sign-in (which loads a page of its own) and the page before this one.
  await new Promise((r) => setTimeout(r, CACHE_MS));
  const from = Date.now();
  await w.page.goto(`${site ? s.site : s.app}${path}`);
  await settle(w.page, QUIET_MS);
  const until = Date.now();
  const browserCount = await done();
  // Log lines arrive a moment after the answer they describe.
  await new Promise((r) => setTimeout(r, 300));
  const calls = log.entries.filter((e) => e.at >= from && e.at <= until + 300);
  const problems = w.problems;
  await w.context.close();
  return { browser: browserCount, server: calls.reduce((n, c) => n + c.reads, 0), calls: calls.map((c) => `${c.call} ${c.reads}`), problems };
}

export async function run(s, { chosen }) {
  const budgets = JSON.parse(readFileSync(join(root, BUDGETS), 'utf8'));
  const [asha] = await findDocs(s, `orgs/${CORP}`, 'members', { fullName: 'Asha Rao' });
  const ids = { ':member': asha?.id };
  const pages = PAGES.filter(([who, page]) => chosen(`${who} ${page}`));
  if (!pages.length) {
    console.error('No page matches --only.');
    return true;
  }
  const log = await serverLog(s);
  const browser = await launch();
  const rows = [];
  for (const [who, page] of pages) {
    const path = page.replace(/:member\b/, ids[':member'] ?? 'none');
    const m = await load(browser, s, who, path, log);
    rows.push({ who, page, ...m, total: m.browser + m.server });
  }
  await browser.close();
  log.close();

  const shown = rows.map((r) => [r.who, r.page, r.browser, r.server, r.total, budgetOf(budgets[`${r.who} ${r.page}`]) ?? '-']);
  console.log(table(['who', 'page', 'browser', 'server', 'total', 'budget'], shown));
  writeFileSync(join(OUT, 'reads.json'), `${JSON.stringify(rows, null, 1)}\n`);
  writeFileSync(join(OUT, 'reads.txt'), `${table(['who', 'page', 'browser', 'server', 'total', 'budget'], shown)}\n`);
  // A page measured alone (--only) has no say over the budgets of pages not measured.
  const measured = pages.length === PAGES.length ? budgets : Object.fromEntries(Object.entries(budgets).filter(([k]) => rows.some((r) => `${r.who} ${r.page}` === k)));
  const problems = [...budgetProblems(rows, measured), ...rows.flatMap((r) => r.problems.map((p) => `${r.who} ${r.page}: ${p}`))];
  console.log(problems.length ? `\n${problems.join('\n')}` : `\nEvery page within its budget (${BUDGETS}).`);
  return problems.length > 0;
}
