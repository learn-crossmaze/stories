import { useEffect } from 'react';

import { useAuth } from './AuthContext';

// How long a staff console session lasts (as LITMUS's "Keep me signed in"). Staff choose at sign-in: kept signed in
// (the default) lasts up to 30 days on that device; not kept, for a shared counter computer, ends when the browser
// closes (Firebase's session persistence, repository.ts) and at the latest 12 hours after signing in. The console
// checks when it opens, whenever its window comes back into focus, and every few minutes in between; the sign-in
// page then says why (SignIn.tsx). The server's own token rules are unchanged: this is about a computer left open.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The longest staff session, from the moment of signing in (an organisation may set shorter ones, below). */
export const SESSION_LIMITS = {
  /** "Keep me signed in" ticked. */
  keptDays: 30,
  /** Not ticked: a shared counter computer. */
  notKeptHours: 12,
} as const;

/**
 * The limits in use: the organisation's own from Master Control → Signing in (D95), never longer than the most above.
 * 0 days kept: a kept session ends as one not kept does.
 */
let limits: { keptDays: number; notKeptHours: number } = { ...SESSION_LIMITS };

/** Set by the console once it has read the organisation's settings (AdminShell). */
export function setSessionLimits(next: { keptDays: number; notKeptHours: number }): void {
  const within = (v: number, most: number, least: number) => (Number.isFinite(v) ? Math.min(most, Math.max(least, Math.floor(v))) : most);
  limits = { keptDays: within(next.keptDays, SESSION_LIMITS.keptDays, 0), notKeptHours: within(next.notKeptHours, SESSION_LIMITS.notKeptHours, 1) };
}

/** How long a session may last, kept signed in or not. */
export const sessionLimitMs = (kept: boolean) => (kept && limits.keptDays > 0 ? limits.keptDays * DAY_MS : limits.notKeptHours * HOUR_MS);

/** Whether a session that began at `signedInAt` (ms) is over at `now`. */
export const sessionOver = (signedInAt: number, kept: boolean, now = Date.now()) => now - signedInAt >= sessionLimitMs(kept);

/** How often an open console checks, between focus changes (a counter screen may stay in front for days). */
export const SESSION_CHECK_EVERY_MS = 5 * 60_000;

const KEEP_KEY = 'stories.keepSignedIn';
const ENDED_KEY = 'stories.sessionEnded';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const storage = (kind: 'local' | 'session'): Store | null => {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
};

/**
 * The choice made at sign-in. `uid` and `at` (the sign-in's auth_time) name the sign-in it was made for: the console
 * fills them in when it first sees that sign-in (`keptSignedIn`), so a choice left behind by an earlier sign-in, in
 * this tab or on this device, never applies to a later one.
 */
interface KeepChoice {
  keep: boolean;
  uid?: string;
  at?: number;
}

