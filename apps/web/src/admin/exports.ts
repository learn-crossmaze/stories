// What the console's lists share when they are saved as Excel or CSV files (components/ExportMenu.tsx): the file's
// name, the dates in it, and reading every page of a paged list up to a cap.
import type { DocumentSnapshot } from 'firebase/firestore';

import { todayIST } from '../shared/dates';
import { asDate } from '../shared/format';
import type { PageOf } from '../shared/usePagedQuery';

/** The most rows an export reads from a paged list (members, payments, copies). */
export const EXPORT_CAP = 5000;
/** Rows read at a time while exporting (the lists on screen read 50). */
export const EXPORT_PAGE = 500;

/**
 * Every page of a list, up to `cap` rows. `fetchPage` is asked for `size` rows after the cursor; one row more than the
 * cap is asked for, so `capped` says for sure whether rows were left out. A page may hold fewer rows than asked, even
 * none (rows read and then left out, as money paid back on Payments → Received): only a page without a cursor ends it.
 */
export async function collectPages<T, C = DocumentSnapshot>(
  fetchPage: (after: C | undefined, size: number) => Promise<PageOf<T, C>>,
  cap = EXPORT_CAP,
  pageSize = EXPORT_PAGE,
): Promise<{ items: T[]; capped: boolean }> {
  const items: T[] = [];
  let after: C | undefined;
  for (;;) {
    const page = await fetchPage(after, Math.min(pageSize, cap + 1 - items.length));
    items.push(...page.items);
    if (items.length > cap) return { items: items.slice(0, cap), capped: true };
    if (page.cursor === undefined || page.cursor === null) return { items, capped: false };
    after = page.cursor;
  }
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** "members-central-2026-12-17": what the list is, where (the branch), anything else that picks it, and today's date. */
export const exportName = (...parts: (string | null | undefined)[]) => [...parts.map((p) => slug(p ?? '')).filter(Boolean), todayIST()].join('-');

const IST_MS = 330 * 60_000;
/** "2026-12-01 15:30" in India time: sorts as text and reads the same in every spreadsheet. Empty when there is none. */
export const stampOf = (v: unknown) => {
  const d = asDate(v);
  return d ? new Date(d.getTime() + IST_MS).toISOString().slice(0, 16).replace('T', ' ') : '';
};
/** "2026-12-01" in India time. */
export const dateOf = (v: unknown) => stampOf(v).slice(0, 10);
/** Paise to rupees, as a number the spreadsheet can add up. */
export const inRupees = (minor: number | null | undefined) => (minor ?? 0) / 100;
