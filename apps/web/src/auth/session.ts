import { useEffect } from 'react';

import { useAuth } from './AuthContext';

// How long a staff console session lasts (as LITMUS's "Keep me signed in"). Staff choose at sign-in: kept signed in
// (the default) lasts up to 30 days on that device; not kept, for a shared counter computer, ends when the browser
// closes (Firebase's session persistence, repository.ts) and at the latest 12 hours after signing in. The console
// checks when it opens, whenever its window comes back into focus, and every few minutes in between; the sign-in
// page then says why (SignIn.tsx). The server's own token rules are unchanged: this is about a computer left open.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The longest staff session, from the moment of signing in: every limit lives here. */
export const SESSION_LIMITS = {
  /** "Keep me signed in" ticked. */
  keptDays: 30,
  /** Not ticked: a shared counter computer. */
  notKeptHours: 12,
} as const;

/** How long a session may last, kept signed in or not. */
export const sessionLimitMs = (kept: boolean) => (kept ? SESSION_LIMITS.keptDays * DAY_MS : SESSION_LIMITS.notKeptHours * HOUR_MS);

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
 * Remembers the choice made at sign-in, where the sign-in itself is kept: in this tab only when not kept (it goes
 * with the tab), on the device when kept.
 */
export function rememberKeep(keep: boolean): void {
  try {
    storage(keep ? 'session' : 'local')?.removeItem(KEEP_KEY);
    storage(keep ? 'local' : 'session')?.setItem(KEEP_KEY, keep ? '1' : '0');
  } catch {
    // Storage switched off: the session counts as kept, the longer limit.
  }
}

/** Whether this session was kept signed in. A sign-in from before the choice existed was kept (it was the only way). */
export function keptSignedIn(): boolean {
  try {
    return (storage('session')?.getItem(KEEP_KEY) ?? storage('local')?.getItem(KEEP_KEY)) !== '0';
  } catch {
    return true;
  }
}

export type SessionEnd = 'kept' | 'notKept';

/** For the sign-in page: this tab was signed out because the session was over. */
function noteSessionEnded(kept: boolean): void {
  try {
    storage('session')?.setItem(ENDED_KEY, kept ? 'kept' : 'notKept');
  } catch {
    // The sign-in page just won't say why.
  }
}

/** Why the last session in this tab ended, when the limit ended it (then forgotten with `clearSessionEnded`). */
export function sessionEnded(): SessionEnd | null {
  try {
    const v = storage('session')?.getItem(ENDED_KEY);
    return v === 'kept' || v === 'notKept' ? v : null;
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
          const kept = keptSignedIn();
          if (!sessionOver(at, kept)) return;
          live = false;
          noteSessionEnded(kept);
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
