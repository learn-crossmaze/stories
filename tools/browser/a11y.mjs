// `npm run a11y` (docs/TESTING.md, "Browser checks"): opens every page of the staff console (its menu as a Super Admin
// and as a Branch Owner of one branch, every other route of AdminApp.tsx as each of them whose menu has the page that
// guards it: a record page of every kind with a record of the demo data, and the pages the menu doesn't name; and the
// pages outside the console's shell), every page of the member area and every page of the website, at desktop
// (1366x900) and phone (390x844) size, and runs axe-core on each. It fails on a serious or critical violation, on a
// page wider than the phone's screen, on a menu page neither role was offered and on a kind of record the demo data has
// none of, unless tools/browser/a11y-allowlist.json allows it for now (with a reason and a date it ends). Prints a plain
// report (page, size, rule, element) and keeps it in .browser-checks/out/a11y.txt.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { a11yReport, allowed, allowlistProblems, axeFindings, overflowFinding, SIZES } from '../lib/browser.mjs';
import { dismissGreetings, launch, OUT, root, settle, windowFor } from './kit.mjs';
import { MENU_PATHS, memberPages, menuOf, otherConsolePages, OUTSIDE_PAGES, websitePages } from './pages.mjs';

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const ALLOWLIST = 'tools/browser/a11y-allowlist.json';
/** Pages open at once (each in its own window). */
const AT_ONCE = 4;
/** The staff who look: every page there is, and a branch-level role of one branch. */
const STAFF = ['super', 'owner'];

/**
 * Pages with something open on them that is a screen of its own: what is read from an invoice, to check (Receive books,
 * docs/LIBRARY.md), with a line in every state it can have.
 */
const OPENED = [
  {
    page: '/ops/books/bulk',
    label: '/ops/books/bulk (checking an invoice)',
    async act(page) {
      const text = 'ISBN,Title,Quantity,MRP,Amount\n9780140328721,Matilda,2,299,598\n9780140328728,Misprinted,1,100,100\n9780261102217,The Hobbit,,,\n,A line without an ISBN,3,50,150\n';
      // Through its button, as a person does: the list never opens over someone in a field.
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Add from an invoice or Excel' }).click()]);
      await chooser.setFiles({ name: 'invoice.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
      await page.getByRole('dialog', { name: 'Check what was read' }).waitFor();
      await page.locator('details > summary').last().click();
    },
  },
];

/** axe-core on the page as it is now, and whether it is wider than the screen (and what sticks out). */
async function inspect(page) {
  await page.addScriptTag({ content: AXE });
  const results = await page.evaluate(async () => {
    // axe-core's own set: the WCAG 2.x A and AA rules and its best practices (a dialog with no name, a positive
    // tabindex), all but the experimental ones. Only violations are kept; axeFindings keeps the serious and critical.
    const r = await axe.run(document, { resultTypes: ['violations'] });
    return { violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => ({ target: n.target, html: n.html })) })) };
  });
  const overflow = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const width = document.documentElement.scrollWidth;
    let widest = '';
    if (width > vw + 1) {
      // The outermost element that sticks out past the screen and is not inside something that scrolls on its own.
      const scrolls = (el) => {
        for (let p = el.parentElement; p; p = p.parentElement) if (['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(p).overflowX)) return true;
        return false;
      };
      const out = [...document.body.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > vw + 1 && !scrolls(el));
      const top = out.find((el) => !out.includes(el.parentElement));
      if (top)
        widest = `${top.tagName.toLowerCase()}${top.id ? `#${top.id}` : ''}${top.className && typeof top.className === 'string' ? `.${top.className.trim().split(/\s+/).join('.')}` : ''} (${Math.round(top.getBoundingClientRect().width)}px wide)`;
    }
    return { width, viewport: vw, widest };
  });
  return { results, overflow };
}

