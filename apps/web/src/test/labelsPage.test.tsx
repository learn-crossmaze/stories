import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lt } from '../strings/library';

// The label sheet: the labels come with the link that led there; opened any other way, the copies are read.
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} } }) }));
vi.mock('../admin/Workspace', () => ({ useWorkspace: () => ({ org: { id: 'o1' }, branch: { id: 'b1', name: 'Central' }, branchName: (id: string) => id }) }));
const reads = vi.hoisted(() => ({ getCopy: vi.fn(), getCopies: vi.fn(), listLocations: vi.fn(), copiesReceivedBetween: vi.fn() }));
vi.mock('../data/inventory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/inventory')>()),
  ...reads,
  listCopies: async () => ({ items: [] }),
  unshelvedCount: async () => 0,
}));

const { InventoryPage, LabelsPage, labelsLink, LABELS_IN_LINK } = await import('../admin/inventory/Inventory');

const copies = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i + 1}`, barcode: `BC-${i + 1}`, title: `Book ${i + 1}` }));

function open(entry: string | { pathname: string; search: string; state: unknown }) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/ops/inventory" element={<InventoryPage />} />
        <Route path="/ops/labels" element={<LabelsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}
const sheet = (view: { container: HTMLElement }) => [...view.container.querySelectorAll('.label')];

beforeEach(() => {
  // The A4 sheet, which most of these cases look at (a thermal size is the default).
  localStorage.setItem('stories.labelFormat', '"a4"');
  reads.getCopy.mockReset().mockImplementation(async (_org: string, id: string) => ({ id, barcode: `READ-${id}`, bookTitle: `Read ${id}` }));
  // The batched read, as the database answers it: each copy as `getCopy` finds it; a refusal fails the read only
  // when nothing at all could be read.
  reads.getCopies.mockReset().mockImplementation(async (org: string, ids: string[]) => {
    const found = new Map<string, unknown>();
    let refused: unknown;
    for (const id of ids) {
      try {
        const c: unknown = await reads.getCopy(org, id);
        if (c) found.set(id, c);
      } catch (e) {
        refused ??= e;
      }
    }
    if (!found.size && refused) throw refused;
    return found;
  });
  reads.listLocations.mockReset().mockResolvedValue([
    { id: 'A', code: 'FIC-1', label: 'Fiction', kind: 'SHELF', status: 'ACTIVE' },
    { id: 'B', code: 'KID-1', label: 'Children', kind: 'SHELF', status: 'ACTIVE' },
    { id: 'OLD', code: 'OLD-1', label: 'Old bay', kind: 'SHELF', status: 'ARCHIVED' },
  ]);
});

describe('Labels', () => {
  it('starts on the 100 × 50 mm thermal label when nothing was chosen before', () => {
    localStorage.clear();
    const link = labelsLink([{ id: 'c1', barcode: 'BC-1', title: 'Book 1' }]);
    const [pathname, search] = link.to.split('?');
    const view = open({ pathname, search: `?${search}`, state: link.state });
    expect(view.container.querySelectorAll('.label-big.label-100x50')).toHaveLength(1);
    expect(screen.getByRole('radio', { name: new RegExp(lt.labelFormatName['100x50']) })).toBeChecked();
  });

  it('prints the labels of the stock received between two dates, with shelf numbers', async () => {
    reads.copiesReceivedBetween.mockResolvedValue([
      { id: 'c1', barcode: 'NEW-1', bookTitle: 'New one', locationId: 'B' },
      { id: 'c2', barcode: 'NEW-2', bookTitle: 'New two', locationId: null },
    ]);
    const view = open('/ops/labels');
    // Nothing handed over: the date form is offered and nothing is read yet.
    expect(screen.getByRole('heading', { name: lt.labelsByDate })).toBeInTheDocument();
    expect(reads.copiesReceivedBetween).not.toHaveBeenCalled();
    const fromBox = screen.getByLabelText(lt.labelsFrom);
    const toBox = screen.getByLabelText(lt.labelsTo);
    await userEvent.clear(fromBox);
    await userEvent.type(fromBox, '2026-11-01');
    await userEvent.clear(toBox);
    await userEvent.type(toBox, '2026-11-03');
    await userEvent.click(screen.getByRole('button', { name: lt.labelsShow }));
    expect(await screen.findByText(lt.labelsCount(2, 1), { exact: false })).toBeInTheDocument();
    expect(reads.copiesReceivedBetween).toHaveBeenCalledWith('o1', 'b1', '2026-11-01', '2026-11-03');
    expect(sheet(view)[0]).toHaveTextContent('NEW-1');
    expect(await screen.findByText(new RegExp(lt.labelShelf('KID-1')))).toBeInTheDocument();
  });

  it('says so when no stock came in on those dates', async () => {
    reads.copiesReceivedBetween.mockResolvedValue([]);
    open('/ops/labels?from=2026-11-01&to=2026-11-02');
    expect(await screen.findByText(lt.labelsNoneInRange)).toBeInTheDocument();
  });

  it('offers thermal label sizes, remembers the choice, and prints the shelf number', async () => {
    const link = labelsLink([
      { id: 'c1', barcode: 'BC-1', title: 'Book 1', locationId: 'A' },
      { id: 'c2', barcode: 'BC-2', title: 'Book 2', locationId: null },
    ]);
    const [pathname, search] = link.to.split('?');
    const view = open({ pathname, search: `?${search}`, state: link.state });
    // A4 by default, with the shelf number on the label of the copy that stands on a shelf.
    expect(await screen.findByText(new RegExp(lt.labelShelf('FIC-1')))).toBeInTheDocument();
    expect(reads.listLocations).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('radio', { name: new RegExp(lt.labelFormatName['100x150']) }));
    const big = [...view.container.querySelectorAll('.label-big.label-100x150')];
    expect(big).toHaveLength(2);
    expect(big[0]).toHaveTextContent('BC-1');
    expect(big[0]).toHaveTextContent(lt.labelShelf('FIC-1'));
    expect(big[0]).toHaveTextContent('Book 1');
    expect(big[1]).not.toHaveTextContent('Shelf');
    expect(big[0].querySelector('.label-big-qr')).not.toBeNull();
    // The print dialog gets the label's paper size.
    expect([...document.head.querySelectorAll('style')].some((st) => st.textContent?.includes('size: 100mm 150mm'))).toBe(true);
    expect(localStorage.getItem('stories.labelFormat')).toBe('"100x150"');
    view.unmount();
    // Opened again, the last size is chosen.
    const again = open({ pathname, search: `?${search}`, state: link.state });
    expect(again.container.querySelectorAll('.label-100x150')).toHaveLength(2);
    expect(screen.getByRole('radio', { name: new RegExp(lt.labelFormatName['100x150']) })).toBeChecked();
    localStorage.clear();
  });

  it('prints the labels handed over with the link at once, however many, without reading a copy', () => {
    const link = labelsLink(copies(130));
    // The address carries what a new tab can read; the labels themselves travel with the link.
    expect(link.to.split('copies=')[1].split(',')).toHaveLength(LABELS_IN_LINK);
    const [pathname, search] = link.to.split('?');
    const view = open({ pathname, search: `?${search}`, state: link.state });
    expect(sheet(view)).toHaveLength(130);
    expect(sheet(view)[129]).toHaveTextContent('BC-130');
    expect(sheet(view)[129]).toHaveTextContent('Book 130');
    expect(screen.getByText(lt.labelsCount(130, 6), { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: lt.print })).toBeEnabled();
    expect(reads.getCopies).not.toHaveBeenCalled();
  });

  it('reads the copies named in the address when nothing was handed over (a new tab, a pasted link)', async () => {
    const view = open('/ops/labels?copies=c1,c2,c3');
    expect(await screen.findByText(lt.labelsCount(3, 1), { exact: false })).toBeInTheDocument();
    // One batched read for the lot, not a read per copy (org-wide staff: no branch filter).
    expect(reads.getCopies).toHaveBeenCalledTimes(1);
    expect(reads.getCopies).toHaveBeenCalledWith('o1', ['c1', 'c2', 'c3'], undefined);
    // The label holds the copy's own barcode.
    expect(sheet(view).map((l) => l.textContent)).toEqual([expect.stringContaining('READ-c1'), expect.stringContaining('READ-c2'), expect.stringContaining('READ-c3')]);
  });

  it('ignores a handed list that is not labels', async () => {
    open({ pathname: '/ops/labels', search: '?copies=c1', state: { labels: [{ barcode: 7 }] } });
    expect(await screen.findByText(lt.labelsCount(1, 1), { exact: false })).toBeInTheDocument();
    expect(reads.getCopies).toHaveBeenCalledTimes(1);
  });

  it('prints the copies it can read and says how many are left out', async () => {
    reads.getCopy.mockImplementation(async (_org: string, id: string) => {
      if (id === 'c2') throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
      return id === 'c3' ? null : { id, barcode: `READ-${id}`, bookTitle: `Read ${id}` };
    });
    const view = open('/ops/labels?copies=c1,c2,c3');
    expect(await screen.findByText(lt.labelsMissing(2))).toBeInTheDocument();
    expect(sheet(view)).toHaveLength(1);
  });

  it('says why when no copy could be read, and when there is nothing to print', async () => {
    reads.getCopy.mockRejectedValue(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }));
    const refused = open('/ops/labels?copies=c1,c2');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(sheet(refused)).toHaveLength(0);
    refused.unmount();

    // Opened with nothing to print, it offers the labels of new stock by date.
    open('/ops/labels');
    expect(await screen.findByRole('heading', { name: lt.labelsByDate })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: lt.print })).toBeDisabled();
  });

  it('prints a label per shelf in use from Inventory, holding the code that picks the shelf on Shelve books', async () => {
    const view = open('/ops/inventory');
    await userEvent.click(await screen.findByRole('link', { name: lt.shelfLabels }));
    expect(sheet(view).map((l) => l.textContent)).toEqual([expect.stringContaining('FIC-1'), expect.stringContaining('KID-1')]);
    expect(sheet(view)[0]).toHaveTextContent('Fiction');
    expect(reads.getCopies).not.toHaveBeenCalled();
  });
});