function readChoice(kind: 'local' | 'session'): KeepChoice | null {
  try {
    const raw = storage(kind)?.getItem(KEEP_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Record<keyof KeepChoice, unknown>> | null;
    if (typeof v?.keep !== 'boolean') return null;
    return typeof v.uid === 'string' && typeof v.at === 'number' ? { keep: v.keep, uid: v.uid, at: v.at } : { keep: v.keep };
  } catch {
    return null;
  }
}

function writeChoice(kind: 'local' | 'session', choice: KeepChoice): void {
  try {
    storage(kind)?.setItem(KEEP_KEY, JSON.stringify(choice));
  } catch {
    // Storage switched off: the session counts as kept, the longer limit.
  }
}

/** The store a choice is kept in: where the sign-in itself is kept, this tab when not kept, the device when kept. */
const storeFor = (keep: boolean) => (keep ? 'local' : 'session');

/** Remembers the choice made at sign-in, waiting for the sign-in it precedes (see `keptSignedIn`). */
export function rememberKeep(keep: boolean): void {
  // This tab's earlier choice goes: a kept sign-in replaces whatever this tab had.
  if (keep) {
    try {
      storage('session')?.removeItem(KEEP_KEY);
    } catch {
      // Nothing to forget.
    }
  }
  writeChoice(storeFor(keep), { keep });
}

/** The sign-in didn't happen after all (a wrong password, a closed window): its choice waits for no other. */
export function forgetKeep(keep: boolean): void {
  const kind = storeFor(keep);
  if (readChoice(kind)?.uid !== undefined) return;
  try {
    storage(kind)?.removeItem(KEEP_KEY);
  } catch {
    // Nothing to forget.
  }
}

/**
 * Whether the sign-in `uid` made at `signedInAt` (its auth_time, ms) was kept signed in: the choice tied to it, or
 * else the choice still waiting for its sign-in (this tab's own first), which is then tied to it. A choice tied to
 * any other sign-in is an earlier one's and is passed over. With no choice the sign-in was kept: before the choice
 * existed, that was the only way.
 */
export function keptSignedIn(uid: string, signedInAt: number): boolean {
  const kinds = ['session', 'local'] as const;
  const found = kinds.map((kind) => ({ kind, choice: readChoice(kind) }));
  const mine = found.find(({ choice }) => choice?.uid === uid && choice.at === signedInAt)?.choice;
  if (mine) return mine.keep;
  const waiting = found.find(({ choice }) => choice && choice.uid === undefined);
  if (!waiting?.choice) return true;
  writeChoice(waiting.kind, { keep: waiting.choice.keep, uid, at: signedInAt });
  return waiting.choice.keep;
}

/** The limit that ended a session, as the sign-in page words it: whole days, else hours. */
export type SessionEnd = { days: number } | { hours: number };

const endOf = (ms: number): SessionEnd => (ms % DAY_MS === 0 ? { days: ms / DAY_MS } : { hours: Math.max(1, Math.round(ms / HOUR_MS)) });

/**
 * For the sign-in page: this tab was signed out because the session was over, and the limit that ended it (the
 * organisation's own may be shorter than the most, D95), so the page says how long sessions last there.
 */
function noteSessionEnded(limitMs: number): void {
  try {
    storage('session')?.setItem(ENDED_KEY, String(limitMs));
  } catch {
    // The sign-in page just won't say why.
  }
}

/** Why the last session in this tab ended, when the limit ended it (then forgotten with `clearSessionEnded`). */
export function sessionEnded(): SessionEnd | null {
  try {
    const v = storage('session')?.getItem(ENDED_KEY);
    if (!v) return null;
    // Noted before the limit was kept with it: the most for that kind of session.
    if (v === 'kept') return { days: SESSION_LIMITS.keptDays };
    if (v === 'notKept') return { hours: SESSION_LIMITS.notKeptHours };
    const ms = Number(v);
    return Number.isSafeInteger(ms) && ms > 0 ? endOf(ms) : null;
  } catch {
    return null;
  }
}

export function clearSessionEnded(): void {
  try {
    storage('session')?.removeItem(ENDED_KEY);
  } catch {
    // Nothing to forget.
  }
}

/**
 * Signs staff out once their session is over: checked when the console opens, when its window comes back into
 * focus or view, and every few minutes. Used by the staff app's console gate (routes.tsx).
 */
export function useSessionLimit(): void {
  const { user, repo } = useAuth();
  const uid = user?.uid;
  useEffect(() => {
    if (!uid) return;
    let live = true;
    const check = () => {
      repo.signedInAt().then(
        (at) => {
          if (!live || at === null) return;
          const kept = keptSignedIn(uid, at);
          if (!sessionOver(at, kept)) return;
          live = false;
          noteSessionEnded(sessionLimitMs(kept));
          void repo.signOut();
        },
        () => undefined, // Offline, say: checked again at the next focus.
      );
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(check, SESSION_CHECK_EVERY_MS);
    return () => {
      live = false;
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, [repo, uid]);
}
