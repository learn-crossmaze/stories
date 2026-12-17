// Tables as cards on phones (as in LITMUS): below 640px the staff console shows each row of a table as a card, each
// value named by its column (styles.css, `.phone-cards`). Instead of every page writing those names on every cell,
// they come from the table's own headings: a cell gets its column's visible heading as `data-label` (columns that
// span several cells counted). A label a page sets itself is never replaced.
//
// The card layout changes how cells are displayed, which makes some browsers forget they are a table; the table's
// roles are written out too, so screen readers still read it as one (the labels themselves are only for the eye).

/** Marks a label this code wrote (so it follows the heading when a column changes), as opposed to a page's own. */
const AUTO = 'data-label-auto';

/** What a heading shows: its text without what only screen readers get, an abbreviation by its full name. */
function visibleName(th: Element): string {
  const copy = th.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('.sr-only, [hidden], [aria-hidden="true"]')) hidden.remove();
  for (const abbr of copy.querySelectorAll('abbr[title]')) abbr.textContent = abbr.getAttribute('title');
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
}

const setRole = (el: Element, role: string) => {
  if (!el.hasAttribute('role')) el.setAttribute('role', role);
};

/** Labels the cells of one table from its column headings, and writes out its table roles. */
export function labelTable(table: HTMLTableElement) {
  if (table.getAttribute('role') && table.getAttribute('role') !== 'table') return; // A grid or a layout table: not ours.
  setRole(table, 'table');
  const head = table.tHead?.rows[table.tHead.rows.length - 1];
  const names: string[] = [];
  if (head)
    for (const th of head.cells) {
      const name = th.tagName === 'TH' ? visibleName(th) : '';
      for (let i = 0; i < Math.max(1, th.colSpan); i++) names.push(name);
    }
  for (const group of [table.tHead, ...table.tBodies, table.tFoot]) {
    if (!group) continue;
    setRole(group, 'rowgroup');
    const isHead = group === table.tHead;
    for (const row of group.rows) {
      setRole(row, 'row');
      let col = 0;
      for (const cell of row.cells) {
        const span = Math.max(1, cell.colSpan);
        setRole(cell, cell.tagName === 'TH' ? (isHead ? 'columnheader' : 'rowheader') : 'cell');
        if (!isHead && cell.tagName === 'TD') {
          // A cell across several columns is named only when they share one heading (a note across the row is not).
          const spanned = new Set(names.slice(col, col + span));
          const name = spanned.size === 1 ? [...spanned][0] : '';
          if (!cell.hasAttribute('data-label') || cell.hasAttribute(AUTO)) {
            if (name) {
              cell.setAttribute('data-label', name);
              cell.setAttribute(AUTO, '');
            } else {
              cell.removeAttribute('data-label');
              cell.removeAttribute(AUTO);
            }
          }
        }
        col += span;
      }
    }
  }
}

/** Labels every table inside `root`. */
export function labelPhoneCards(root: ParentNode) {
  for (const table of root.querySelectorAll<HTMLTableElement>('table')) labelTable(table);
}

/**
 * Keeps the tables inside `el` labelled as they change (rows load, filters change, a heading changes with a tab), at
 * most once a frame. Returns the clean-up.
 */
export function watchPhoneCards(el: HTMLElement): () => void {
  labelPhoneCards(el);
  if (typeof MutationObserver === 'undefined') return () => undefined;
  let queued = 0;
  const run = () => {
    queued = 0;
    labelPhoneCards(el);
  };
  const watch = new MutationObserver(() => {
    if (!queued) queued = requestAnimationFrame(run);
  });
  // Our own attributes aren't watched, so labelling never sets itself off again.
  watch.observe(el, { childList: true, subtree: true, characterData: true });
  return () => {
    watch.disconnect();
    if (queued) cancelAnimationFrame(queued);
  };
}
