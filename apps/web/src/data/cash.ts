// Cash at branch, the branch cash book (docs/CASHBOOK.md): what a branch holds and a day's entries (cash payments come
// in by themselves), other cash in and out, petty cash with its files (head office's counted once the branch confirms
// it), handovers to the accountant, cash held too long or too much, closing the day, corrections, and the reports.
// Server: functions/src/cashbook.
import { call, command } from './api';
import { fetchFile } from './files';
import { prepareDocument } from './hrDocuments';

export const BOOKS = ['DRAWER', 'PETTY'] as const;
export type Book = (typeof BOOKS)[number];
export const ENTRY_KINDS = ['PAYMENT', 'REFUND', 'OTHER_IN', 'OTHER_OUT', 'HANDOVER', 'HANDOVER_BACK', 'TO_PETTY', 'DIFFERENCE', 'TOPUP', 'SPEND', 'EXPENSE', 'CORRECTION'] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];
export type Direction = 'IN' | 'OUT';
export type HandoverStatus = 'SUBMITTED' | 'RECEIVED' | 'RETURNED' | 'WITHDRAWN';
/** Notes and coins counted at a close: rupees, and the 50-paise coin (functions/src/cashbook/model.ts DENOMINATIONS). */
export const DENOMINATIONS = ['2000', '500', '200', '100', '50', '20', '10', '5', '2', '1', '50p'] as const;
export type Denomination = (typeof DENOMINATIONS)[number];
/** What one note or coin is worth, in paise. */
export const paiseOfDenomination = (d: Denomination) => (d === '50p' ? 50 : Number(d) * 100);

export interface BookState {
  drawerMinor: number;
  pettyMinor: number;
  /** Handed over to the accountant and not received yet. */
  inTransitMinor: number;
  /** The last day closed (null: none yet). */
  closedThrough: string | null;
  lastDay: string | null;
}

export interface Entry {
  entryId: string;
  number: number;
  day: string;
  book: Book;
  kind: EntryKind;
  direction: Direction;
  amountMinor: number;
  balanceAfterMinor: number;
  note: string;
  paidTo: string | null;
  hasReceipt: boolean;
  noReceiptReason: string | null;
  payment: { paymentId: string; memberId: string; memberCode: string | null; purpose: string } | null;
  handover: { handoverId: string; number: string } | null;
  expense: { expenseId: string; number: string } | null;
  corrects: { entryId: string; number: number; day: string } | null;
  /** Files kept with a spend: its first receipt and any added later (at most 10). */
  fileCount: number;
  /** Petty cash from head office this entry counted, once the branch confirmed it. */
  topup: { topupId: string; number: string } | null;
  by: string;
  at: string | null;
}

export interface Close {
  day: string;
  expectedMinor: number;
  countedMinor: number;
  differenceMinor: number;
  pettyMinor: number;
  denominations: Partial<Record<Denomination, number>> | null;
  note: string;
  by: string;
  at: string | null;
}

export interface KindTotals {
  inMinor?: number;
  outMinor?: number;
  count?: number;
}

export interface DayFigures {
  open: { drawerMinor: number; pettyMinor: number } | null;
  drawerInMinor: number;
  drawerOutMinor: number;
  pettyInMinor: number;
  pettyOutMinor: number;
  entryCount: number;
  kinds: Partial<Record<EntryKind, KindTotals>>;
}

/** Whether a branch should hand its cash over: held longer than the days set, or more than the amount set. */
export interface Held {
  toHandOver: boolean;
  /** Days the drawer has held cash (null: it holds none). */
  days: number | null;
  overDays: boolean;
  overAmount: boolean;
}

export interface DayBook {
  today: string;
  day: string;
  /** Where new entries go: today, or tomorrow once today is closed. */
  openDay: string;
  book: BookState;
  figures: DayFigures;
  close: Close | null;
  entries: Entry[];
  held: Held;
  /** The organization's limits (Master Control → Cash at branch); 0 is no limit. */
  limits: { holdDays: number; holdLimitMinor: number };
}

export interface Person {
  uid: string;
  name: string;
}

export interface Handover {
  handoverId: string;
  number: string;
  branchId: string;
  branchName: string;
  amountMinor: number;
  status: HandoverStatus;
  from: Person;
  to: Person;
  note: string;
  day: string;
  countedMinor: number | null;
  differenceMinor: number | null;
  flagged: boolean;
  decidedBy: Person | null;
  decisionNote: string;
  createdAt: string | null;
  decidedAt: string | null;
}

export interface MonthRow {
  day: string;
  drawer: { openMinor: number; inMinor: number; outMinor: number; closeMinor: number };
  petty: { openMinor: number; inMinor: number; outMinor: number; closeMinor: number };
  kinds: Partial<Record<EntryKind, KindTotals>>;
  entryCount: number;
  counted: { countedMinor: number; differenceMinor: number } | null;
}

