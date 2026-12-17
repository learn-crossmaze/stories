import { COPY_STATUSES, copyMachine, type CopyStatus } from '../machines/copies.js';

/**
 * Physical copy statuses (docs/CIRCULATION.md). Which moves between them are allowed is declared once, in
 * machines/copies.ts (`copyMachine`); every command moves a copy through it.
 */
export { COPY_STATUSES, copyMachine, type CopyStatus };

/** How worn a copy is: a field of its own, recorded as a copy event when it changes (DAMAGED is a status, not a condition). */
export const CONDITIONS = ['NEW', 'GOOD', 'FAIR', 'POOR'] as const;
export type Condition = (typeof CONDITIONS)[number];

/** Statuses that still count as stock the branch holds (for totals). */
export const IN_STOCK: readonly CopyStatus[] = ['AVAILABLE', 'RESERVED', 'ISSUED', 'IN_TRANSIT', 'UNDER_INSPECTION', 'DAMAGED'];

export const describeStatus = (s: CopyStatus) => copyMachine.label(s);
