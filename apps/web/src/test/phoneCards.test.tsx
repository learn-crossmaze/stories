import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { labelTable } from '../shared/phoneCards';
import { TableWrap } from '../shared/ui';

// Tables as cards on phones: every value is named by its column heading (filled in from the table itself), so a row
// reads on its own as a card; a wide grid can stay a table.

function table(html: string) {
  const host = document.createElement('div');
  host.innerHTML = `<table class="table">${html}</table>`;
  return host.querySelector('table')!;
}
const labels = (el: ParentNode) => [...el.querySelectorAll('tbody td')].map((td) => td.getAttribute('data-label'));
/** MutationObserver callbacks run, then the frame the labelling waits for. */
const settle = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

describe('phone card labels', () => {
  it("names each cell by its column's visible heading", () => {
    const t = table(`
      <thead><tr>
        <th scope="col">Member</th><th scope="col"><abbr title="Casual leave">CL</abbr></th>
        <th scope="col">Status <span class="sr-only">(sorted)</span></th><th scope="col"><span class="sr-only">Actions</span></th>
      </tr></thead>
      <tbody><tr><td>Asha</td><td>3</td><td>Active</td><td><button>Edit</button></td></tr></tbody>`);
    labelTable(t);
    // The abbreviation by its full name; nothing a screen reader alone hears, so the buttons get no name.
    expect(labels(t)).toEqual(['Member', 'Casual leave', 'Status', null]);
  });

  it('counts columns that span cells, and leaves a note across the row unnamed', () => {
    const t = table(`
      <thead><tr><th>Book</th><th colspan="2">Copies</th><th>Shelf</th></tr></thead>
      <tbody>
        <tr><td>Matilda</td><td>2</td><td>1 out</td><td>A3</td></tr>
        <tr><td>Heidi</td><td colspan="2">3 in all</td><td>B1</td></tr>
        <tr><td colspan="4">Nothing else at this branch</td></tr>
      </tbody>`);
    labelTable(t);
    expect(labels(t)).toEqual(['Book', 'Copies', 'Copies', 'Shelf', 'Book', 'Copies', 'Shelf', null]);
  });

  it("keeps a page's own label, and follows a heading that changes", () => {
    const t = table(`
      <thead><tr><th>Book</th><th>Since</th></tr></thead>
      <tbody><tr><td data-label="Title">Matilda</td><td>2 days</td></tr></tbody>`);
    labelTable(t);
    expect(labels(t)).toEqual(['Title', 'Since']);
    t.tHead!.rows[0].cells[1].textContent = 'Copy';
    labelTable(t);
    expect(labels(t)).toEqual(['Title', 'Copy']);
  });

  it('writes out the table roles for screen readers (the card layout hides them from some browsers)', () => {
    const t = table(`<thead><tr><th>Book</th></tr></thead><tbody><tr><th scope="row">Matilda</th><td>2</td></tr></tbody>`);
    labelTable(t);
    expect(t).toHaveAttribute('role', 'table');
    expect(t.tHead).toHaveAttribute('role', 'rowgroup');
    expect(t.querySelector('thead th')).toHaveAttribute('role', 'columnheader');
    expect(t.querySelector('tbody tr')).toHaveAttribute('role', 'row');
    expect(t.querySelector('tbody th')).toHaveAttribute('role', 'rowheader');
    expect(t.querySelector('tbody td')).toHaveAttribute('role', 'cell');
    // A table with a role of its own (a grid) is left as it is.
    const grid = table('<thead><tr><th>Day</th></tr></thead><tbody><tr><td>1</td></tr></tbody>');
    grid.setAttribute('role', 'grid');
    labelTable(grid);
    expect(labels(grid)).toEqual([null]);
  });
});

describe('TableWrap', () => {
  function Members() {
    const [rows, setRows] = useState<string[]>([]);
    return (
      <>
        <button type="button" onClick={() => setRows(['Asha', 'Ravi'])}>
          Load
        </button>
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Member</th>
                <th scope="col">Plan</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r}>
                  <td>{r}</td>
                  <td>Gold</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </>
    );
  }

  it('turns its table into cards on phones, labelling rows as they load', async () => {
    const { container } = render(<Members />);
    expect(container.querySelector('.table-wrap')).toHaveClass('phone-cards');
    act(() => screen.getByRole('button', { name: 'Load' }).click());
    await settle();
    expect(labels(container)).toEqual(['Member', 'Plan', 'Member', 'Plan']);
    expect(screen.getAllByRole('cell')).toHaveLength(4);
  });

  it('keeps a very wide grid a table when asked', () => {
    const { container } = render(
      <TableWrap cards={false}>
        <table className="table">
          <thead>
            <tr>
              <th>Day 1</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>P</td>
            </tr>
          </tbody>
        </table>
      </TableWrap>,
    );
    expect(container.querySelector('.table-wrap')).not.toHaveClass('phone-cards');
    expect(labels(container)).toEqual([null]);
  });
});
