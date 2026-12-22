// TDS (docs/TDS.md): the TDS deducted on payments to vendors and on salaries, the challans it was deposited with, the
// quarterly returns (24Q, 26Q, 27Q), the vendors over a section's limit, the advice on the payment form and the
// quarter's workbook for the CA. Server: functions/src/tds.
import { call, command } from './api';
import { percentOfMinor as percentOf, wholeRupeesMinor } from './finance';

export type TdsForm = '24Q' | '26Q' | '27Q';
export const TDS_FORMS: TdsForm[] = ['24Q', '26Q', '27Q'];
export type Quarter = 1 | 2 | 3 | 4;
export const CHALLAN_MODES = ['NET_BANKING', 'DEBIT_CARD', 'UPI', 'NEFT_RTGS', 'BANK_COUNTER'] as const;
export type ChallanMode = (typeof CHALLAN_MODES)[number];

export interface TdsSection {
  code: string;
  name: string;
  rateBp: number;
  individualBp: number | null;
  noPanBp: number;
  perPaymentMinor: number;
  perYearMinor: number;
  perMonthMinor: number;
  aboveOnly: boolean;
  nri: boolean;
  tags: string[];
  active: boolean;
}

/** What TDS → Settings keeps of the deductor. */
export interface DeductorDetails {
  address: string;
  responsible: string;
  designation: string;
}

/** The deductor: its registered name, TAN and PAN are the organisation's own (Master Control → Organisation). */
export interface Deductor extends DeductorDetails {
  name: string;
  tan: string;
  pan: string;
}

export interface TdsSettings {
  deductor: Deductor;
  sections: TdsSection[];
}

export interface Deduction {
  key: string;
  kind: 'PAYMENT' | 'SALARY';
  form: TdsForm;
  section: string;
  branchId: string | null;
  branchName: string;
  date: string;
  month: string;
  fy: string;
  quarter: Quarter;
  deductee: { name: string; pan: string | null; code: '01' | '02'; nri: boolean; vendorId: string | null };
  amountMinor: number;
  tdsMinor: number;
  rateBp: number;
  noPan: boolean;
  number: string;
  bill: string | null;
  employees: number | null;
  dueOn: string;
  overdue: boolean;
  interestRupees: number;
  challan: { id: string; number: string; depositedOn: string } | null;
}

export interface Challan {
  id: string;
  number: string;
  bsrCode: string;
  depositedOn: string;
  serial: string;
  cin: string;
  crn: string;
  form: TdsForm;
  majorHead: '0020' | '0021';
  minorHead: '200' | '400';
  section: string;
  sections: string[];
  taxRupees: number;
  surchargeRupees: number;
  cessRupees: number;
  interestRupees: number;
  feeRupees: number;
  othersRupees: number;
  totalRupees: number;
  mode: ChallanMode;
  bank: string;
  remarks: string;
  keys: string[];
  amounts: Record<string, number>;
  branchIds: (string | null)[];
  periods: string[];
  status: 'RECORDED' | 'CANCELLED';
  recordedBy: { uid: string; name: string };
  corrections: { on: string; by: { name: string }; reason: string }[];
  cancellation: { on: string; by: { name: string }; reason: string } | null;
  mine: boolean;
}

export interface QuarterFigures {
  quarter: Quarter;
  from: string;
  to: string;
  deductedMinor: number;
  depositedMinor: number;
  toDepositMinor: number;
  overdue: number;
  returns: { form: TdsForm; deductions: number; dueOn: string; filedOn: string | null; token: string | null; history: { filedOn: string; token: string; reason: string }[] }[];
}

export interface LimitWarning {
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
}

export interface TdsOverview {
  fy: string;
  today: string;
  deductor: { name: string; tan: string; pan: string };
  quarters: QuarterFigures[];
  months: { month: string; dueOn: string; tdsMinor: number; toDepositMinor: number; bySection: Record<string, number> }[];
  deductions: Deduction[];
  challans: Challan[];
  /** Null: the caller doesn't see every branch. */
  warnings: LimitWarning[] | null;
  can: { manage: boolean; manageAll: boolean; workbook: boolean; changeAnyChallan: boolean };
}

export interface PayAdvice {
  sections: TdsSection[];
  suggested: string | null;
  vendor: { id: string; name: string; pan: string | null; nri: boolean; tags: string[] } | null;
  soFar: { yearMinor: number; monthMinor: number; tdsMinor: number; bySection: Record<string, number> };
}

export interface Workbook {
  deductor: Deductor;
  fy: string;
  quarter: Quarter;
  from: string;
  to: string;
  generatedOn: string;
  returns: { form: TdsForm; deductions: number; dueOn: string; filedOn: string | null; token: string | null }[];
  deductions: Deduction[];
  deposit: { key: string; bsrCode: string | null; serial: string | null; depositedOn: string | null }[];
  challans: Challan[];
  employees: { runId: string; month: string; branchName: string; employeeId: string; code: string; name: string; pan: string | null; grossRupees: number; tdsRupees: number }[] | null;
  fullPans: boolean;
}

export interface ChallanInput {
  keys: string[];
  bsrCode: string;
  depositedOn: string;
  serial: string;
  crn: string;
  minorHead: '200' | '400';
  taxRupees: number;
  surchargeRupees: number;
  cessRupees: number;
  interestRupees: number;
  feeRupees: number;
  othersRupees: number;
  mode: ChallanMode;
  bank: string;
  remarks: string;
}