export async function run(s, { chosen }) {
  const allowlist = JSON.parse(readFileSync(join(root, ALLOWLIST), 'utf8'));
  const listProblems = allowlistProblems(allowlist);
  if (listProblems.length) {
    console.error(`${ALLOWLIST}:\n  ${listProblems.join('\n  ')}`);
    return true;
  }
  const browser = await launch();
  const visits = [];
  const notes = [];
  const failures = [];

  // The staff console: each role's own menu, and the console's other pages where that menu has the page guarding them.
  const others = await otherConsolePages(s);
  for (const m of others.missing) failures.push(`staff: the demo data has no record for ${m}, so its page was not checked`);
  const menus = {};
  for (const who of STAFF) {
    const w = await windowFor(browser, s, { who });
    menus[who] = await menuOf(w.page, s);
    await w.context.close();
    // An empty menu is a sign-in that did not reach the console: every page of it would go unchecked.
    if (!menus[who].length) failures.push(`staff (${who}): the menu offered no page, so none of theirs was checked`);
    const own = others.pages.filter((o) => !o.under || menus[who].includes(o.under)).map((o) => o.page);
    // Once each: a Master Control section is both offered by the menu and a route nav.ts doesn't name.
    for (const page of new Set([...menus[who], ...own])) visits.push({ where: 'staff', role: who, who, origin: s.app, page });
    for (const o of OPENED) if (menus[who].includes(o.page)) visits.push({ where: 'staff', role: who, who, origin: s.app, ...o });
  }
  // A page no role checked was offered goes unchecked: that fails, unless the allow-list says why for now.
  const reached = new Set(Object.values(menus).flat());
  const unreached = [...MENU_PATHS.filter((p) => !reached.has(p)), ...others.pages.filter((o) => o.under && !reached.has(o.under)).map((o) => o.page)];
  for (const page of unreached) {
    if (allowed(allowlist, { rule: 'not-offered', page, size: '' })) notes.push(`${page}: offered to no role checked, allowed for now by ${ALLOWLIST}.`);
    else failures.push(`staff ${page}: neither ${STAFF.join(' nor ')} was offered it (rule not-offered), so it was not checked`);
  }
  visits.push({ where: 'staff', role: 'signed out', who: null, origin: s.app, page: '/sign-in' });
  for (const o of OUTSIDE_PAGES) visits.push({ where: 'staff', role: o.who ?? 'signed out', who: o.who, origin: s.app, page: o.page });
  // The member area, as a member, and its sign-in page signed out.
  const member = await memberPages(s);
  for (const m of member.missing) failures.push(`member: the demo data has no ${m}, so its page was not checked`);
  for (const page of member.pages) visits.push({ where: 'member', role: 'member', who: 'member', origin: s.site, page });
  visits.push({ where: 'member', role: 'signed out', who: null, origin: s.site, page: '/account/sign-in' });
  // The website, signed out, with a branch's own page.
  const branches = await (await fetch(`${s.site}/branches`)).text();
  const branch = /href="(\/branches\/[\w-]+)"/.exec(branches)?.[1];
  for (const page of [...websitePages(), ...(branch ? [branch] : [])]) visits.push({ where: 'website', role: '', who: null, origin: s.site, page });

  const todo = visits.flatMap((v) => Object.keys(SIZES).map((size) => ({ ...v, size }))).filter((v) => chosen(`${v.where} ${v.label ?? v.page} ${v.size} ${v.role}`));
  const total = todo.length;
  console.log(`Checking ${total} page views (${visits.length} pages, desktop and phone)…`);

  const findings = [];
  let done = 0;
  const worker = async () => {
    for (let v = todo.shift(); v; v = todo.shift()) {
      const w = await windowFor(browser, s, { who: v.who, size: v.size });
      try {
        await w.page.goto(`${v.origin}${v.page}`);
        await settle(w.page);
        // The page itself is checked, not the day's greeting over it (the greetings' own windows are console dialogs too).
        await dismissGreetings(w.page);
        if (v.act) await v.act(w.page);
        const { results, overflow } = await inspect(w.page);
        const where = { page: v.label ?? v.page, size: v.size, where: v.where, role: v.role };
        findings.push(...axeFindings(results, where));
        if (v.size === 'phone') {
          const o = overflowFinding(overflow, where);
          if (o) findings.push(o);
        }
        if (w.problems.length) failures.push(`${v.where} ${v.label ?? v.page} (${v.size}, ${v.role || 'signed out'}): ${w.problems.join('; ')}`);
      } catch (e) {
        failures.push(`${v.where} ${v.label ?? v.page} (${v.size}, ${v.role || 'signed out'}): could not be checked: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
      } finally {
        await w.context.close();
      }
      done += 1;
      if (done % 25 === 0) console.log(`  ${done} checked`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  await browser.close();

  const failing = findings.filter((f) => !allowed(allowlist, f));
  const allowedOnes = findings.length - failing.length;
  const report = [
    failing.length ? a11yReport(failing) : 'No serious or critical problem.',
    allowedOnes ? `\n${allowedOnes} more allowed for now by ${ALLOWLIST}.` : '',
    failures.length ? `\nPages with errors:\n  ${failures.join('\n  ')}` : '',
    notes.length ? `\nNotes:\n  ${notes.join('\n  ')}` : '',
  ].join('\n');
  writeFileSync(join(OUT, 'a11y.txt'), `${report}\n`);
  writeFileSync(join(OUT, 'a11y.json'), `${JSON.stringify(findings, null, 1)}\n`);
  console.log(`\n${report}\n\n${failing.length} problem(s) on ${new Set(failing.map((f) => `${f.page} ${f.size}`)).size} of ${total} page views. Report: ${join(OUT, 'a11y.txt')}`);
  return failing.length > 0 || failures.length > 0;
}
