/** Adds calendar months, clamping to the last day of the target month (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** Calendar date in India (branch-local business day), e.g. 2026-09-27. */
export function dateKeyIST(date: Date): string {
  return new Date(date.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** The last moment (in milliseconds) of a calendar day in India: 23:59:59.999 IST of YYYY-MM-DD. */
export function endOfDayIST(day: string): number {
  return Date.parse(`${day}T23:59:59.999+05:30`);
}

/** The Indian financial year (April to March) of a day or a month (YYYY-MM-DD or YYYY-MM), written "2026-27". */
export function financialYearOf(day: string): string {
  const year = Number(day.slice(0, 4));
  const first = Number(day.slice(5, 7)) >= 4 ? year : year - 1;
  return `${first}-${String((first + 1) % 100).padStart(2, '0')}`;
}