export const tdsOverview = (orgId: string, fy: string) => call<TdsOverview>('tds-overview', { orgId, fy });
export const tdsPayAdvice = (orgId: string, branchId: string, vendorId: string | null, paidOn: string) => call<PayAdvice>('tds-payAdvice', { orgId, branchId, vendorId, paidOn });
export const tdsWorkbook = (orgId: string, fy: string, quarter: Quarter) => call<Workbook>('tds-workbook', { orgId, fy, quarter });
export const tdsSettings = (orgId: string) => call<{ settings: TdsSettings; defaults: TdsSection[]; canManage: boolean }>('tds-settings', { orgId });
export const saveTdsSettings = (orgId: string, settings: { deductor: DeductorDetails; sections: TdsSection[] }) => command('tds-saveSettings', { orgId, ...settings });
export const recordChallan = (orgId: string, input: ChallanInput) => command<{ challanId: string; number: string }>('tds-recordChallan', { orgId, ...input });
export const correctChallan = (orgId: string, challanId: string, input: ChallanInput, reason: string) => command('tds-correctChallan', { orgId, challanId, reason, ...input });
export const cancelChallan = (orgId: string, challanId: string, reason: string) => command('tds-cancelChallan', { orgId, challanId, reason });
export const recordReturn = (orgId: string, input: { fy: string; quarter: Quarter; form: TdsForm; filedOn: string; token: string; reason: string }) => command('tds-recordReturn', { orgId, ...input });

// ------------------------------------------------------------------ the rules the forms follow (functions/src/tds/rules.ts)

const pad = (n: number) => String(n).padStart(2, '0');
/** The financial year of a day: "2026-27". */
export function fyOf(day: string) {
  const y = Number(day.slice(0, 4));
  const first = Number(day.slice(5, 7)) >= 4 ? y : y - 1;
  return `${first}-${pad((first + 1) % 100)}`;
}
/** "2026-27" → "2025-26". */
export const previousFy = (fy: string) => fyOf(`${Number(fy.slice(0, 4)) - 1}-06-01`);
export const quarterOf = (day: string): Quarter => {
  const m = Number(day.slice(5, 7));
  return m >= 4 && m <= 6 ? 1 : m >= 7 && m <= 9 ? 2 : m >= 10 ? 3 : 4;
};
export const BSR_RE = /^\d{7}$/;
export const SERIAL_RE = /^\d{5}$/;
export const TOKEN_RE = /^\d{15}$/;
export const SECTION_RE = /^\d{3,4}[A-Z]{0,2}(\([A-Z]\))?$/;
const isIndividual = (pan: string | null) => !!pan && (pan[3] === 'P' || pan[3] === 'H');

/** The rate a section deducts at for a deductee: without a PAN at least its 206AA rate. */
export function rateFor(s: Pick<TdsSection, 'rateBp' | 'individualBp' | 'noPanBp'>, pan: string | null) {
  if (!pan) return { rateBp: Math.max(s.rateBp, s.noPanBp), noPan: true };
  return { rateBp: isIndividual(pan) && s.individualBp !== null ? s.individualBp : s.rateBp, noPan: false };
}

/** What a section asks on a payment of `baseMinor` (before GST) to a vendor paid `soFar` this year (tds/rules.ts adviceFor). */
export function adviceFor(s: TdsSection, pan: string | null, baseMinor: number, soFar: { yearMinor: number; monthMinor: number; tdsMinor: number }) {
  const { rateBp, noPan } = rateFor(s, pan);
  const yearAfter = soFar.yearMinor + baseMinor;
  const overPayment = s.perPaymentMinor > 0 && baseMinor > s.perPaymentMinor;
  const overYear = s.perYearMinor > 0 && yearAfter > s.perYearMinor;
  const overMonth = s.perMonthMinor > 0 && soFar.monthMinor + baseMinor > s.perMonthMinor;
  const due = (!s.perPaymentMinor && !s.perYearMinor && !s.perMonthMinor) || overPayment || overYear || overMonth;
  const crossesYear = s.perYearMinor > 0 && soFar.yearMinor <= s.perYearMinor && yearAfter > s.perYearMinor;
  if (!due) return { due, crossesYear, rateBp, noPan, tdsMinor: 0, catchUpMinor: 0 };
  const taxable = s.aboveOnly ? Math.max(0, yearAfter - s.perYearMinor) - Math.max(0, soFar.yearMinor - s.perYearMinor) : baseMinor;
  const tdsMinor = wholeRupeesMinor(percentOf(taxable, rateBp));
  const owedBefore = crossesYear && !s.aboveOnly ? wholeRupeesMinor(percentOf(soFar.yearMinor, rateBp)) : 0;
  return { due, crossesYear, rateBp, noPan, tdsMinor, catchUpMinor: Math.max(0, owedBefore - soFar.tdsMinor) };
}

/** The interest for depositing late (1.5% a month or part of one), whole rupees: an estimate (tds/rules.ts). */
export function lateInterestRupees(tdsMinor: number, deducted: string, depositedOn: string, dueOn: string) {
  if (depositedOn <= dueOn || tdsMinor <= 0) return 0;
  const months = Number(depositedOn.slice(0, 4)) * 12 + Number(depositedOn.slice(5, 7)) - (Number(deducted.slice(0, 4)) * 12 + Number(deducted.slice(5, 7))) + 1;
  return wholeRupeesMinor(percentOf(tdsMinor, 150 * months)) / 100;
}

/** Whether a challan's TDS agrees with its deductions': each rounded and added, or all added and rounded. */
export function amountsAgree(tdsRupees: number, deductionsMinor: number[]) {
  const each = deductionsMinor.reduce((s, v) => s + wholeRupeesMinor(v) / 100, 0);
  const once = wholeRupeesMinor(deductionsMinor.reduce((s, v) => s + v, 0)) / 100;
  return tdsRupees === each || tdsRupees === once;
}
