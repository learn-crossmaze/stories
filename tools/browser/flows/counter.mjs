// Browser flows at the counter (tools/browser/e2e.mjs): signing in, the dashboard, members and their payments, the
// desk, reservations and home deliveries. Each makes or picks its own records, so it runs alone or with the others.
import { randomInt } from 'node:crypto';

import { dismissGreetings, findDocs, signIn, until } from '../kit.mjs';

const CORP = 'orgs/seed-corporate';
const CENTRAL = 'seed-central';
const dialog = (page) => page.getByRole('dialog').last();

/** A member of the demo data by name. */
async function member(s, fullName) {
  const [m] = await findDocs(s, CORP, 'members', { fullName });
  if (!m) throw new Error(`the demo data has no member ${fullName} (npm run seed)`);
  return m;
}

/** A copy on the shelf at Central, not one another flow may have taken (`skip`). */
async function shelfCopy(s, skip = []) {
  const copies = await findDocs(s, CORP, 'copies', { currentBranchId: CENTRAL, status: 'AVAILABLE' }, 100);
  const c = copies.find((x) => !skip.includes(x.bookId) && x.locationId);
  if (!c) throw new Error('no copy on the shelf at Central');
  return c;
}

export const flows = [
  {
    name: 'console: a librarian signs in and lands on the dashboard',
    async run({ open, s, step }) {
      step('open the sign-in page');
      const page = await open(null, '/sign-in');
      step('sign in');
      await signIn(page, s, 'librarian');
      step('the dashboard');
      await page.getByRole('heading', { level: 1 }).first().waitFor();
      if (new URL(page.url()).pathname === '/sign-in') throw new Error('still on the sign-in page');
      await page.getByRole('navigation').first().waitFor();
    },
  },
  {
    name: "dashboard: the Branch Owner's day at a glance",
    async run({ open, step }) {
      step('open the dashboard');
      const page = await open('owner', '/admin');
      await dismissGreetings(page);
      step('the figures of the branch');
      await page.getByRole('heading', { name: /^Today at StoryMaze Central/ }).waitFor();
      await page.getByRole('heading', { name: /^Members at StoryMaze Central/ }).waitFor();
    },
  },
  {
    name: 'members: register a member',
    async run({ open, s, step }) {
      const name = `Browser Check ${randomInt(1e6)}`;
      step('open Members');
      const page = await open('librarian', '/ops/members');
      step('fill in the form');
      await page.getByRole('button', { name: 'Register member' }).click();
      const form = dialog(page);
      await form.getByLabel('Full name').fill(name);
      await form.getByLabel('Date of birth').fill('1991-06-15');
      await form.getByLabel('Mobile').fill(`9${randomInt(100_000_000, 999_999_999)}`);
      await form.getByRole('button', { name: 'Register member' }).click();
      step('the member is kept');
      await until(async () => (await findDocs(s, CORP, 'members', { fullName: name })).length === 1, `${name} saved`);
      const [m] = await findDocs(s, CORP, 'members', { fullName: name });
      if (m.homeBranchId !== CENTRAL) throw new Error(`registered at ${m.homeBranchId}, not the librarian's branch`);
      step('the plan chooser opens next');
      await page.getByRole('dialog').filter({ hasText: /plan/i }).last().waitFor();
    },
  },
  {
    name: 'payments: take a payment at the counter for a plan waiting to be paid',
    async run({ open, s, step }) {
      const neel = await member(s, 'Neel Shah');
      const [sub] = await findDocs(s, CORP, 'subscriptions', { memberId: neel.id, status: 'PENDING_PAYMENT' });
      if (!sub) throw new Error("Neel Shah's plan is not waiting for payment (npm run seed)");
      step("open the member's page");
      const page = await open('librarian', `/ops/members/${neel.id}`);
      step('record the payment in cash');
      await page.getByRole('button', { name: 'Record payment' }).first().click();
      const form = dialog(page);
      await form.getByLabel('Payment method').selectOption({ label: 'Cash' });
      await form.getByRole('button', { name: /^Record payment|^Take payment/ }).click();
      step('the subscription is active');
      await until(async () => (await findDocs(s, CORP, 'subscriptions', { memberId: neel.id, status: 'ACTIVE' })).length === 1, 'the subscription active');
      const paid = await findDocs(s, CORP, 'payments', { subscriptionId: sub.id });
      if (!paid.some((p) => p.method === 'OFFLINE_CASH')) throw new Error('no cash payment kept for the subscription');
    },
  },
  {
    name: 'desk: issue a book and take it back',
    async run({ open, s, step }) {
      // Asha's plan takes 4 books at a time; she has 2.
      const asha = await member(s, 'Asha Rao');
      const copy = await shelfCopy(s);
      step('open the desk and find the member');
      const page = await open('librarian', '/ops/desk');
      const find = page.getByLabel('Member', { exact: true });
      await find.fill(asha.code);
      await find.press('Enter');
      await page.getByRole('heading', { name: 'Asha Rao' }).first().waitFor();
      step('scan the book and issue it');
      const scan = page.getByLabel('Scan a book to issue');
      await scan.fill(copy.barcode);
      await scan.press('Enter');
      await page.getByText(copy.code).first().waitFor();
      await page.getByRole('button', { name: /^Issue 1/ }).click();
      await until(async () => (await findDocs(s, CORP, 'copies', { code: copy.code }))[0]?.status === 'ISSUED', `${copy.code} on loan`);
      step('take it back in Quick return');
      await page.getByRole('tab', { name: 'Quick return' }).click();
      const back = page.getByLabel('Scan a returned book');
      await back.fill(copy.barcode);
      await back.press('Enter');
      await page.getByText(copy.code).first().waitFor();
      await page.getByRole('button', { name: /^Return 1/ }).click();
      await until(async () => (await findDocs(s, CORP, 'copies', { code: copy.code }))[0]?.status !== 'ISSUED', `${copy.code} back`);
    },
  },
  {
    name: 'reservations: reserve a title for a member, then cancel it',
    async run({ open, s, step }) {
      const ravi = await member(s, 'Ravi Kumar');
      const loans = await findDocs(s, CORP, 'loans', { memberId: ravi.id, status: 'ACTIVE' });
      const copy = await shelfCopy(
        s,
        loans.map((l) => l.bookId),
      );
      step('open Reservations');
      const page = await open('librarian', '/ops/reservations');
      step('reserve a title');
      await page.getByRole('button', { name: 'Reserve a title' }).click();
      const form = dialog(page);
      await form.getByLabel('Member').fill('Ravi');
      await form
        .getByRole('button', { name: /Ravi Kumar/ })
        .first()
        .click();
      await form.getByLabel('Book').fill(copy.bookTitle);
      await form
        .getByRole('button', { name: new RegExp(copy.bookTitle.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })
        .first()
        .click();
      await form
        .getByRole('button', { name: /^Reserve/ })
        .last()
        .click();
      const kept = async () => (await findDocs(s, CORP, 'reservations', { memberId: ravi.id, bookId: copy.bookId })).find((r) => ['WAITING', 'ALLOCATED'].includes(r.status));
      await until(async () => !!(await kept()), 'the reservation kept');
      const reservation = await kept();
      // The window stays open for another title until Done.
      await form.getByRole('button', { name: 'Done' }).click();
      step('cancel it');
      const row = page
        .getByRole('row')
        .filter({ hasText: copy.bookTitle })
        .or(page.locator('li, .card').filter({ hasText: copy.bookTitle }))
        .first();
      await row.getByRole('button', { name: 'Cancel reservation' }).click();
      const sure = dialog(page);
      await sure.getByRole('heading', { name: 'Cancel reservation?' }).waitFor();
      // The reason goes into the audit log, so the window asks for one.
      await sure.getByLabel('Reason').fill('The member asked to cancel.');
      await sure.getByRole('button', { name: 'Cancel reservation' }).click();
      await until(
        async () => (await findDocs(s, CORP, 'reservations', { memberId: ravi.id, bookId: copy.bookId })).find((r) => r.id === reservation.id)?.status === 'CANCELLED',
        'the reservation cancelled',
      );
    },
  },
  {
    name: 'deliveries: book a home delivery for a member',
    async run({ open, s, step }) {
      const asha = await member(s, 'Asha Rao');
      const before = (await findDocs(s, CORP, 'deliveries', { memberId: asha.id }, 100)).length;
      step('open Home delivery');
      const page = await open('librarian', '/ops/deliveries');
      // A member has one visit booked at a time: the demo data books one for Asha, so it is cancelled first.
      step("cancel Asha's booked visit");
      const card = page
        .locator('.card, li, tr')
        .filter({ hasText: asha.code })
        .filter({ has: page.getByRole('button', { name: 'Cancel delivery' }) })
        .first();
      if (await card.count()) {
        await card.getByRole('button', { name: 'Cancel delivery' }).click();
        const sure = dialog(page);
        const reason = sure.getByRole('textbox').first();
        if (await reason.count()) await reason.fill('Booked again by the browser check');
        await sure
          .getByRole('button', { name: /Cancel delivery|Yes|OK/ })
          .last()
          .click();
        await until(async () => !(await findDocs(s, CORP, 'deliveries', { memberId: asha.id, status: 'BOOKED' })).length, 'the visit cancelled');
      }
      step('book a new delivery');
      await page.getByRole('button', { name: 'New delivery' }).click();
      const form = dialog(page);
      const find = form.getByLabel('Member', { exact: true });
      await find.fill(asha.code);
      await find.press('Enter');
      await form.getByText(asha.code).first().waitFor();
      await form.getByRole('button', { name: 'New delivery' }).click();
      step('the delivery is kept');
      await until(async () => (await findDocs(s, CORP, 'deliveries', { memberId: asha.id }, 100)).length > before, 'a new delivery for Asha');
    },
  },
];
