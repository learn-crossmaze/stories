// ID cards in bulk (docs/DECISIONS.md D48): many cards in one PDF, ten to an A4 page (two across, five down) at their
// real size, each inside a thin line to cut along. The cards are drawn in the browser as the single card is
// (shared/IdCard.tsx), so the PDF needs no server and no PDF library: each card goes in as a JPEG picture, which a
// PDF holds as it is. At most `MAX_CARDS` a file, which keeps it to a few megabytes. For a card printer (CR80, the size
// of a bank card), the same cards one to a page, each page the card's own size and nothing to cut (2026-12-24).
import { drawIdCard, type IdCardInfo } from './IdCard';

/** The most cards one file holds (the page says so beyond it). */
export const MAX_CARDS = 100;

const MM = 72 / 25.4;
const A4 = { w: 595.28, h: 841.89 };
const CARD = { w: 85.6 * MM, h: 54 * MM };
const ACROSS = 2;
const DOWN = 5;
export const PER_PAGE = ACROSS * DOWN;
const GAP = 4 * MM;

/** A JPEG picture and its size in pixels. */
export interface Jpeg {
  bytes: Uint8Array;
  width: number;
  height: number;
}

/** Where each card of a page goes (points from the bottom left), in reading order. */
export function cardPlaces(): { x: number; y: number }[] {
  const left = (A4.w - ACROSS * CARD.w - (ACROSS - 1) * GAP) / 2;
  const top = A4.h - (A4.h - DOWN * CARD.h - (DOWN - 1) * GAP) / 2;
  const places = [];
  for (let row = 0; row < DOWN; row++) {
    for (let col = 0; col < ACROSS; col++) places.push({ x: left + col * (CARD.w + GAP), y: top - (row + 1) * CARD.h - row * GAP });
  }
  return places;
}

const n2 = (v: number) => (Math.round(v * 100) / 100).toString();

/** Where the cards go: ten to an A4 sheet to cut out, or one to a card-sized page for a card printer. */
export type CardLayout = 'A4' | 'CR80';

/**
 * A PDF of A4 pages with the pictures laid out as cards, ten a page, each with a cutting line around it; or, for a card
 * printer, one card a page, the page the card's size.
 */
export function cardSheetPdf(cards: Jpeg[], title: string, layout: CardLayout = 'A4'): Uint8Array {
  const perPage = layout === 'CR80' ? 1 : PER_PAGE;
  const sheet = layout === 'CR80' ? CARD : A4;
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const put = (chunk: Uint8Array | string) => {
    const bytes = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (n: number, body: () => void) => {
    offsets[n] = length;
    put(`${n} 0 obj\n`);
    body();
    put('\nendobj\n');
  };

  const pages = Math.max(1, Math.ceil(cards.length / perPage));
  // Objects: 1 catalogue, 2 page tree, 3 information; then each page and its drawing; then each picture.
  const pageObj = (p: number) => 4 + p * 2;
  const imageObj = (i: number) => 4 + pages * 2 + i;
  const total = 4 + pages * 2 + cards.length;
  const places = layout === 'CR80' ? [{ x: 0, y: 0 }] : cardPlaces();

  put('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
  object(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
  object(2, () => put(`<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, p) => `${pageObj(p)} 0 R`).join(' ')}] >>`));
  // The title is kept to plain letters: it goes in as written, between brackets.
  object(3, () => put(`<< /Title (${title.replace(/[^\d .,:a-z-]/gi, '')}) /Producer (StoryMaze) >>`));
  for (let p = 0; p < pages; p++) {
    const onPage = cards.slice(p * perPage, (p + 1) * perPage);
    const draw = onPage
      .map((_, k) => {
        const at = places[k];
        const i = p * perPage + k;
        const card = `q ${n2(CARD.w)} 0 0 ${n2(CARD.h)} ${n2(at.x)} ${n2(at.y)} cm /C${i} Do Q`;
        // A card printer prints edge to edge: no line to cut along.
        return layout === 'CR80' ? card : `${card}\nq 0.6 G 0.3 w ${n2(at.x - 1)} ${n2(at.y - 1)} ${n2(CARD.w + 2)} ${n2(CARD.h + 2)} re S Q`;
      })
      .join('\n');
    const resources = onPage.map((_, k) => `/C${p * perPage + k} ${imageObj(p * perPage + k)} 0 R`).join(' ');
    object(pageObj(p), () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n2(sheet.w)} ${n2(sheet.h)}] /Resources << /XObject << ${resources} >> >> /Contents ${pageObj(p) + 1} 0 R >>`));
    const stream = enc.encode(draw);
    object(pageObj(p) + 1, () => {
      put(`<< /Length ${stream.length} >>\nstream\n`);
      put(stream);
      put('\nendstream');
    });
  }
  cards.forEach((c, i) =>
    object(imageObj(i), () => {
      put(`<< /Type /XObject /Subtype /Image /Width ${c.width} /Height ${c.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${c.bytes.length} >>\nstream\n`);
      put(c.bytes);
      put('\nendstream');
    }),
  );
  const xref = length;
  put(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let n = 1; n < total; n++) put(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** One card as a JPEG on white (a JPEG has no see-through corners; the cutting line goes round them). */
async function cardJpeg(info: IdCardInfo): Promise<Jpeg> {
  const card = await drawIdCard(info);
  const canvas = document.createElement('canvas');
  canvas.width = card.width;
  canvas.height = card.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(card, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
  if (!blob) throw new Error('could not create the image');
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
}

/** Saves the cards as one PDF named `fileName` (at most `MAX_CARDS`; the caller says so first). */
export async function saveIdCards(infos: IdCardInfo[], fileName: string, layout: CardLayout = 'A4'): Promise<void> {
  if (infos.length > MAX_CARDS) throw new Error(`at most ${MAX_CARDS} cards`);
  const cards: Jpeg[] = [];
  // One at a time: a hundred canvases at once would hold a lot of memory on a phone.
  for (const info of infos) cards.push(await cardJpeg(info));
  const pdf = cardSheetPdf(cards, fileName.replace(/\.pdf$/, ''), layout);
  const url = URL.createObjectURL(new Blob([pdf as BlobPart], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
