import { describe, expect, it } from 'vitest';

import { cardPlaces, cardSheetPdf, MAX_CARDS, PER_PAGE, saveIdCards } from '../shared/cardSheet';

// ID cards in bulk (docs/DECISIONS.md D48): one PDF of A4 pages, ten cards a page at their real size inside a line to
// cut along, written without a PDF library, so its structure is checked here byte for byte.

const MM = 72 / 25.4;
const jpeg = (n: number) => ({ bytes: new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9]), width: 1012, height: 638 });
const text = (pdf: Uint8Array) => new TextDecoder('latin1').decode(pdf);

describe('the card sheet', () => {
  it('lays ten credit-card-sized cards on an A4 page, inside its edges and apart from each other', () => {
    const places = cardPlaces();
    expect(places).toHaveLength(PER_PAGE);
    const w = 85.6 * MM;
    const h = 54 * MM;
    for (const p of places) {
      expect(p.x).toBeGreaterThan(10);
      expect(p.y).toBeGreaterThan(10);
      expect(p.x + w).toBeLessThan(595.28 - 10);
      expect(p.y + h).toBeLessThan(841.89 - 10);
    }
    // Reading order: left then right, top row first; no two overlap.
    expect(places[0].x).toBeLessThan(places[1].x);
    expect(places[0].y).toBeGreaterThan(places[2].y);
    for (let i = 0; i < places.length; i++) {
      for (let j = i + 1; j < places.length; j++) {
        const apart = Math.abs(places[i].x - places[j].x) >= w || Math.abs(places[i].y - places[j].y) >= h;
        expect(apart, `${i} and ${j}`).toBe(true);
      }
    }
  });

  it('writes a PDF whose table points at each of its objects, with a page for every ten cards', () => {
    const pdf = cardSheetPdf(
      Array.from({ length: 23 }, (_, i) => jpeg(i)),
      'Corp ID cards (2026)',
    );
    const s = text(pdf);
    expect(s.startsWith('%PDF-1.4')).toBe(true);
    expect(s.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(s).toContain('/Type /Pages /Count 3 ');
    expect(s.match(/\/Subtype \/Image/g)).toHaveLength(23);
    expect(s.match(/ re S Q/g)).toHaveLength(23);
    // Every object is where the cross-reference table says.
    const xrefAt = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(xrefAt, xrefAt + 4)).toBe('xref');
    const [, size] = /xref\n0 (\d+)\n/.exec(s.slice(xrefAt))!;
    const offsets = [...s.slice(xrefAt).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
    expect(offsets).toHaveLength(Number(size) - 1);
    offsets.forEach((o, i) => expect(s.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
    // Each picture goes in as it is, its length as stated.
    const first = /\/Filter \/DCTDecode \/Length (\d+) >>\nstream\n/.exec(s)!;
    expect(Number(first[1])).toBe(5);
    // The title keeps to plain letters (brackets would end it early).
    expect(s).toContain('/Title (Corp ID cards 2026)');
  });

  it('for a card printer (CR80), puts one card on each page the size of the card, with no line to cut along', () => {
    const s = text(cardSheetPdf([jpeg(1), jpeg(2), jpeg(3)], 'Corp ID cards', 'CR80'));
    expect(s).toContain('/Type /Pages /Count 3 ');
    expect(s.match(/\/Subtype \/Image/g)).toHaveLength(3);
    expect(s).not.toContain(' re S Q');
    // Each page is the card itself: 85.6 by 54 millimetres.
    const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(s)!;
    expect(Number(box[1])).toBeCloseTo(85.6 * MM, 1);
    expect(Number(box[2])).toBeCloseTo(54 * MM, 1);
  });

  it('still makes one page for no cards, and refuses more than a file holds', async () => {
    expect(text(cardSheetPdf([], 'none'))).toContain('/Count 1 ');
    await expect(
      saveIdCards(
        Array.from({ length: MAX_CARDS + 1 }, () => ({}) as never),
        'x.pdf',
      ),
    ).rejects.toThrow(String(MAX_CARDS));
  });
});
