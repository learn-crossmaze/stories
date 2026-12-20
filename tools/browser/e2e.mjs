// `npm run e2e` (docs/TESTING.md, "Browser checks"): the main things people do, each a flow of its own in a real
// browser, signed in as the person who does it, on the demo data. A flow checks what the screen says and what the
// server kept. It fails on a step that doesn't happen, a page error or a server failure (5xx); its failure names the
// step and what the page showed, with a screenshot of each of its windows in .browser-checks/out/ (git-ignored).
// Flows are independent: each makes the records it needs, and any can run alone (`npm run e2e -- --only leave`).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { dismissGreetings, fileName, launch, OUT, settle, windowFor } from './kit.mjs';
import { FLOWS } from './flows/index.mjs';

/** What the page showed when a step failed: its heading, its messages and what is wrong with its fields. */
const describe = (page) =>
  page
    .evaluate(() => {
      const n = (e) => (e.getAttribute('aria-label') || e.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      const h1 = [...document.querySelectorAll('h1')].map(n).join(' | ');
      const said = [...document.querySelectorAll('[role=alert],[role=status],.field-error')].map(n).filter(Boolean);
      const dialog = [...document.querySelectorAll('[role=dialog]')].map((d) => n(d.querySelector('h2') ?? d)).filter(Boolean);
      return `at ${location.pathname}${location.search}: "${h1}"${dialog.length ? `; dialog: ${dialog.join(' | ')}` : ''}${said.length ? `; said: ${said.join(' | ')}` : ''}`;
    })
    .catch(() => '');

export async function run(s, { chosen }) {
  const flows = FLOWS.filter((f) => chosen(f.name));
  if (!flows.length) {
    console.error('No flow matches --only.');
    return true;
  }
  const browser = await launch();
  const results = [];
  for (const flow of flows) {
    const started = Date.now();
    const windows = [];
    let at = 'start';
    const open = async (who, path, { size = 'desktop', origin } = {}) => {
      const w = await windowFor(browser, s, { who, size });
      windows.push(w);
      await w.page.goto(`${origin ?? (path.startsWith('/account') ? s.site : s.app)}${path}`);
      await settle(w.page);
      // The day's first page may greet (the daily summary) after sign-in already looked.
      await dismissGreetings(w.page);
      return w.page;
    };
    let error = null;
    try {
      await flow.run({ s, open, browser, step: (name) => (at = name) });
    } catch (e) {
      const last = windows[windows.length - 1];
      error = `[${at}] ${e instanceof Error ? e.message.split('\n')[0] : String(e)}${last ? `\n      ${await describe(last.page)}` : ''}`;
    }
    const problems = windows.flatMap((w) => w.problems);
    const ok = !error && !problems.length;
    if (!ok) {
      for (const [i, w] of windows.entries()) await w.page.screenshot({ path: join(OUT, `e2e-${fileName(flow.name)}-${i + 1}.png`), fullPage: true }).catch(() => undefined);
    }
    for (const w of windows) await w.context.close();
    results.push({ name: flow.name, ok, error, problems, seconds: Math.round((Date.now() - started) / 100) / 10 });
    console.log(
      `${ok ? 'PASS' : 'FAIL'}  ${flow.name} (${results.at(-1).seconds} s)${error ? `\n      ${error}` : ''}${problems.length ? `\n      page or server errors: ${problems.join('; ')}` : ''}`,
    );
  }
  await browser.close();
  writeFileSync(join(OUT, 'e2e.json'), `${JSON.stringify(results, null, 1)}\n`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} of ${results.length} flows passed.${failed ? ` Screenshots: ${OUT}` : ''}`);
  return failed > 0;
}
