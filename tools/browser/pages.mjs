// The pages the browser checks open (`npm run a11y`, `npm run reads`): every page of the staff console (each role's
// menu, and every other page of AdminApp.tsx's routes: those made from a record's id with one record of each kind, and
// those the menu doesn't name), the console's pages outside its shell, every page of the member area and every page of
// the website. Ids of records come from the demo data through the Firestore emulator (as its owner, which the
// emulator allows any local caller).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { consoleRoutes, dynamicPaths, menuPaths, RECORD_KINDS, recordPath, staticPaths, VIEW_LINKS, websitePaths } from '../lib/browser.mjs';
import { sitesOf } from '../lib/smoke.mjs';
import { dismissGreetings, root, settle } from './kit.mjs';

const read = (p) => readFileSync(join(root, p), 'utf8');
const PROJECT_DOCS = 'projects/demo-storymaze/databases/(default)/documents';
export const CORP = 'seed-corporate';
const PATHS = staticPaths(read('apps/web/src/paths.ts'));
const WRITTEN = dynamicPaths(read('apps/web/src/paths.ts'));

/** The menu pages nav.ts names (to tell which of them no role's menu offered). */
export const MENU_PATHS = menuPaths(read('apps/web/src/admin/nav.ts'), read('apps/web/src/paths.ts'));

/**
 * The console's pages outside its shell, and who opens them: the check-in kiosk, a scanner phone's pairing link and
 * an invitation's link (no one signed in), and the first-run setup page (the Super Admin, for whom it says setup is
 * done).
 */
export const OUTSIDE_PAGES = [
  { page: PATHS.kiosk, who: null },
  { page: PATHS.scanPair, who: null },
  { page: PATHS.invite, who: null },
  { page: PATHS.setup, who: 'super' },
];

/** The member area's pages (apps/web/src/memberRoutes.tsx), under /account, with an album of the demo data's. */
export async function memberPages(s) {
  const album = await firstId(s, 'albums', `orgs/${CORP}`);
  const pages = [PATHS.home, PATHS.explore, PATHS.myBooks, PATHS.membership, PATHS.profile, PATHS.photos, PATHS.shop].map((x) => `/account${x === '/' ? '' : x}`);
  return { pages: album ? [...pages, `/account${recordPath(WRITTEN.photoAlbum, { orgId: CORP, id: album })}`] : pages, missing: album ? [] : ['an event photo album (photoAlbum)'] };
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

/**
 * Every page of the console's routes but the menu's own (AdminApp.tsx): those made from a record's id, with the first
 * record of its kind in the demo data, and the others. Each with `under`, the menu page whose rule guards it (null:
 * open to all staff). `missing` names the kinds of record the demo data has none of, whose pages went unchecked.
 */
export async function otherConsolePages(s) {
  const routes = consoleRoutes(read('apps/web/src/admin/AdminApp.tsx'));
  const pages = [];
  const missing = [];
  for (const r of routes) {
    const under = r.under ? PATHS[r.under] : null;
    if (!r.record) {
      if (!MENU_PATHS.includes(PATHS[r.key])) pages.push({ page: PATHS[r.key], under });
      continue;
    }
    const kind = RECORD_KINDS[r.key];
    const id = kind && (await firstId(s, kind.collection, kind.org ? `orgs/${CORP}` : ''));
    if (id) pages.push({ page: recordPath(WRITTEN[r.key], { orgId: CORP, id }), under });
    else missing.push(`${r.key} (${kind ? `no ${kind.collection} in the demo data` : 'not in RECORD_KINDS'})`);
  }
  return { pages, missing };
}

/**
 * The pages a signed-in person's menu offers, in its order: each entry, and each tab of a module's page (D93) and
 * section of Master Control (D95), which the menu reaches only through the entry (VIEW_LINKS). A closed group's list
 * is hidden, not removed, so its links are read without opening it (only one group is open at a time).
 */
export async function menuOf(page, s) {
  await page.goto(`${s.app}/`);
  await settle(page);
  await dismissGreetings(page);
  const links = (selector) => page.locator(selector).evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  const entries = (await links('.admin-nav-list a[href]')).filter((h) => h && h.startsWith('/'));
  const out = [];
  for (const entry of entries) {
    if (out.includes(entry)) continue;
    out.push(entry);
    await page.goto(`${s.app}${entry}`);
    await settle(page);
    for (const tab of await links(VIEW_LINKS.join(', '))) if (tab && tab.startsWith('/') && !out.includes(tab)) out.push(tab);
  }
  return out;
}
