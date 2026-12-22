// The quarter's workbook for the CA (docs/TDS.md §6): one Excel file, its sheets as LITMUS lays them out. A summary
// (deductor, TAN, PAN, the quarter, each section's figures, the returns), the deductee details of each return (26Q, 27Q,
// 24Q: the columns the return's deductee annexure asks; 24Q's by employee where the reader sees every payslip, else
// each payroll month's total), for 24Q each employee's salary TDS where the reader may see it,
// the challans, and what is not deposited yet with its interest. Server: functions/src/tds/queries.ts (workbook).
import type { Deduction, TdsForm, Workbook } from '../../data/tds';
import { type Cell, type Sheet } from '../../shared/xlsx';
import { tx } from '../../strings/tds';
import { inRupees } from '../exports';

const H = tx.book.cols;
const B = tx.book;
/** The PAN the return takes for a deductee without one. */
export const NO_PAN = 'PANNOTAVBL';

/** The file's name: TDS-<TAN or name>-<year>-Q<n>.xlsx. */
export const workbookName = (w: Pick<Workbook, 'deductor' | 'fy' | 'quarter'>) => `TDS-${w.deductor.tan || 'organisation'}-${w.fy}-Q${w.quarter}.xlsx`;

function summary(w: Workbook): Sheet {
  const rows: Cell[][] = [
    [B.deductor, w.deductor.name],
    [B.tan, w.deductor.tan || B.notEntered],
    [B.pan, w.deductor.pan || B.notEntered],
    [B.address, w.deductor.address],
    [B.responsible, w.deductor.responsible ? `${w.deductor.responsible}${w.deductor.designation ? `, ${w.deductor.designation}` : ''}` : ''],
    [B.fy, w.fy],
    [B.quarter, B.quarterText(w.quarter, w.from, w.to)],
    [B.madeOn, w.generatedOn],
    [],
    [H.section, B.deductions, B.amountPaid, B.tds, B.deposited, B.notDeposited],
  ];
  const sections = [...new Set(w.deductions.map((d) => d.section))].sort();
  for (const s of sections) {
    const list = w.deductions.filter((d) => d.section === s);
    const sum = (l: Deduction[], k: 'amountMinor' | 'tdsMinor') => inRupees(l.reduce((t, d) => t + d[k], 0));
    rows.push([
      s,
      list.length,
      sum(list, 'amountMinor'),
      sum(list, 'tdsMinor'),
      sum(
        list.filter((d) => d.challan),
        'tdsMinor',
      ),
      sum(
        list.filter((d) => !d.challan),
        'tdsMinor',
      ),
    ]);
  }
  const headAt = rows.length + 2;
  rows.push([], [B.returnCol, B.deductions, B.dueBy, B.filedOn, B.token]);
  for (const r of w.returns) rows.push([r.form, r.deductions, r.dueOn, r.filedOn ?? B.notFiled, r.token ?? '']);
  return { name: B.summary, rows, boldRows: [10, headAt], widths: [22, 40, 16, 16, 16, 18] };
}

/**
 * 24Q's deductee details: one line per employee and month where the reader sees every payslip (the return's annexure
 * lists employees), else one line per payroll month and branch, named as the month's total, with no PAN (it is no one's).
 */
function salaryDeductees(w: Workbook): Sheet {
  const dep = new Map(w.deposit.map((d) => [d.key, d]));
  const runs = new Map(w.deductions.filter((d) => d.form === '24Q').map((d) => [d.key, d]));
  const head: Cell[] = [H.sr, H.section, H.pan, H.name, H.paidOn, H.amount, H.tax, H.surcharge, H.cess, H.total, H.deductedOn, H.depositedOn, H.bsr, H.serial, H.payment, H.branch];
  const line = (i: number, run: Deduction, pan: string, name: string, amount: number, tds: number): Cell[] => {
    const c = dep.get(run.key);
    return [i + 1, run.section, pan, name, run.date, amount, tds, 0, 0, tds, run.date, c?.depositedOn ?? '', c?.bsrCode ?? '', c?.serial ?? '', run.number, run.branchName];
  };
  const perEmployee = (w.employees ?? []).filter((e) => runs.has(`R_${e.runId}`));
  if (perEmployee.length) {
    return {
      name: B.deducteeSheet('24Q'),
      rows: [head, ...perEmployee.map((e, i) => line(i, runs.get(`R_${e.runId}`)!, e.pan ?? NO_PAN, e.name, e.grossRupees, e.tdsRupees))],
    };
  }
  return {
    name: B.deducteeSheet('24Q'),
    rows: [[B.salaryTotalsNote], head, ...[...runs.values()].map((d, i) => line(i, d, '', B.salaryTotal(d.branchName, d.employees), inRupees(d.amountMinor), inRupees(d.tdsMinor)))],
    // The heading row, under the note (rows count from 1).
    boldRows: [2],
  };
}

