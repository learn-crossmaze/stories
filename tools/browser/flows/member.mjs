// Browser flows in the member area (storiesforall.in/account; tools/browser/e2e.mjs): signing in, browsing the
// collection and reserving a title, and the member's books and payments.
import { findDocs, signIn, until } from '../kit.mjs';

const CORP = 'orgs/seed-corporate';
const CENTRAL = 'seed-central';

/** The demo member the guardian signs in for first (Asha Rao, whose guardian is the member account). */
async function asha(s) {
  const [m] = await findDocs(s, CORP, 'members', { fullName: 'Asha Rao' });
  if (!m) throw new Error('the demo data has no member Asha Rao (npm run seed)');
  return m;
}

export const flows = [
  {
    name: 'member area: a member signs in',
    async run({ open, s, step }) {
      step('open the sign-in page');
      const page = await open(null, '/account/sign-in');
      step('sign in');
      await signIn(page, s, 'member');
      step('the home page');
      await page.getByRole('heading', { level: 1, name: /^Hello/ }).waitFor();
      if (!new URL(page.url()).pathname.startsWith('/account')) throw new Error(`left the member area for ${page.url()}`);
    },
  },
  {
    name: 'member area: browse the books and reserve one',
    async run({ open, s, step }) {
      const me = await asha(s);
      const taken = new Set([
        ...(await findDocs(s, CORP, 'reservations', { memberId: me.id }, 100)).filter((r) => ['WAITING', 'ALLOCATED'].includes(r.status)).map((r) => r.bookId),
        ...(await findDocs(s, CORP, 'loans', { memberId: me.id }, 100)).filter((l) => l.status === 'ACTIVE').map((l) => l.bookId),
      ]);
      const copies = await findDocs(s, CORP, 'copies', { currentBranchId: CENTRAL, status: 'AVAILABLE' }, 200);
      const copy = copies.find((c) => !taken.has(c.bookId) && c.bookTitle);
      if (!copy) throw new Error('no title on the shelf at Central that Asha has not reserved or borrowed');
      step('find the book in Explore');
      const page = await open('member', '/account/explore');
      await page.getByRole('heading', { level: 1, name: 'Explore' }).waitFor();
      await page.getByRole('searchbox').fill(copy.bookTitle);
      const book = page.getByRole('button', { name: new RegExp(`^${copy.bookTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first();
      await book.click();
      step('reserve it');
      await page.getByRole('button', { name: 'Reserve', exact: true }).first().click();
      const sure = page.getByRole('dialog').last();
      if (await sure.isVisible().catch(() => false))
        await sure
          .getByRole('button', { name: /^Reserve/ })
          .last()
          .click();
      await until(async () => (await findDocs(s, CORP, 'reservations', { memberId: me.id, bookId: copy.bookId })).some((r) => ['WAITING', 'ALLOCATED'].includes(r.status)), 'the reservation kept');
      step('see it under My Books');
      const books = await open('member', '/account/my-books');
      await books.getByRole('heading', { name: 'Reservations' }).waitFor();
      await books.getByText(copy.bookTitle).first().waitFor();
    },
  },
  {
    name: 'member area: books borrowed now and payments made',
    async run({ open, s, step }) {
      const me = await asha(s);
      const [loan] = (await findDocs(s, CORP, 'loans', { memberId: me.id }, 50)).filter((l) => l.status === 'ACTIVE');
      if (!loan) throw new Error('the demo data has no book borrowed by Asha Rao (npm run seed)');
      step('books borrowed now');
      const page = await open('member', '/account/my-books');
      await page.getByRole('heading', { name: 'Borrowed now' }).waitFor();
      await page.getByText(loan.bookTitle).first().waitFor();
      step('payments');
      const money = await open('member', '/account/membership');
      await money.getByRole('heading', { name: 'Payments' }).waitFor();
      await money
        .getByRole('button', { name: /^Download receipt / })
        .first()
        .waitFor();
    },
  },
];
