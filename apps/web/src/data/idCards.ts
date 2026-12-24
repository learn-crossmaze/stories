import { ApiError, call, command } from './api';

/** Staff ID cards (docs/HRMS.md §17): numbered records, issued, replaced and cancelled through the server. */

export const REPLACE_REASONS = ['LOST', 'DAMAGED', 'DETAILS_CHANGED'] as const;
export type ReplaceReason = (typeof REPLACE_REASONS)[number];
export const CANCEL_REASONS = ['LEFT', 'LOST', 'OTHER'] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

/** The working card as the employee record keeps it. */
export interface CardOnRecord {
  cardId: string;
  cardNo: string;
  issueNo: number;
  issuedAt: string;
  issuedByName: string | null;
}

/** A person as the ID cards tab lists them. */
export interface CardHolder {
  employeeId: string;
  fullName: string;
  code: string;
  status: string;
  designationName: string | null;
  departmentName: string | null;
  photoUrl: string | null;
  exitDate: string | null;
  card: CardOnRecord | null;
  cardCode: string | null;
}

export interface CardList {
  people: CardHolder[];
  leaversWithCard: CardHolder[];
  summary: { people: number; withCard: number; without: number; noPhoto: number };
}

export interface CardRecord {
  cardId: string;
  cardNo: string;
  issueNo: number;
  status: 'ISSUED' | 'REPLACED' | 'CANCELLED';
  why: 'FIRST' | ReplaceReason;
  note: string;
  issuedAt: string | null;
  issuedByName: string | null;
  endedAt: string | null;
  endedByName: string | null;
  endReason: string | null;
  endNote: string | null;
}

export type Issued = Record<string, { code: string; cardNo: string; issueNo: number }>;

/** At most this many people at once (the server's limit). */
export const CARDS_AT_ONCE = 100;

export const listCards = (orgId: string, branchId: string | null) => call<CardList>('idCards-list', { orgId, branchId });
export const cardHistory = async (orgId: string, employeeId: string) => (await call<{ cards: CardRecord[] }>('idCards-history', { orgId, employeeId })).cards;
/** Cards for everyone at the branch (head office: null) who has none. */
export const issueBranchCards = (orgId: string, branchId: string | null) => command<{ issued: number; cards: Issued; more: boolean }>('idCards-issue', { orgId, branchId });
export const issueCards = (orgId: string, employeeIds: string[]) => command<{ issued: number; cards: Issued; more: boolean }>('idCards-issue', { orgId, employeeIds });
export const replaceCard = (orgId: string, employeeId: string, cardId: string, reason: ReplaceReason, note: string) =>
  command<{ cardNo: string; issueNo: number }>('idCards-replace', { orgId, employeeId, cardId, reason, note });
/** `cardId: null` stops a kiosk code given before cards had numbers (no card record of its own). */
export const cancelCard = (orgId: string, employeeId: string, cardId: string | null, reason: CancelReason, note: string) => command('idCards-cancel', { orgId, employeeId, cardId, reason, note });

export type ScanState = 'WORKS' | 'LEFT' | 'REPLACED' | 'CANCELLED' | 'UNKNOWN';
/** A staff card scanned on a scanner phone: whether it works, and whose it is. */
export const scanStaffCard = (orgId: string, branchId: string, scanned: string) => call<{ state: ScanState; name: string | null; cardNo: string | null }>('idCards-scan', { orgId, branchId, scanned });

const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];

/**
 * Staff about to have their ID cards printed, each with their card (issued first to those who have none), so every
 * printed card is numbered and works at the kiosk. `mayIssue` says where the person printing may issue cards
 * (idcards.manage): the others are printed as they are.
 */
export async function withCards<T extends { id: string; status: string; branchId: string | null; cardCode?: string | null; card?: CardOnRecord | null }>(
  orgId: string,
  people: T[],
  mayIssue: (branchId: string | null) => boolean,
): Promise<T[]> {
  const ids = people.filter((p) => WORKING.includes(p.status) && mayIssue(p.branchId)).map((p) => p.id);
  const cards: Issued = {};
  try {
    for (let i = 0; i < ids.length; i += CARDS_AT_ONCE) Object.assign(cards, (await issueCards(orgId, ids.slice(i, i + CARDS_AT_ONCE))).cards);
  } catch (e) {
    // The People module switched off meanwhile, or the right taken away: the cards are printed as they are.
    if (!(e instanceof ApiError) || !['MODULE_OFF', 'FORBIDDEN'].includes(e.reason ?? '')) throw e;
  }
  return people.map((p) => {
    const c = cards[p.id];
    return c ? { ...p, cardCode: c.code, card: { ...(p.card ?? { cardId: '', issuedAt: '', issuedByName: null }), cardNo: c.cardNo, issueNo: c.issueNo } } : p;
  });
}