export interface MonthReport {
  month: string;
  rows: MonthRow[];
  kinds: Partial<Record<EntryKind, { inMinor: number; outMinor: number; count: number }>>;
  totals: {
    drawer: MonthRow['drawer'];
    petty: MonthRow['petty'];
    differenceMinor: number;
    daysClosed: number;
  };
}

export interface BranchCash extends BookState {
  branchId: string;
  name: string;
  code: string;
  lastClose: { day: string; countedMinor: number; differenceMinor: number } | null;
  held: Held;
}

export interface Overview {
  today: string;
  branches: BranchCash[];
  totals: { drawerMinor: number; pettyMinor: number; inTransitMinor: number };
}

/** A file sent with a spend or an expense: its name and contents in base64. */
export interface Upload {
  fileName: string;
  content: string;
}

// Prepared once per chosen file: pressing Save again after a failure must send the same bytes, because command()
// recognises a repeat by its input (different bytes would enter the spend twice).
const prepared = new WeakMap<File, Promise<Upload>>();
/** A chosen photo or PDF as it is sent: a large photo is made smaller first, and a file over 5 MB is refused. */
export function uploadOf(file: File): Promise<Upload> {
  let p = prepared.get(file);
  if (!p) {
    p = prepareDocument(file);
    prepared.set(file, p);
    p.catch(() => prepared.delete(file));
  }
  return p;
}

export const dayBook = (orgId: string, branchId: string, day?: string) => call<DayBook>('cash-book', { orgId, branchId, ...(day ? { day } : {}) });
export const recordCash = (orgId: string, branchId: string, direction: Direction, amountMinor: number, reason: string) =>
  command<{ entryId: string; number: number; day: string }>('cash-record', { orgId, branchId, direction, amountMinor, reason });
export const correctEntry = (orgId: string, entryId: string, direction: Direction, amountMinor: number, reason: string) =>
  command<{ entryId: string; number: number; day: string }>('cash-correct', { orgId, entryId, direction, amountMinor, reason });

/** A top-up from the branch's own drawer (head office's petty cash is sent and confirmed: `givePetty`, `decideTopup`). */
export const topUpPetty = (orgId: string, branchId: string, amountMinor: number, note: string) =>
  command<{ entryId: string; pettyMinor: number }>('cash-topUpPetty', { orgId, branchId, amountMinor, from: 'DRAWER', note });

export type TopupStatus = 'SENT' | 'RECEIVED' | 'DECLINED' | 'CANCELLED';
/** Petty cash head office sent a branch: it counts once someone at the branch confirms it arrived. */
export interface Topup {
  topupId: string;
  number: string;
  branchId: string;
  branchName: string;
  amountMinor: number;
  status: TopupStatus;
  note: string;
  givenBy: Person;
  decidedBy: Person | null;
  reason: string | null;
  day: string | null;
  createdAt: string | null;
  decidedAt: string | null;
}
/** A branch's petty cash from head office, newest first; with no branch, those still waiting at every branch. */
export const listTopups = (orgId: string, branchId: string | null) => call<{ topups: Topup[] }>('cash-topups', { orgId, ...(branchId ? { branchId } : {}) }).then((r) => r.topups);
export const givePetty = (orgId: string, branchId: string, amountMinor: number, note: string) => command<{ topupId: string; number: string }>('cash-givePetty', { orgId, branchId, amountMinor, note });
export const decideTopup = (orgId: string, topupId: string, decision: 'RECEIVE' | 'DECLINE' | 'CANCEL', reason = '') => command('cash-decideTopup', { orgId, topupId, decision, reason });

/** The files kept with a spend (its first receipt first, with no id), without their contents. */
export interface SpendFile {
  fileId: string | null;
  fileName: string;
  contentType: string;
  size: number;
}
export const spendFiles = (orgId: string, entryId: string) => call<{ files: SpendFile[] }>('cash-spendFiles', { orgId, entryId }).then((r) => r.files);
/** One of a spend's added files, to show inside the page (its first receipt is `fetchReceipt`). */
export const fetchSpendFile = (orgId: string, entryId: string, fileId: string) => fetchFile('cash-spendFile', { orgId, entryId, fileId });
export const addSpendFile = async (orgId: string, entryId: string, file: File) => command<{ fileCount: number }>('cash-addSpendFile', { orgId, entryId, file: await uploadOf(file) });
/**
 * Sends a new spend's files after its first, one by one (each its own action, as LITMUS does), once the spend is saved.
 * Resolves to how many could not be added: the spend stays, and they can be added from its entry.
 */
