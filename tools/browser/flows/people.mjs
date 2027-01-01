// Browser flows for staff (tools/browser/e2e.mjs): checking in, leave from asking to approval, and payroll from
// being sent back to being worked out again. Each picks its own day or record, so it runs alone or with the others.
import { findDocs, until } from '../kit.mjs';

const CORP = 'orgs/seed-corporate';
const CENTRAL = 'seed-central';
const dialog = (page) => page.getByRole('dialog').last();

/** An employee of the demo data by their sign-in email. */
async function employee(s, email) {
  const [e] = await findDocs(s, CORP, 'employees', { email });
  if (!e) throw new Error(`the demo data has no employee ${email} (npm run seed)`);
  return e;
}

/**
 * A working day (YYYY-MM-DD) a few days ahead of today in India that the employee has asked for no leave on and that
 * is not a holiday, so the flow can apply again on a stack it has run on before. In this year, the one the demo data
 * credited leave for: when December has no such day left, one that has just passed.
 */
async function freeDay(s, who) {
  const asked = (await findDocs(s, CORP, 'leaveRequests', { employeeId: who.id }, 200)).filter((r) => !['CANCELLED', 'REJECTED'].includes(r.status));
  const holidays = new Set((await findDocs(s, CORP, 'holidays', {}, 500)).map((h) => h.date));
  const today = Date.now() + 5.5 * 3600_000;
  const year = new Date(today).getUTCFullYear();
  const ahead = Array.from({ length: 58 }, (_, i) => i + 2);
  const past = Array.from({ length: 20 }, (_, i) => -1 - i);
  for (const away of [...ahead, ...past]) {
    const d = new Date(today + away * 86_400_000);
    if (d.getUTCFullYear() !== year) continue;
    const day = d.toISOString().slice(0, 10);
    if (d.getUTCDay() === 0 || holidays.has(day)) continue;
    if (asked.some((r) => r.from <= day && day <= r.to)) continue;
    return day;
  }
  throw new Error('no free working day this year in the next two months or the last three weeks');
}

/** Central's payroll run of the month the demo data prepared. */
async function centralRun(s, month) {
  const runs = await findDocs(s, CORP, 'payrollRuns', month ? { branchId: CENTRAL, month } : { branchId: CENTRAL }, 20);
  return runs.find((r) => month || ['SUBMITTED', 'DRAFT'].includes(r.status));
}

export const flows = [
  {
    name: 'attendance: an employee checks in',
    async run({ open, step }) {
      step('open My attendance');
      const page = await open('employee', '/me/attendance');
      const checkIn = page.getByRole('button', { name: 'Check in' }).first();
      const checkOut = page.getByRole('button', { name: 'Check out' }).first();
      await checkIn.or(checkOut).first().waitFor();
      step('check in');
      // A stack this flow has run on before keeps today's check-in: the page then offers to check out.
      if (await checkIn.isVisible()) await checkIn.click();
      await checkOut.waitFor();
    },
  },
  {
    name: 'leave: an employee applies and a senior approves',
    async run({ open, s, step }) {
      const esha = await employee(s, 'employee@stories.test');
      const day = await freeDay(s, esha);
      step('apply for leave');
      const mine = await open('employee', '/me/leave');
      await mine.getByRole('button', { name: 'Apply for leave' }).click();
      const form = dialog(mine);
      await form.getByLabel('Type').selectOption({ label: 'Casual leave' });
      await form.getByLabel('From').fill(day);
      await form.getByLabel('To').fill(day);
      await form.getByLabel('Reason').fill('Family function');
      await form.getByRole('button', { name: 'Apply for leave' }).click();
      const asked = async () => (await findDocs(s, CORP, 'leaveRequests', { employeeId: esha.id, from: day })).find((r) => r.status === 'PENDING');
      await until(async () => !!(await asked()), `the leave for ${day} waiting`);
      const request = await asked();
      step('approve it');
      const page = await open('senior', '/admin/leave');
      await page.getByRole('button', { name: 'Approve leave for Esha Employee' }).first().waitFor();
      // The demo data has Esha waiting on other days too: approve the row whose box is for this request.
      const rows = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Approve leave for Esha Employee' }) });
      const n = await rows.count();
      let row = null;
      for (let i = 0; i < n && !row; i++) {
        const text = await rows.nth(i).innerText();
        if (text.includes('Family function') || text.includes(day) || text.includes(new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })))
          row = rows.nth(i);
      }
      if (!row) throw new Error(`no row for the leave on ${day}`);
      await row.getByRole('button', { name: 'Approve leave for Esha Employee' }).click();
      await dialog(page)
        .getByRole('button', { name: /^Approve/ })
        .last()
        .click();
      await until(async () => (await findDocs(s, CORP, 'leaveRequests', { employeeId: esha.id, from: day })).some((r) => r.id === request.id && r.status === 'APPROVED'), 'the leave approved');
    },
  },
  {
    name: 'payroll: a run sent back is worked out again',
    async run({ open, s, step }) {
      const run = await centralRun(s);
      if (!run) throw new Error('the demo data has no payroll run waiting at Central (npm run seed)');
      if (run.status === 'SUBMITTED') {
        step('Finance sends the run back');
        const page = await open('finance', '/admin/payroll');
        await page.getByRole('button', { name: 'Send back' }).click();
        const why = dialog(page);
        await why.getByRole('textbox').first().fill('Please check the leave days again.');
        await why.getByRole('button', { name: 'Send back' }).last().click();
        await until(async () => (await centralRun(s, run.month))?.status === 'DRAFT', 'the run back in draft');
      }
      step('HR prepares it again');
      const page = await open('hr', '/admin/payroll');
      await page.getByRole('button', { name: 'Prepare again' }).click();
      await until(async () => {
        const now = await centralRun(s, run.month);
        return now?.status === 'DRAFT' && now.prepareId !== run.prepareId;
      }, 'the run worked out again');
      step('the figures to check');
      await page
        .getByRole('button', { name: /^View payslip for Esha Employee/ })
        .first()
        .waitFor();
      await page.getByRole('button', { name: 'Submit for approval' }).waitFor();
    },
  },
];
