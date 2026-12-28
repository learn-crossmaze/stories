// What the TDS page reads (docs/TDS.md §3, §6, §7): the year's deductions by quarter, month and section with the
// challans and returns, the vendors over a section's limit, the advice the payment form shows, and the quarter's
// workbook for the CA. A deduction is shown to those who see TDS at its branch (head office's payroll: every branch);
// a challan to those who see all of its branches; the returns, the vendors' yearly figures and the workbook, which are
// the organisation's as a whole (one TAN), to those who see TDS for every branch.
import { z } from 'zod';

import { recordAuditNow } from '../core/audit.js';
import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { ALL_BRANCHES, coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { dateKeyIST } from '../core/time.js';
import { vendorYearRef, vendorYearsCol } from '../expenses/payments.js';
import { idsRef, profileRef, statutoryIds } from '../hr/model.js';
import { type Vendor, vendorsCol } from '../purchasing/model.js';
import { type Challan } from './challans.js';
import { branchNames, challansCol, coversPlace, type Deduction, deductionsOfYear, returnsCol } from './deductions.js';
import { type TdsReturn } from './returns.js';
import {
  depositDueDate,
  FORMS,
  fyMonths,
  fyOf,
  isFy,
  lateInterestRupees,
  overLimit,
  QUARTERS,
  type Quarter,
  quarterBounds,
  quarterOf,
  returnDueDate,
  sectionForVendor,
  type TdsSection,
} from './rules.js';
import { readTdsSettings } from './settings.js';

const fy = z.string().refine(isFy, 'must be a financial year like 2026-27');
const today = () => dateKeyIST(new Date());

/** A deduction as the page lists it: its branch's name, and the interest for depositing late (whole rupees, an estimate). */
function rowOf(d: Deduction, names: Map<string | null, string>, on: string) {
  const depositedOn = d.challan?.depositedOn ?? null;
  return {
    ...d,
    branchName: names.get(d.branchId) ?? '',
    overdue: !d.challan && on > d.dueOn,
    interestRupees: lateInterestRupees(d.tdsMinor, d.date, depositedOn ?? on),
  };
}
export type DeductionRow = ReturnType<typeof rowOf>;

interface VendorYear {
  vendorId: string;
  name: string;
  pan: string | null;
  nri: boolean;
  baseMinor: number;
  tdsMinor: number;
  months?: Record<string, number>;
  sections?: Record<string, { baseMinor: number; tdsMinor: number }>;
}

/** The section a vendor's year is held against: the one most of its TDS went under, else the one its work tags suggest. */
function sectionOfYear(sections: readonly TdsSection[], y: VendorYear, tags: readonly string[]): TdsSection | null {
  const used = Object.entries(y.sections ?? {}).sort((a, b) => b[1].baseMinor - a[1].baseMinor);
  for (const [code] of used) {
    const s = sections.find((x) => x.code === code);
    if (s) return s;
  }
  return sectionForVendor(sections, { tags, nri: y.nri });
}

/** Vendors whose year is over a section's limit with less TDS than it comes to, and those nearing the yearly limit. */
export function limitWarnings(sections: readonly TdsSection[], years: VendorYear[], tagsOf: Map<string, string[]>) {
  const out: {
    vendorId: string;
    name: string;
    pan: string | null;
    section: string;
    limit: 'YEAR' | 'MONTH' | 'NEAR';
    limitMinor: number;
    paidMinor: number;
    tdsMinor: number;
    expectedMinor: number;
    shortMinor: number;
  }[] = [];
  for (const y of years) {
    if (y.baseMinor <= 0) continue;
    const s = sectionOfYear(
      sections.filter((x) => x.active),
      y,
      tagsOf.get(y.vendorId) ?? [],
    );
    if (!s) continue;
    const over = overLimit(s, y.pan, { yearMinor: y.baseMinor, tdsMinor: y.tdsMinor, months: y.months ?? {} });
    const base = { vendorId: y.vendorId, name: y.name, pan: y.pan, section: s.code, paidMinor: y.baseMinor, tdsMinor: y.tdsMinor };
    if (over && over.shortMinor > 0) {
      out.push({ ...base, limit: over.limit, limitMinor: over.limit === 'YEAR' ? s.perYearMinor : s.perMonthMinor, expectedMinor: over.expectedMinor, shortMinor: over.shortMinor });
    } else if (!over && s.perYearMinor > 0 && y.baseMinor * 5 >= s.perYearMinor * 4) {
      // Within a fifth of the yearly limit: the next payments may take it over.
      out.push({ ...base, limit: 'NEAR', limitMinor: s.perYearMinor, expectedMinor: 0, shortMinor: 0 });
    }
  }
  return out.sort((a, b) => b.shortMinor - a.shortMinor || b.paidMinor - a.paidMinor);
}

/**
 * The year on the TDS page: the deductor, each quarter's figures and returns, the TDS by month and section, the
 * deductions, the challans and the vendors over a limit, each as far as the caller sees.
 */
export const overview = query('tds-overview', z.strictObject({ orgId: id, fy }), async ({ actor, input }) => {
  const { perms, branchIds: scope } = await actor.permissions(input.orgId);
  if (!perms.has('tds.view')) throw errors.forbidden();
  const all = coversBranch(scope, ALL_BRANCHES);
  const on = today();
  const [names, settings] = await Promise.all([branchNames(input.orgId), readTdsSettings(input.orgId)]);
  const [deductions, challanSnap, returnSnap, yearSnap, vendors] = await Promise.all([
    deductionsOfYear(input.orgId, input.fy, names),
    challansCol(input.orgId).where('fys', 'array-contains', input.fy).get(),
    all ? returnsCol(input.orgId).where('fy', '==', input.fy).get() : Promise.resolve(null),
    all ? vendorYearsCol(input.orgId).where('fy', '==', input.fy).get() : Promise.resolve(null),
    all ? vendorsCol(input.orgId).select('tags').get() : Promise.resolve(null),
  ]);
  const rows = deductions.filter((d) => coversPlace(scope, d.branchId)).map((d) => rowOf(d, names, on));
  const filed = new Map((returnSnap?.docs ?? []).map((r) => [r.id, r.data() as TdsReturn]));
  const quarters = QUARTERS.map((q) => {
    const inQ = rows.filter((r) => r.quarter === q);
    const sum = (list: DeductionRow[]) => list.reduce((s, r) => s + r.tdsMinor, 0);
    const pending = inQ.filter((r) => !r.challan);
    return {
      quarter: q,
      ...quarterBounds(input.fy, q),
      deductedMinor: sum(inQ),
      depositedMinor: sum(inQ.filter((r) => r.challan)),
      toDepositMinor: sum(pending),
      overdue: pending.filter((r) => r.overdue).length,
      returns: FORMS.map((form) => {
        const r = filed.get(`${input.fy}_Q${q}_${form}`);
        return { form, deductions: inQ.filter((x) => x.form === form).length, dueOn: returnDueDate(input.fy, q), filedOn: r?.filedOn ?? null, token: r?.token ?? null, history: r?.history ?? [] };
      }),
    };
  });
  const months = fyMonths(input.fy).map((month) => {
    const inM = rows.filter((r) => r.month === month);
    const bySection: Record<string, number> = {};
    for (const r of inM) bySection[r.section] = (bySection[r.section] ?? 0) + r.tdsMinor;
    return {
      month,
      dueOn: depositDueDate(`${month}-01`),
      tdsMinor: inM.reduce((s, r) => s + r.tdsMinor, 0),
      toDepositMinor: inM.filter((r) => !r.challan).reduce((s, r) => s + r.tdsMinor, 0),
      bySection,
    };
  });
  const challans = challanSnap.docs
    .map((c) => ({ id: c.id, ...(c.data() as Challan) }))
    .filter((c) => c.branchIds.every((b) => coversPlace(scope, b)))
    .map((c) => ({ ...c, mine: c.recordedBy.uid === actor.uid }))
    .sort((a, b) => b.depositedOn.localeCompare(a.depositedOn) || b.number.localeCompare(a.number));
  const tagsOf = new Map((vendors?.docs ?? []).map((v) => [v.id, (v.get('tags') as string[] | undefined) ?? []]));
  const warnings = yearSnap
    ? limitWarnings(
        settings.sections,
        yearSnap.docs.map((d) => d.data() as VendorYear),
        tagsOf,
      )
    : null;
  const manage = perms.has('tds.manage');
  return {
    fy: input.fy,
    today: on,
    deductor: { name: settings.deductor.name, tan: settings.deductor.tan, pan: settings.deductor.pan },
    quarters,
    months,
    deductions: rows,
    challans,
    warnings,
    can: { manage, manageAll: manage && all, workbook: all, changeAnyChallan: perms.has('finance.manageAll') },
  };
});

/**
 * What the payment form shows about TDS for a vendor (docs/TDS.md §3): the sections, the one its work tags suggest,
 * what it was paid so far in the year and the month, and the TDS deducted, so the form offers the rate and amount
 * and says when a limit is crossed. For those who pay bills at the branch.
 */
export const payAdvice = query(
  'tds-payAdvice',
  z.strictObject({ orgId: id, branchId: id, vendorId: id.nullable(), paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)') }),
  async ({ actor, input }) => {
    if (!(await actor.can('expenses.pay', input.orgId, input.branchId))) throw errors.forbidden();
    const settings = await readTdsSettings(input.orgId);
    const sections = settings.sections.filter((s) => s.active);
    if (!input.vendorId) return { sections, suggested: null, vendor: null, soFar: { yearMinor: 0, monthMinor: 0, tdsMinor: 0, bySection: {} } };
    const [vendor, year] = await Promise.all([vendorsCol(input.orgId).doc(input.vendorId).get(), vendorYearRef(input.orgId, input.vendorId, fyOf(input.paidOn)).get()]);
    if (!vendor.exists) throw errors.notFound('Vendor');
    const v = vendor.data() as Vendor;
    const y = year.exists ? (year.data() as VendorYear) : null;
    const suggested = y ? sectionOfYear(sections, y, v.tags ?? []) : sectionForVendor(sections, { tags: v.tags ?? [], nri: !!v.nri });
    return {
      sections,
      suggested: suggested?.code ?? null,
      vendor: { id: vendor.id, name: v.name, pan: v.pan ?? null, nri: !!v.nri, tags: v.tags ?? [] },
      soFar: {
        yearMinor: y?.baseMinor ?? 0,
        monthMinor: y?.months?.[input.paidOn.slice(0, 7)] ?? 0,
        tdsMinor: y?.tdsMinor ?? 0,
        bySection: Object.fromEntries(Object.entries(y?.sections ?? {}).map(([k, s]) => [k, s.baseMinor])),
      },
    };
  },
);

/** "ABCDE1234F" kept whole; a PAN the caller may not see whole: its last four characters behind Xs. */
const maskedPan = (last4: string | null | undefined) => (last4 ? `XXXXXX${last4}` : null);

/**
 * The quarter's workbook for the CA (docs/TDS.md §6): the deductor, the deductions of each return with their challans,
 * the challans, what is not deposited yet with the interest it is running up, and for 24Q each employee's salary TDS
 * (to those who see every payslip; the whole PAN to those who see employees' private details). For all branches;
 * audited, as an export.
 */
export const workbook = query('tds-workbook', z.strictObject({ orgId: id, fy, quarter: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]) }), async ({ actor, input }) => {
  if (!(await actor.can('tds.view', input.orgId, ALL_BRANCHES))) throw errors.forbidden();
  const q = input.quarter as Quarter;
  const on = today();
  const [names, settings, payslipsAll, privateData] = await Promise.all([
    branchNames(input.orgId),
    readTdsSettings(input.orgId),
    actor.can('payslips.viewAll', input.orgId, ALL_BRANCHES),
    actor.can('employees.privateData', input.orgId, ALL_BRANCHES),
  ]);
  const period = `${input.fy}/Q${q}`;
  const [deductions, challanSnap, returnSnap] = await Promise.all([
    deductionsOfYear(input.orgId, input.fy, names),
    challansCol(input.orgId).where('periods', 'array-contains', period).get(),
    returnsCol(input.orgId).where('fy', '==', input.fy).get(),
  ]);
  const rows = deductions.filter((d) => d.quarter === q).map((d) => rowOf(d, names, on));
  const challans = challanSnap.docs.map((c) => ({ id: c.id, ...(c.data() as Challan) })).filter((c) => c.status === 'RECORDED');
  const challanById = new Map(challans.map((c) => [c.id, c]));
  const deposit = rows.map((r) => {
    const c = r.challan ? challanById.get(r.challan.id) : undefined;
    return { key: r.key, bsrCode: c?.bsrCode ?? null, serial: c?.serial ?? null, depositedOn: c?.depositedOn ?? null };
  });
  // 24Q's annexure: each employee's salary TDS in the quarter's approved runs.
  const runIds = new Set(rows.filter((r) => r.kind === 'SALARY').map((r) => r.key.slice(2)));
  let employees: { runId: string; month: string; branchName: string; employeeId: string; code: string; name: string; pan: string | null; grossRupees: number; tdsRupees: number }[] | null = null;
  if (payslipsAll && runIds.size) {
    const months = fyMonths(input.fy).filter((m) => quarterOf(m) === q);
    const slips = await db.collection(`orgs/${input.orgId}/payslips`).where('month', 'in', months).get();
    const mine = slips.docs.filter((s) => runIds.has(s.get('runId') as string) && s.get('published') === true && ((s.get('tds') as number | undefined) ?? 0) > 0);
    const ids = [...new Set(mine.map((s) => s.get('employeeId') as string))];
    // The full PAN lives in private/ids; a profile written before the numbers were kept apart may still hold it.
    const [held, profiles] =
      privateData && ids.length
        ? await Promise.all([db.getAll(...ids.map((e) => idsRef(input.orgId, e)), { fieldMask: ['pan'] }), db.getAll(...ids.map((e) => profileRef(input.orgId, e)), { fieldMask: ['pan'] })])
        : [[], []];
    const panOf = new Map(held.map((h, i) => [ids[i], statutoryIds(h, profiles[i]).pan]));
    employees = mine
      .map((s) => ({
        runId: s.get('runId') as string,
        month: s.get('month') as string,
        branchName: names.get((s.get('branchId') as string | null) ?? null) ?? '',
        employeeId: s.get('employeeId') as string,
        code: (s.get('employeeCode') as string | undefined) ?? '',
        name: (s.get('employeeName') as string | undefined) ?? '',
        pan: panOf.get(s.get('employeeId') as string) ?? maskedPan(s.get('panLast4') as string | undefined),
        grossRupees: (s.get('gross') as number | undefined) ?? 0,
        tdsRupees: (s.get('tds') as number | undefined) ?? 0,
      }))
      .sort((a, b) => a.month.localeCompare(b.month) || a.name.localeCompare(b.name));
  }
  const returns = FORMS.map((form) => {
    const r = returnSnap.docs.find((d) => d.id === `${input.fy}_Q${q}_${form}`)?.data() as TdsReturn | undefined;
    return { form, deductions: rows.filter((x) => x.form === form).length, dueOn: returnDueDate(input.fy, q), filedOn: r?.filedOn ?? null, token: r?.token ?? null };
  });
  actor.assertDecided();
  await recordAuditNow({ actorUid: actor.uid, actorEmail: actor.email }, input.orgId, {
    action: 'tds.exported',
    entityType: 'tdsReturn',
    entityId: `${input.fy}_Q${q}`,
    after: { quarter: `${input.fy} Q${q}`, deductions: rows.length, challans: challans.length, employees: employees?.length ?? null },
  });
  return {
    deductor: settings.deductor,
    fy: input.fy,
    quarter: q,
    ...quarterBounds(input.fy, q),
    generatedOn: on,
    returns,
    deductions: rows,
    deposit,
    challans,
    employees,
    fullPans: privateData,
  };
});
