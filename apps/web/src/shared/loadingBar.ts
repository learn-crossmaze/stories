// What the person is waiting for (as LITMUS's loadingBar.ts): every command (a save), a page's code being fetched,
// and a read started within a moment of a click, a key or a page change, or while something they wait for is still
// running or has only just ended (the list read again after a save, a page's reads once its slow code arrives, a read
// that needs the answer of another). Background refreshes (the menu's counts every few minutes) start on their own
// clock, away from all of these, and are left out, so the bar never moves while nobody asked for anything.
// The bar (TopLoader.tsx) shows while any of them is still waiting.

const listeners = new Set<() => void>();
let waiting = 0;
/** Opening the app counts as asking. */
let lastAction = Date.now();
/** When the last thing the person waited for ended. */
let lastEnded = Number.NEGATIVE_INFINITY;

/** A read started this soon after the person did something, or after a wait of theirs ended, is one they wait for. */
export const ASKED_WITHIN_MS = 1000;

if (typeof window !== 'undefined') {
  const acted = () => {
    lastAction = Date.now();
  };
  for (const type of ['pointerdown', 'keydown', 'popstate']) window.addEventListener(type, acted, { capture: true, passive: true });
}

const tell = () => listeners.forEach((l) => l());

/**
 * Whether a read starting now is one the person is waiting for: they clicked, typed or moved page just now, or
 * something they wait for is still running or has only just ended (a read that follows on from it).
 */
export function justAsked(): boolean {
  const now = Date.now();
  return waiting > 0 || now - lastAction <= ASKED_WITHIN_MS || now - lastEnded <= ASKED_WITHIN_MS;
}

/** Something the person waits for has started; call the result when it ends, answered or failed (once is enough). */
export function waitingFor(): () => void {
  waiting++;
  tell();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    waiting = Math.max(0, waiting - 1);
    lastEnded = Date.now();
    tell();
  };
}

/** `work`, counted while it runs. */
export async function track<T>(work: Promise<T>): Promise<T> {
  const done = waitingFor();
  try {
    return await work;
  } finally {
    done();
  }
}

/** How many things the person is waiting for now. */
export const loadingCount = () => waiting;

/** Calls `listener` whenever that number changes; returns the unsubscribe. */
export function onLoading(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
