// Weekly branch reviews (docs/REVIEWS.md): one review per branch per week, its agenda from the week's figures, its
// minutes, and action points carried over until done. Server: functions/src/reviews.
import { call, command } from './api';

export interface WeekFigures {
  members: { joined: number; renewalsDue: number; renewed: number } | null;
  endingNextWeek: number | null;
  lending: { issued: number; returned: number; exchanges: number } | null;
  reservations: { waiting: number; holds: number } | null;
  payments: { payments: number; amountMinor: number } | null;
  deliveries: { requested: number; completed: number } | null;
  attendance: { presentDays: number; lateDays: number; leaveDays: number; absentDays: number } | null;
}

export type SuggestionKey = 'issuesDown' | 'joinedDown' | 'paymentsDown' | 'lapsed' | 'endingNextWeek' | 'reservationsWaiting' | 'holdsWaiting' | 'lateUp' | 'deliveriesBehind';
export interface Suggestion {
  key: SuggestionKey;
  value: number;
  previous?: number;
}

export interface AgendaItem {
  text: string;
  done: boolean;
}

export interface Owner {
  uid: string | null;
  name: string;
}

export interface ActionPoint {
  id: string;
  text: string;
  owner: Owner;
  dueOn: string;
  status: 'OPEN' | 'DONE';
  raisedWeek: string;
  doneWeek: string | null;
  note: string;
}

export interface Review {
  status: 'OPEN' | 'CLOSED';
  agenda: AgendaItem[];
  minutes: string;
  attendees: string;
  version: number;
  complete: boolean;
  figuresAt: number | null;
  closedAt: number | null;
}

export interface ReviewWeek {
  week: string;
  thisWeek: string;
  branch: { id: string; name: string };
  review: Review | null;
  sees: Record<'members' | 'lending' | 'reservations' | 'payments' | 'deliveries' | 'attendance', boolean>;
  figures: { week: WeekFigures; previous: WeekFigures | null } | null;
  suggested: Suggestion[];
  actions: ActionPoint[];
  people: { uid: string; name: string }[];
}

export interface ReviewList {
  thisWeek: string;
  reviews: { week: string; status: 'OPEN' | 'CLOSED'; closedAt: number | null }[];
  openActions: number;
  overdueActions: number;
}

const where = (orgId: string, branchId: string, week: string) => ({ orgId, branchId, week });

export const listReviews = (orgId: string, branchId: string) => call<ReviewList>('reviews-list', { orgId, branchId });
export const getReview = (orgId: string, branchId: string, week: string) => call<ReviewWeek>('reviews-get', where(orgId, branchId, week));
export const startReview = (orgId: string, branchId: string, week: string) => command<{ week: string; version: number }>('reviews-start', where(orgId, branchId, week));
export const refreshFigures = (orgId: string, branchId: string, week: string, version: number) =>
  command<{ version: number }>('reviews-refreshFigures', { ...where(orgId, branchId, week), version });
export const saveReview = (orgId: string, branchId: string, week: string, v: { version: number; agenda: AgendaItem[]; minutes: string; attendees: string }) =>
  command<{ version: number }>('reviews-save', { ...where(orgId, branchId, week), ...v });
export const closeReview = (orgId: string, branchId: string, week: string, version: number) => command<{ version: number }>('reviews-close', { ...where(orgId, branchId, week), version });
export const reopenReview = (orgId: string, branchId: string, week: string, version: number) => command<{ version: number }>('reviews-reopen', { ...where(orgId, branchId, week), version });

export interface ActionInput {
  text: string;
  ownerUid: string | null;
  ownerName: string;
  dueOn: string;
}
export const addAction = (orgId: string, branchId: string, week: string, a: ActionInput) => command<{ actionId: string }>('reviews-addAction', { ...where(orgId, branchId, week), ...a });
export const updateAction = (orgId: string, actionId: string, a: ActionInput & { note: string }) => command<{ actionId: string }>('reviews-updateAction', { orgId, actionId, ...a });
export const setActionDone = (orgId: string, actionId: string, done: boolean) => command<{ action: ActionPoint }>('reviews-setActionDone', { orgId, actionId, done });

/** The Monday of a day's week (YYYY-MM-DD). */
export function mondayOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** An action point still to do whose day has passed. */
export const overdue = (a: Pick<ActionPoint, 'status' | 'dueOn'>, today: string) => a.status === 'OPEN' && a.dueOn < today;