function deductees(w: Workbook, form: TdsForm): Sheet {
  if (form === '24Q') return salaryDeductees(w);
  const dep = new Map(w.deposit.map((d) => [d.key, d]));
  const list = w.deductions.filter((d) => d.form === form);
  const rows: Cell[][] = [
    [H.sr, H.section, H.code, H.pan, H.name, H.paidOn, H.amount, H.rate, H.tax, H.surcharge, H.cess, H.total, H.deductedOn, H.depositedOn, H.bsr, H.serial, H.reason, H.bill, H.payment, H.branch],
  ];
  list.forEach((d, i) => {
    const c = dep.get(d.key);
    rows.push([
      i + 1,
      d.section,
      d.deductee.code,
      d.deductee.pan ?? NO_PAN,
      d.deductee.name,
      d.date,
      inRupees(d.amountMinor),
      d.rateBp ? d.rateBp / 100 : '',
      inRupees(d.tdsMinor),
      0,
      0,
      inRupees(d.tdsMinor),
      d.date,
      c?.depositedOn ?? '',
      c?.bsrCode ?? '',
      c?.serial ?? '',
      d.noPan ? B.noPanReason : '',
      d.bill ?? '',
      d.number,
      d.branchName,
    ]);
  });
  return { name: B.deducteeSheet(form), rows };
}

function employees(w: Workbook): Sheet | null {
  if (!w.employees?.length) return null;
  return {
    name: B.employeesSheet,
    rows: [
      [B.month, H.branch, B.employeeCode, B.name, w.fullPans ? B.pan : B.panLast4, B.gross, B.tds],
      ...w.employees.map((e) => [e.month, e.branchName, e.code, e.name, e.pan ?? NO_PAN, e.grossRupees, e.tdsRupees]),
    ],
  };
}

function challans(w: Workbook): Sheet {
  return {
    name: B.challansSheet,
    rows: [
      [
        B.challan,
        B.returnCol,
        H.section,
        B.sections,
        B.majorHead,
        B.minorHead,
        H.bsr,
        H.depositedOn,
        H.serial,
        B.cin,
        B.crn,
        B.incomeTax,
        H.surcharge,
        B.cess,
        B.interest,
        B.fee,
        B.others,
        B.totalR,
        B.deductions,
        B.remarks,
      ],
      ...w.challans.map((c) => [
        c.number,
        c.form,
        c.section,
        c.sections.join(', '),
        c.majorHead,
        c.minorHead,
        c.bsrCode,
        c.depositedOn,
        c.serial,
        c.cin,
        c.crn,
        c.taxRupees,
        c.surchargeRupees,
        c.cessRupees,
        c.interestRupees,
        c.feeRupees,
        c.othersRupees,
        c.totalRupees,
        c.keys.length,
        c.remarks,
      ]),
    ],
  };
}

function notDeposited(w: Workbook): Sheet {
  return {
    name: B.notDepositedSheet,
    rows: [
      [H.payment, B.date, H.section, B.returnCol, B.deductee, B.pan, B.tds, B.dueBy, B.interestToDate, H.branch],
      ...w.deductions
        .filter((d) => !d.challan)
        // A payroll month's TDS is no one deductee's: no PAN (not "not available") for it.
        .map((d) => [d.number, d.date, d.section, d.form, d.deductee.name, d.kind === 'SALARY' ? '' : (d.deductee.pan ?? NO_PAN), inRupees(d.tdsMinor), d.dueOn, d.interestRupees, d.branchName]),
    ],
  };
}

/** The workbook's sheets, in order. */
export function workbookSheets(w: Workbook): Sheet[] {
  const forms: TdsForm[] = ['26Q', '27Q', '24Q'];
  return [summary(w), ...forms.filter((f) => w.deductions.some((d) => d.form === f)).map((f) => deductees(w, f)), employees(w), challans(w), notDeposited(w)].filter((s): s is Sheet => s !== null);
}