export async function addSpendFiles(orgId: string, entryId: string, files: File[]) {
  let missed = 0;
  for (const file of files) {
    try {
      await addSpendFile(orgId, entryId, file);
    } catch {
      missed += 1;
    }
  }
  return missed;
}
/** A spend keeps this many files at most (functions/src/cashbook/model.ts MAX_SPEND_FILES). */
export const MAX_SPEND_FILES = 10;

/** Master Control → Cash at branch: how long and how much a branch may hold before it is reminded to hand its cash over. */
export interface CashSettings {
  holdDays: number;
  holdLimitMinor: number;
  remindEveryDays: number;
}
export const cashSettings = (orgId: string) => call<{ settings: CashSettings; defaults: CashSettings }>('cash-settings', { orgId });
export const saveCashSettings = (orgId: string, settings: CashSettings) => command<{ settings: CashSettings }>('cash-saveSettings', { orgId, ...settings });
export async function spendPetty(orgId: string, branchId: string, input: { amountMinor: number; paidTo: string; reason: string; receipt: File | null; noReceiptReason: string }) {
  const { receipt, ...rest } = input;
  return command<{ entryId: string; number: number; pettyMinor: number }>('cash-spendPetty', {
    orgId,
    branchId,
    ...rest,
    receipt: receipt ? await uploadOf(receipt) : null,
    noReceiptReason: receipt ? '' : rest.noReceiptReason,
  });
}
/** A petty cash spend's receipt, to show inside the page. */
export const fetchReceipt = (orgId: string, entryId: string) => fetchFile('cash-receipt', { orgId, entryId });

export const cashReceivers = (orgId: string, branchId: string) => call<{ receivers: Person[] }>('cash-receivers', { orgId, branchId }).then((r) => r.receivers);
/** A branch's handovers; with no branch, those waiting for the caller to receive them, from any branch (for those who receive cash for the organization). */
export const listHandovers = (orgId: string, branchId: string | null) => call<{ handovers: Handover[] }>('cash-handovers', { orgId, ...(branchId ? { branchId } : {}) }).then((r) => r.handovers);
export const handOver = (orgId: string, branchId: string, amountMinor: number, toUid: string, note: string) =>
  command<{ handoverId: string; number: string }>('cash-handOver', { orgId, branchId, amountMinor, toUid, note });
export const receiveHandover = (orgId: string, handoverId: string, countedMinor: number, note: string) => command('cash-receiveHandover', { orgId, handoverId, countedMinor, note });
export const returnHandover = (orgId: string, handoverId: string, reason: string) => command('cash-returnHandover', { orgId, handoverId, reason });
export const withdrawHandover = (orgId: string, handoverId: string, reason: string) => command('cash-withdrawHandover', { orgId, handoverId, reason });

export const closeDay = (orgId: string, branchId: string, input: { day: string; countedMinor: number; denominations: Partial<Record<Denomination, number>> | null; note: string }) =>
  command<{ day: string; differenceMinor: number }>('cash-closeDay', { orgId, branchId, ...input });
export const listCloses = (orgId: string, branchId: string) => call<{ closes: Close[] }>('cash-closes', { orgId, branchId }).then((r) => r.closes);

/** A delivery fee taken in cash at the door, still with the rider (docs/DELIVERY.md §3). */
export interface FeeWithRider {
  deliveryId: string;
  memberName: string;
  memberCode: string;
  date: string;
  amountMinor: number;
  with: { uid: string | null; name: string };
  reportedAt: string | null;
}
/** Delivery fees still with the riders at a branch (Home delivery's, read by those who see the cash book). */
export const feesWithRiders = (orgId: string, branchId: string) => call<{ fees: FeeWithRider[]; totalMinor: number }>('deliveries-feesWithRiders', { orgId, branchId });
/** The rider hands the cash in at the counter: each fee enters the drawer. */
export const handInFees = (orgId: string, branchId: string, deliveryIds: string[]) =>
  command<{ count: number; amountMinor: number; day: string | null }>('deliveries-handInFees', { orgId, branchId, deliveryIds });

export const monthReport = (orgId: string, branchId: string, month: string) => call<MonthReport>('cash-month', { orgId, branchId, month });
export const cashOverview = (orgId: string) => call<Overview>('cash-overview', { orgId });

/** What a count of notes and coins adds up to, in paise. */
export const countOf = (d: Partial<Record<Denomination, number>>) => DENOMINATIONS.reduce((sum, value) => sum + paiseOfDenomination(value) * (d[value] ?? 0), 0);

/** An entry's amount as it moves its book: + in, − out. */
export const signedOf = (e: Pick<Entry, 'direction' | 'amountMinor'>) => (e.direction === 'IN' ? e.amountMinor : -e.amountMinor);
