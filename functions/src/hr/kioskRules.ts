/**
 * Check-in kiosks (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D57): the rules that need no database, kept
 * apart so they can be unit tested. A kiosk's key, a staff member's PIN, a staff card's code, when a kiosk sleeps, and
 * the names it may show.
 */
import { atIST, businessDate, weekdayOf, type Weekday } from './attendanceRules.js';

/** The secret part of a kiosk's key: 32 random bytes made by the browser that set the kiosk up, base64url. */
export const KIOSK_SECRET = /^[\w-]{43}$/;
const ID = /^[\w-]{1,64}$/;

/** A kiosk's key as the device keeps it: `{orgId}.{kioskId}.{secret}`. Null when it is not one. */
export function parseKioskKey(key: unknown): { orgId: string; kioskId: string; secret: string } | null {
  if (typeof key !== 'string' || key.length > 200) return null;
  const parts = key.split('.');
  if (parts.length !== 3) return null;
  const [orgId, kioskId, secret] = parts;
  return ID.test(orgId) && ID.test(kioskId) && KIOSK_SECRET.test(secret) ? { orgId, kioskId, secret } : null;
}

/** A PIN: 4 to 6 digits. */
export const PIN = /^\d{4,6}$/;

/**
 * Why a PIN is too easy to guess, or null. All one digit (1111) and digits in a row up or down (1234, 987654) are
 * the first anyone tries.
 */
export function weakPin(pin: string): string | null {
  if (!PIN.test(pin)) return 'Use 4 to 6 digits.';
  if (/^(\d)\1+$/.test(pin)) return 'Use more than one digit: a PIN of one digit repeated is the first anyone tries.';
  const steps = new Set(Array.from(pin.slice(1)).map((c, i) => (Number(c) - Number(pin[i]) + 10) % 10));
  if (steps.size === 1 && (steps.has(1) || steps.has(9))) return 'Avoid digits in a row (like 1234): they are the first anyone tries.';
  return null;
}

/** Wrong PINs in a row before a person's PIN stops working at kiosks for a while. */
export const PIN_TRIES = 5;
/** How long a PIN stops working after too many wrong tries. */
export const PIN_LOCK_MS = 15 * 60_000;

/** The code a staff card's QR carries: `STORIES-STAFF:` and 12 letters and digits made by the server. */
export const CARD_PREFIX = 'STORIES-STAFF:';
const CARD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CARD_CODE = /^[A-HJ-NP-Z2-9]{12}$/;

/** A new card code from 12 random bytes (one letter each; 32 letters, so no letter is likelier than another). */
export const cardCodeFrom = (bytes: Uint8Array) => Array.from(bytes.slice(0, 12), (b) => CARD_ALPHABET[b % 32]).join('');

/** The card code a scanned QR holds, or null. */
export function cardCodeOf(scanned: unknown): string | null {
  if (typeof scanned !== 'string') return null;
  const text = scanned.trim();
  if (!text.startsWith(CARD_PREFIX)) return null;
  const code = text.slice(CARD_PREFIX.length).toUpperCase();
  return CARD_CODE.test(code) ? code : null;
}

/**
 * The names a kiosk shows: first names only, with the first letter of the last name for two people of the same first
 * name, so each can find themselves. Nothing else about anyone is ever shown.
 */
export function kioskNames(people: readonly { id: string; fullName: string }[]): Map<string, string> {
  const split = (n: string) => n.trim().split(/\s+/);
  const firsts = new Map<string, number>();
  for (const p of people) {
    const first = split(p.fullName)[0] ?? '';
    firsts.set(first.toLowerCase(), (firsts.get(first.toLowerCase()) ?? 0) + 1);
  }
  return new Map(
    people.map((p) => {
      const words = split(p.fullName);
      const first = words[0] ?? '';
      const last = words.length > 1 ? words[words.length - 1] : '';
      return [p.id, (firsts.get(first.toLowerCase()) ?? 0) > 1 && last ? `${first} ${last[0].toUpperCase()}.` : first];
    }),
  );
}

/** How a kiosk sleeps: outside the branch's hours, or never. */
export const SLEEP_MODES = ['HOURS', 'NEVER'] as const;
export type SleepMode = (typeof SLEEP_MODES)[number];
/** Staff come before the branch opens and leave after it closes: the kiosk is awake this long either side. */
export const AWAKE_MARGIN_MINUTES = 60;
/** A sleeping kiosk tapped awake stays awake this long. */
export const WAKE_MINUTES = 10;

export interface BranchHours {
  /** The branch's opening hours (Branches → hours), by weekday; a day not listed is closed. */
  operatingHours: readonly { day: Weekday; open: string; close: string }[];
  /** The branch's weekly days off. */
  weeklyOffs: readonly Weekday[];
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * What a day's calendar says of a branch, besides its usual week: CLOSED (a holiday of the organization's or the
 * branch's own), OPEN (the branch's calendar made it a working or half working day, D61), or null (its usual week).
 */
export type DayOpen = 'CLOSED' | 'OPEN' | null;

/**
 * When the kiosk is awake on a day (instants), or null: the branch is closed (a day without hours, a weekly off, a
 * holiday). A day the branch's calendar made working opens with the branch's hours of that weekday, or (a day it is
 * usually closed) from its earliest opening to its latest closing.
 */
export function awakeWindow(hours: BranchHours, day: string, calendar: (day: string) => DayOpen): [number, number] | null {
  const wd = weekdayOf(day);
  const kind = calendar(day);
  if (kind === 'CLOSED' || (kind !== 'OPEN' && hours.weeklyOffs.includes(wd))) return null;
  const own = hours.operatingHours.find((h) => h.day === wd);
  const open = own ?? (kind === 'OPEN' && hours.operatingHours.length ? widest(hours.operatingHours) : null);
  if (!open) return null;
  return [atIST(day, open.open) - AWAKE_MARGIN_MINUTES * 60_000, atIST(day, open.close) + AWAKE_MARGIN_MINUTES * 60_000];
}

const widest = (all: BranchHours['operatingHours']) => ({
  open: all.reduce((a, h) => (h.open < a ? h.open : a), all[0].open),
  close: all.reduce((a, h) => (h.close > a ? h.close : a), all[0].close),
});

export interface SleepNow {
  asleep: boolean;
  /** When it wakes by itself (null: awake, or no open day in the next two weeks). */
  until: number | null;
}

/**
 * Whether a kiosk sleeps now, and until when. A branch with no opening hours set never sleeps (it would sleep all the
 * time). Looks up to two weeks ahead for the next open day.
 */
export function sleepNow(mode: SleepMode, hours: BranchHours, now: number, calendar: (day: string) => DayOpen = () => null): SleepNow {
  if (mode === 'NEVER' || !hours.operatingHours.length) return { asleep: false, until: null };
  const today = businessDate(now);
  // Yesterday's window can run past midnight (an evening branch's margin).
  for (const d of [addDays(today, -1), today]) {
    const w = awakeWindow(hours, d, calendar);
    if (w && now >= w[0] && now <= w[1]) return { asleep: false, until: null };
  }
  for (let i = 0; i <= 14; i++) {
    const w = awakeWindow(hours, addDays(today, i), calendar);
    if (w && w[0] > now) return { asleep: true, until: w[0] };
  }
  return { asleep: true, until: null };
}
