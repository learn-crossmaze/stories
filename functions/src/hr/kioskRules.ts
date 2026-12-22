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

/**
 * The code a staff card's QR carries: `STORYMAZE-STAFF:` and 12 letters and digits made by the server. Cards printed
 * before the StoryMaze name (2026-12-22) carry `STORIES-STAFF:`, and keep working: kiosks and scanners take both.
 */
export const CARD_PREFIX = 'STORYMAZE-STAFF:';
/** Every prefix a staff card may carry, the one printed now first. */
export const CARD_PREFIXES = [CARD_PREFIX, 'STORIES-STAFF:'] as const;
const CARD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CARD_CODE = /^[A-HJ-NP-Z2-9]{12}$/;

/** A new card code from 12 random bytes (one letter each; 32 letters, so no letter is likelier than another). */
export const cardCodeFrom = (bytes: Uint8Array) => Array.from(bytes.slice(0, 12), (b) => CARD_ALPHABET[b % 32]).join('');

/** The card code a scanned QR holds, or null. */
export function cardCodeOf(scanned: unknown): string | null {
  if (typeof scanned !== 'string') return null;
  const text = scanned.trim();
  const prefix = CARD_PREFIXES.find((p) => text.startsWith(p));
  if (!prefix) return null;
  const code = text.slice(prefix.length).toUpperCase();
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

// ---------------------------------------------------------------- card scans kept offline (docs/DECISIONS.md D140)

/** A scan's own id, made by the kiosk (a UUID, or another random id of letters, digits and dashes; no underscore). */
export const SCAN_ID = /^[a-z0-9-]{8,64}$/i;
/** A scan's signature: HMAC-SHA256 with the kiosk's secret, base64url without padding. */
export const SCAN_SIG = /^[\w-]{43}$/;

/**
 * What a kiosk signs for each card scan, at the moment of the scan: its own id, the scan's id, what the card held and
 * when (the kiosk's clock, ms). The same text on both sides, one field per line.
 */
export const scanMessage = (kioskId: string, scanId: string, card: string, at: number) => `${kioskId}\n${scanId}\n${card}\n${at}`;

/** A scan sent within this long of being made counts as live: it is recorded at the server's time. */
export const LIVE_SCAN_MS = 60_000;
/** A scan kept offline longer than this is refused (Friday's check-ins never land on Monday). */
export const OFFLINE_MAX_MS = 24 * 3_600_000;
/** A kiosk's clock may be this far out between scanning and sending before the times are taken as made up. */
const CLOCK_SLACK_MS = 5_000;

/**
 * When a card scan happened, by the server's clock: the kiosk's time of the scan (`at`) corrected by how far its clock
 * is from the server's when it sent it (`sentAt`), so a tablet whose clock is wrong still records the right time. Sent
 * within a minute: now (live). Otherwise it was kept offline: refused when older than a day, before the kiosk was paired
 * (its key did not exist yet), or with times that cannot be (scanned after it was sent).
 */
export function scanTime(s: { at: number; sentAt: number | null; now: number; pairedAt: number | null }): { at: number; offline: boolean } | 'TOO_OLD' {
  const sent = s.sentAt ?? s.at;
  if (!Number.isFinite(s.at) || !Number.isFinite(sent) || s.at > sent + CLOCK_SLACK_MS) return 'TOO_OLD';
  const trueAt = Math.min(s.at + (s.now - sent), s.now);
  if (s.now - trueAt <= LIVE_SCAN_MS) return { at: s.now, offline: false };
  if (trueAt < s.now - OFFLINE_MAX_MS) return 'TOO_OLD';
  if (s.pairedAt !== null && trueAt < s.pairedAt - CLOCK_SLACK_MS) return 'TOO_OLD';
  return { at: trueAt, offline: true };
}

/** Why someone leaves before their shift ends, as the kiosk asks (in plain words on the kiosk; the code is stored). */
export const EARLY_REASONS = ['UNWELL', 'FAMILY', 'BRANCH_WORK', 'MANAGER_ALLOWED', 'OTHER'] as const;
export type EarlyReason = (typeof EARLY_REASONS)[number];
/** An early-leave reason is taken this long after the check-out (the kiosk asks for a minute; a slow network gets more). */
export const REASON_MS = 15 * 60_000;

/** Photos taken at kiosk scans are kept this many days, then deleted (docs/DECISIONS.md D140). */
export const SCAN_PHOTO_DAYS = 40;
/** A scan photo's largest size: a small JPEG the kiosk makes from its camera's picture. */
export const SCAN_PHOTO_MAX_BYTES = 120_000;

// ---------------------------------------------------------------- when a kiosk was out of touch (docs/DECISIONS.md D140)

/**
 * A kiosk awake asks StoryMaze what to show every 5 minutes: a silence longer than this between two of its calls is a
 * time it was out of touch (no internet, switched off), which StoryMaze notes as a gap.
 */
export const GAP_MS = 10 * 60_000;
/**
 * A scan kept offline this recent is taken without a noted gap: the internet dropped for a moment between two of the
 * kiosk's calls. It bounds how far back anyone holding the kiosk's key could date a scan while the kiosk is online.
 */
export const RECENT_OFFLINE_MS = 15 * 60_000;
/** At most this many gaps are kept on a kiosk (the last day's; older ones can't hold a scan StoryMaze would take). */
export const GAPS_KEPT = 48;
/** The time of a scan is worked out from the tablet's clock: this much either side of a gap still counts. */
const GAP_SLACK_MS = 2 * 60_000;

/** A time a kiosk was out of touch: from its last call before the silence to its first call after (server times, ms). */
export interface Gap {
  from: number;
  to: number;
}

/**
 * The gaps to keep once a kiosk calls at `now`, last heard from at `lastSeen`: a new one when the silence was longer
 * than GAP_MS, and none older than a scan StoryMaze would still take.
 */
export function gapsAfterCall(gaps: readonly Gap[], lastSeen: number | null, now: number): Gap[] {
  const kept = gaps.filter((g) => g.to >= now - OFFLINE_MAX_MS - GAP_SLACK_MS);
  if (lastSeen !== null && now - lastSeen > GAP_MS && !kept.some((g) => g.from === lastSeen)) kept.push({ from: lastSeen, to: now });
  return kept.slice(-GAPS_KEPT);
}

/**
 * Whether a scan kept offline could have been made when it says (`at`, by the server's clock): recently (a moment's
 * drop), or while the kiosk was out of touch. A scan dated while StoryMaze was hearing from the kiosk was not kept
 * offline: someone holding the kiosk's key is dating a scan back.
 */
export const couldBeOffline = (at: number, now: number, gaps: readonly Gap[]) => now - at <= RECENT_OFFLINE_MS || gaps.some((g) => at >= g.from - GAP_SLACK_MS && at <= g.to + GAP_SLACK_MS);

/**
 * Refusals of a scan sent from the kiosk's queue that may pass if it is sent again, so the kiosk keeps it: StoryMaze
 * busy, the kiosk's place or its organization, a module switched off (and a key switched off, which ends the queue).
 * Any other refusal of a signed scan is final: the kiosk drops the scan, and StoryMaze notes it and tells the branch
 * (kioskScans.ts `noteRefusedScan`). The kiosk page holds the same list (apps/web/src/data/kiosk.ts).
 */
export const SCAN_TRY_LATER: readonly string[] = ['INTERNAL', 'BUSY', 'RATE_LIMITED', 'MODULE_OFF', 'LOCATION_NEEDED', 'KIOSK_AWAY', 'ORG_INACTIVE', 'KIOSK_OFF'];
