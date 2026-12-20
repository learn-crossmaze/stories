import { paths } from '../../paths';

// The link to the label sheet (Inventory → Labels), kept apart from that page so the pages that offer the link
// (a book, a delivery received) don't load it.

/** What one printed label shows. */
export interface LabelData {
  barcode: string;
  title: string;
  /** The shelf the copy stands on, when known: its code is printed as the shelf number. */
  locationId?: string | null;
}

/** Copy ids the labels link carries in its address (what a new tab, or a pasted link, can print). */
export const LABELS_IN_LINK = 120;

/**
 * Where a "Print labels" link goes, for copies already in hand: the labels travel with the link (router state), so
 * the sheet shows at once, however many there are. The address also carries the first copy ids, which is what a
 * new tab reads instead. `barcode` is what the label holds: the copy's own barcode, never just its code.
 */
export function labelsLink(copies: (LabelData & { id: string })[]) {
  return {
    to: `${paths.adminLabels}?copies=${copies
      .slice(0, LABELS_IN_LINK)
      .map((c) => c.id)
      .join(',')}`,
    state: { labels: copies.map(({ barcode, title, locationId }): LabelData => ({ barcode, title, locationId: locationId ?? null })) },
  };
}
