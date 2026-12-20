// The pages the browser checks open (`npm run a11y`, `npm run reads`): every page of the staff console's menu as each
// role sees it, a record page of each kind the demo data has, every page of the member area and every page of the
// website. Ids of records come from the demo data through the Firestore emulator (as its owner, which the emulator
// allows any local caller).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { menuPaths, staticPaths, websitePaths } from '../lib/browser.mjs';
import { sitesOf } from '../lib/smoke.mjs';
import { root, settle } from './kit.mjs';

const read = (p) => readFileSync(join(root, p), 'utf8');
const PROJECT_DOCS = 'projects/demo-stories/databases/(default)/documents';
export const CORP = 'seed-corporate';

/** The menu pages nav.ts names (to tell which of them a role's menu left out). */
export const MENU_PATHS = menuPaths(read('apps/web/src/admin/nav.ts'), read('apps/web/src/paths.ts'));

/** The member area's pages (apps/web/src/memberRoutes.tsx), under /account. */
export function memberPages() {
  const p = staticPaths(read('apps/web/src/paths.ts'));
  return [p.home, p.explore, p.myBooks, p.membership, p.profile, p.photos, p.shop].map((x) => `/account${x === '/' ? '' : x}`);
}

/** The website's pages: the built ones, the ones `sitePages` draws, a branch's page and the not-found page. */
export function websitePages() {
  const firebase = JSON.parse(read('firebase.json'));
  const site = sitesOf(firebase).find((s) => s.target === 'site');
  return [...websitePaths(read('apps/site/vite.config.ts'), site.rewrites ?? []), '/no-such-page'];
}

/** The first document's id of a collection of the demo data (null when it has none). */
export async function firstId(s, collection, parent = '') {
  const url = `http://${s.firestore}/v1/${PROJECT_DOCS}${parent ? `/${parent}` : ''}:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: collection }], limit: 1 } }),
  });
  const rows = await res.json();
  const name = rows.find((r) => r.document)?.document?.name;
  return name ? name.split('/').pop() : null;
}

/** A record page of each kind the demo data has: a member, a title, a copy, an employee. */
export async function recordPages(s) {
  const [member, book, copy, employee] = await Promise.all([
    firstId(s, 'members', `orgs/${CORP}`),
    firstId(s, 'books'),
    firstId(s, 'copies', `orgs/${CORP}`),
    firstId(s, 'employees', `orgs/${CORP}`),
  ]);
  return [member && `/ops/members/${member}`, book && `/ops/books/${book}`, copy && `/ops/inventory/${copy}`, employee && `/admin/people/${employee}`].filter(Boolean);
}

/** The pages a signed-in person's menu offers (every group opened), in its order. */
export async function menuOf(page, s) {
  await page.goto(`${s.app}/`);
  await settle(page);
  for (let i = 0; i < 40; i++) {
    const closed = page.locator('.nav-group-toggle[aria-expanded="false"]').first();
    if (!(await closed.count())) break;
    await closed.click();
  }
  const hrefs = await page.locator('.admin-nav-list a[href]').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  return [...new Set(hrefs.filter((h) => h && h.startsWith('/')))];
}
