// Shared vocabularies (mirrored from the server) and Firestore helpers for the data modules.
import { collection, type DocumentSnapshot, type FieldPath, getDocs, limit, query, type QueryConstraint, startAfter, Timestamp, where } from 'firebase/firestore';

import { t } from '../strings';
import { ApiError } from './api';
import { services } from './services';

// Vocabularies mirrored from functions/src/catalogue/model.ts and copyState.ts.
export const GENRES = ['FICTION', 'FANTASY', 'MYSTERY', 'ADVENTURE', 'SCIENCE', 'BIOGRAPHY', 'SELF_HELP', 'CLASSICS', 'COMICS', 'EDUCATIONAL'] as const;
export const AGE_GROUPS = ['CHILDREN', 'TEENS', 'ADULTS'] as const;
export const READING_LEVELS = ['EARLY_READER', 'BEGINNER', 'INTERMEDIATE', 'ADVANCED'] as const;
export const LANGUAGES = {
  en: 'English',
  hi: 'Hindi',
  kn: 'Kannada',
  ta: 'Tamil',
  te: 'Telugu',
  ml: 'Malayalam',
  mr: 'Marathi',
  bn: 'Bengali',
  gu: 'Gujarati',
  pa: 'Punjabi',
  ur: 'Urdu',
  or: 'Odia',
} as const;
export const COPY_STATUSES = ['AVAILABLE', 'RESERVED', 'ISSUED', 'IN_TRANSIT', 'UNDER_INSPECTION', 'DAMAGED', 'LOST', 'RETIRED'] as const;
export const CONDITIONS = ['NEW', 'GOOD', 'FAIR', 'POOR'] as const;
export const DURATIONS = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUAL: 12 } as const;
/** Billing periods as members read them. */
export const DURATION_LABELS = { MONTHLY: 'Monthly', QUARTERLY: 'Quarterly', HALF_YEARLY: 'Half-yearly', ANNUAL: 'Yearly' } as const;
/** A subscription's plan with its billing option, e.g. "Learner (Quarterly)". */
export const planWithOption = (s: { name: string; duration?: string }) =>
  s.duration && s.duration in DURATION_LABELS ? `${s.name} (${DURATION_LABELS[s.duration as keyof typeof DURATION_LABELS]})` : s.name;
export const PER_PERIOD = { MONTHLY: 'month', QUARTERLY: 'quarter', HALF_YEARLY: '6 months', ANNUAL: 'year' } as const;

export type Genre = (typeof GENRES)[number];
export type AgeGroup = (typeof AGE_GROUPS)[number];
export type CopyStatus = (typeof COPY_STATUSES)[number];
export type Condition = (typeof CONDITIONS)[number];
export type Duration = keyof typeof DURATIONS;
export type Scope = string[] | 'ALL';

export const label = (v: string) => v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, ' ');

export const db = () => services().db;
export const withId = <T>(s: DocumentSnapshot) => ({ id: s.id, ...s.data() }) as T;
export const toDate = (v: unknown): Date | null => (v instanceof Timestamp ? v.toDate() : null);

/** The most values one `in` or `array-contains-any` filter takes (Firestore's limit). */
export const MAX_IN = 30;

/** `values` in runs of at most `size` (MAX_IN by default): one query, or one batched read, per run. */
export function chunks<T>(values: readonly T[], size = MAX_IN): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
  return out;
}

/**
 * A filter on `field` matching any of `values`. Never cut short: a filter that left values out would show staff
 * part of their data with nothing to say so. Staff hold at most 20 branches (functions/src/organization/staff.ts),
 * well inside the limit; more than MAX_IN is a mistake to be seen, so it throws.
 */
export function anyOf(field: string | FieldPath, values: readonly string[], op: 'in' | 'array-contains-any' = 'in'): QueryConstraint {
  if (values.length > MAX_IN) throw new Error(`A query can filter on at most ${MAX_IN} values; ${values.length} were given.`);
  return where(field, op, [...values]);
}

/**
 * Branch-scoped staff must filter on the branch field the rules check (every branch of their scope, see `anyOf`).
 * `op` is 'array-contains-any' for a field that holds a list of branches.
 */
export const scoped = (field: string, scope: Scope, op: 'in' | 'array-contains-any' = 'in'): QueryConstraint[] => (scope === 'ALL' ? [] : [anyOf(field, scope, op)]);

/**
 * For lookups at the counter (a scanned copy, a member's card): an answer the database gave from this device's
 * cache, which it does only when it cannot reach the server, is no answer. "Not found" there would only mean "not
 * known on this computer", so it fails as no connection instead.
 */
export function fromServer<S extends { metadata?: { fromCache: boolean } }>(snap: S): S {
  if (snap.metadata?.fromCache) throw new ApiError(t.errorNetwork, 'NETWORK');
  return snap;
}

// How a typed search becomes the words asked of the database (kept free of database code so it is tested alone).
export { matchesAll, normalizeText, primaryWord, queryWords } from '../shared/searchWords';

export interface Page<T> {
  items: T[];
  cursor?: DocumentSnapshot;
}

export async function page<T>(base: string, constraints: QueryConstraint[], size: number, after?: DocumentSnapshot): Promise<Page<T>> {
  const q = query(collection(db(), base), ...constraints, limit(size), ...(after ? [startAfter(after)] : []));
  const snap = await getDocs(q);
  return { items: snap.docs.map((d) => withId<T>(d)), cursor: snap.docs.length === size ? snap.docs[snap.docs.length - 1] : undefined };
}
