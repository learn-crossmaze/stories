import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';
import { ct } from '../strings/control';

// Master Control → Leftover files (Super Admins): stored files no record owns any more, found a place and a page at a
// time, saved as a list, and deleted only after the person confirms. The server is faked at the Cloud Functions
// boundary, as in the other page tests.
type Sent = { action: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  pages: {} as Record<string, unknown[]>,
  /** Paths the server keeps when asked to delete them (a record took them meanwhile). */
  taken: [] as string[],
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'platform-leftoverFiles') {
      const pages = world.pages[data.area as string] ?? [];
      const at = data.pageToken ? Number(data.pageToken) : 0;
      const page = (pages[at] as object | undefined) ?? { leftovers: [], inUse: 0, tooNew: 0 };
      return { data: { area: data.area, outside: 0, ...page, next: at + 1 < pages.length ? String(at + 1) : null } };
    }
    if (data.action === 'platform-deleteLeftoverFiles') {
      const paths = data.paths as string[];
      const deleted = paths.filter((p) => !world.taken.includes(p));
      return { data: { deleted, bytes: deleted.length * 1000, kept: { inUse: paths.length - deleted.length, tooNew: 0, outside: 0, missing: 0 } } };
    }
    return { data: {} };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));

const { LeftoverFilesPage, sizeOf } = await import('../admin/control/LeftoverFiles');
const { AskHost } = await import('../shared/Ask');
const { SETTINGS_AREAS } = await import('../admin/control/settingsIndex');
const { visibleNav } = await import('../admin/nav');
const { DELETE_BATCH, deleteLeftovers, FILE_AREAS } = await import('../data/leftovers');
const { paths } = await import('../paths');

const file = (path: string, area: string, why: string) => ({ path, area, why, size: 1000, created: '2026-11-01T04:30:00.000Z' });
const OLD_COVER = file('covers/book_1/old.png', 'cover', 'NOT_USED');
const GONE_COVER = file('covers/book_2/a.png', 'cover', 'RECORD_GONE');
const LETTER = file('hr/o1/emp_1/doc_1.pdf', 'hrFile', 'RECORD_GONE');

const superAdmin: StoriesClaims = { v: 1, sa: true, o: {} };
const owner: StoriesClaims = { v: 1, sa: false, o: { corp: { r: ['BRANCH_OWNER'], b: ['*'] } } };

beforeEach(() => {
  world.calls.length = 0;
  world.taken = [];
  world.pages = {
    cover: [
      { leftovers: [OLD_COVER], inUse: 3, tooNew: 1 },
      { leftovers: [GONE_COVER], inUse: 2, tooNew: 0 },
    ],
    hrFile: [{ leftovers: [LETTER], inUse: 5, tooNew: 0 }],
  };
});

const renderPage = () =>
  render(
    <>
      <LeftoverFilesPage />
      <AskHost />
    </>,
  );

const rows = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(1)
    .map((r) =>
      within(r)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    );

describe('Master Control → Leftover files', () => {
  it('looks only when asked, through every place and page, and lists what it found', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: ct.leftoversTitle })).toBeInTheDocument();
    expect(calls).toEqual([]);

    await user.click(screen.getByRole('button', { name: ct.leftoversLook }));
    expect(await screen.findByText(ct.leftoversSummary(3, '3 KB', 10, 1))).toBeInTheDocument();
    expect(sent('platform-leftoverFiles').map((c) => [c.area, c.pageToken])).toEqual([['cover', null], ['cover', '1'], ...FILE_AREAS.slice(1).map((a) => [a, null])]);
    expect(rows()).toEqual([
      [ct.fileAreas.cover, ct.leftoverWhy.NOT_USED, OLD_COVER.path, '1 KB', '2026-11-01 10:00'],
      [ct.fileAreas.cover, ct.leftoverWhy.RECORD_GONE, GONE_COVER.path, '1 KB', '2026-11-01 10:00'],
      [ct.fileAreas.hrFile, ct.leftoverWhy.RECORD_GONE, LETTER.path, '1 KB', '2026-11-01 10:00'],
    ]);
    // Looking changed nothing.
    expect(sent('platform-deleteLeftoverFiles')).toEqual([]);
  });

  it('says when there is nothing left over', async () => {
    world.pages = {};
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: ct.leftoversLook }));
    expect(await screen.findByRole('heading', { name: ct.leftoversNoneTitle })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument();
  });

  it('deletes only after the person confirms, and keeps listing what a record took meanwhile', async () => {
    world.taken = [LETTER.path];
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: ct.leftoversLook }));
    await screen.findByRole('table');

    await user.click(screen.getByRole('button', { name: ct.leftoversDelete(3) }));
    const ask = await screen.findByRole('dialog', { name: ct.leftoversDeleteTitle(3) });
    // The no button is where focus starts: Enter alone deletes nothing.
    await user.click(within(ask).getByRole('button', { name: /cancel/i }));
    expect(sent('platform-deleteLeftoverFiles')).toEqual([]);

    await user.click(screen.getByRole('button', { name: ct.leftoversDelete(3) }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: ct.leftoversDeleteYes }));
    expect(await screen.findByText(ct.leftoversDeleted(2, '2 KB', 1))).toBeInTheDocument();
    expect(sent('platform-deleteLeftoverFiles').map((c) => c.paths)).toEqual([[OLD_COVER.path, GONE_COVER.path, LETTER.path]]);
    await waitFor(() => expect(rows().map((r) => r[2])).toEqual([LETTER.path]));
  });

  it('sends at most the server’s batch in one call', async () => {
    const many = Array.from({ length: DELETE_BATCH + 5 }, (_, i) => `covers/b/${i}.png`);
    const result = await deleteLeftovers(many);
    expect(sent('platform-deleteLeftoverFiles').map((c) => (c.paths as string[]).length)).toEqual([DELETE_BATCH, 5]);
    expect(result.deleted).toHaveLength(many.length);
    // Each batch is its own command, with its own request id.
    expect(new Set(sent('platform-deleteLeftoverFiles').map((c) => c.requestId)).size).toBe(2);
  });

  it('names sizes in words people read', () => {
    expect([sizeOf(1), sizeOf(12), sizeOf(340_000), sizeOf(1_250_000)]).toEqual(['1 byte', '12 bytes', '340 KB', '1.3 MB']);
  });

  it('knows every place in the file register, in words', () => {
    const register = readFileSync(resolve(import.meta.dirname, '../../../../functions/src/core/files.ts'), 'utf8');
    const block = register.slice(register.indexOf('export const FILE_AREAS = {'), register.indexOf('} as const satisfies'));
    const keys = [...block.matchAll(/^ {2}(\w+): \{ pattern:/gm)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(0);
    expect([...FILE_AREAS]).toEqual(keys);
    for (const k of keys) expect(ct.fileAreas[k]).toBeTruthy();
  });

  it('is in Master Control and its settings search for Super Admins only', () => {
    expect(visibleNav(superAdmin, 'corp').map((i) => i.to)).toContain(paths.adminLeftoverFiles);
    expect(visibleNav(owner, 'corp').map((i) => i.to)).not.toContain(paths.adminLeftoverFiles);
    expect(SETTINGS_AREAS.find((a) => a.to === paths.adminLeftoverFiles)).toMatchObject({ id: 'leftovers', requires: 'superAdmin' });
  });
});
