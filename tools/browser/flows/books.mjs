// Browser flows of the collection (tools/browser/e2e.mjs): receiving books from a supplier's invoice, as a PDF and as
// a photo. The invoice is drawn here, with new ISBNs every time, so nothing waits in the repository or in the demo data.
import { randomInt } from 'node:crypto';

import { dismissGreetings, findDocs } from '../kit.mjs';

const CORP = 'orgs/seed-corporate';
const PAGE = '/ops/books/bulk';

/** A new, valid ISBN-13. */
function isbn() {
  const body = `97989${String(randomInt(1e7)).padStart(7, '0')}`;
  const sum = [...body].reduce((n, d, i) => n + Number(d) * (i % 2 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}

/** Two books bought at a discount: the price kept is what was paid. */
const books = () => [
  { isbn: isbn(), title: `The Lantern ${randomInt(1e5)}`, author: 'Meera Nair', mrp: 400, copies: 3, paid: 260 },
  { isbn: isbn(), title: `Paper Boats ${randomInt(1e5)}`, author: 'R. K. Iyer', mrp: 250, copies: 2, paid: 162.5 },
];

const invoice = (list) => `<!doctype html><meta charset="utf-8"><style>
  body { font: 15px Arial, sans-serif; margin: 40px; background: #fff; color: #000 } table { width: 100%; border-collapse: collapse; margin-top: 24px }
  td, th { border: 1px solid #000; padding: 8px 10px; text-align: left }
</style><h2>Kaveri Book Distributors</h2><p>GSTIN: 29ABCDE1234F1Z5 · Ph: 98450 12345</p><p>Tax invoice KBD/2026/0417</p>
<table><tr><th>Sr</th><th>ISBN</th><th>Title</th><th>Author</th><th>HSN</th><th>Qty</th><th>MRP</th><th>Disc %</th><th>Amount</th></tr>
${list.map((b, i) => `<tr><td>${i + 1}</td><td>${b.isbn}</td><td>${b.title}</td><td>${b.author}</td><td>49011010</td><td>${b.copies}</td><td>${b.mrp}.00</td><td>35</td><td>${(b.copies * b.paid).toFixed(2)}</td></tr>`).join('')}
<tr><td></td><td></td><td>Total</td><td></td><td></td><td>${list.reduce((n, b) => n + b.copies, 0)}</td><td></td><td></td><td>${list.reduce((n, b) => n + b.copies * b.paid, 0).toFixed(2)}</td></tr></table>`;

/** The invoice drawn by the browser itself: as a PDF, or as a picture of the page. */
async function drawn(browser, list, as) {
  const context = await browser.newContext({ viewport: { width: 900, height: 600 }, deviceScaleFactor: 2 });
  try {
    const page = await context.newPage();
    await page.setContent(invoice(list));
    return as === 'pdf' ? await page.pdf({ format: 'A4' }) : await page.screenshot({ type: 'png' });
  } finally {
    await context.close();
  }
}

/** Chooses the file, and checks that what was read is what is printed. */
async function readBack(page, file, list) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Add from an invoice or Excel' }).click()]);
  await chooser.setFiles(file);
  const check = page.getByRole('dialog', { name: 'Check what was read' });
  // The first photo waits for its reader to load.
  await check.waitFor({ timeout: 90_000 });
  for (const [i, b] of list.entries()) {
    for (const [label, want] of [
      ['ISBN', b.isbn],
      ['Copies', String(b.copies)],
      ['Price per copy', String(b.paid)],
    ]) {
      const got = await check.getByLabel(`${label}, line ${i + 1}`, { exact: true }).inputValue();
      if (got !== want) throw new Error(`line ${i + 1}: ${label} was read as "${got}", not "${want}"`);
    }
  }
  return check;
}

export const flows = [
  {
    name: 'books: receive a delivery from its invoice (PDF)',
    async run({ open, s, step, browser }) {
      const list = books();
      const pdf = await drawn(browser, list, 'pdf');
      step('from the Inventory page to Receive books');
      const page = await open('owner', '/ops/inventory');
      await dismissGreetings(page);
      await page.getByRole('link', { name: 'Add from an invoice' }).click();
      await page.waitForURL((u) => u.pathname === PAGE);
      step('choose the invoice and check what was read');
      const check = await readBack(page, { name: 'invoice.pdf', mimeType: 'application/pdf', buffer: pdf }, list);
      await check.getByText('5 copies here, the same as the total on the invoice.').waitFor();
      if ((await findDocs(s, '', 'books', { isbn: list[0].isbn })).length) throw new Error('a title was added before anyone confirmed it');
      await check.getByRole('button', { name: 'Add 2 titles (5 copies) to the list' }).click();
      step('receive the books');
      const receive = page.getByRole('button', { name: 'Receive 5 copies' });
      await receive.waitFor({ timeout: 60_000 });
      await receive.click();
      await page.getByText(/^Received 5 copies of 2 titles/).waitFor();
      step('the titles and their copies are kept, at the price paid');
      for (const b of list) {
        const [book] = await findDocs(s, '', 'books', { isbn: b.isbn });
        if (!book) throw new Error(`${b.title} is not in the catalogue`);
        const copies = await findDocs(s, CORP, 'copies', { bookId: book.id });
        if (copies.length !== b.copies) throw new Error(`${b.title}: ${copies.length} copies, not ${b.copies}`);
        if (copies.some((c) => c.acquisitionCostMinor !== b.paid * 100)) throw new Error(`${b.title}: the price kept is not what was paid`);
      }
      step('the same invoice again asks first');
      const again = await readBack(page, { name: 'invoice.pdf', mimeType: 'application/pdf', buffer: pdf }, list);
      await again.getByText(/Adding it again counts every copy twice/).waitFor();
      if (await again.getByRole('button', { name: /to the list$/ }).isEnabled()) throw new Error('the same invoice could be added again without a word');
    },
  },
  {
    name: 'books: read a photo of an invoice',
    async run({ open, step, browser }) {
      const list = books();
      const photo = await drawn(browser, list, 'photo');
      step('open Receive books');
      const page = await open('owner', PAGE);
      await dismissGreetings(page);
      const outside = [];
      page.on('request', (r) => {
        const u = new URL(r.url());
        if (['http:', 'https:'].includes(u.protocol) && u.hostname !== new URL(page.url()).hostname) outside.push(u.host);
      });
      step('choose the photo and check what was read');
      const check = await readBack(page, { name: 'invoice.png', mimeType: 'image/png', buffer: photo }, list);
      await check.getByText(/^Read from a photo or a scan/).waitFor();
      if (outside.length) throw new Error(`reading the photo asked other computers: ${[...new Set(outside)].join(', ')}`);
    },
  },
];
