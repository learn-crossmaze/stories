import type { DocumentReference, DocumentSnapshot } from 'firebase-admin/firestore';

import { IN_PRODUCTION } from './options.js';

// A few seconds' memory, per instance, of documents read on busy paths and changed rarely: an organization's or a
// branch's own document when a page only shows its name, colours or address (docs/ARCHITECTURE.md §5, Read cache).
// Each such read is billed and waited for; the same few documents are read again and again by every scan at the
// desk, every opening of the member area, every email sent.
//
// Rules, so a remembered copy never decides anything:
//   - Only for what is shown. A permission, a rule, a status that allows or refuses, a secret: read fresh, in the
//     transaction when there is one (`tx.get`). This never runs inside a transaction: it is not passed one.
//   - Settings pages read fresh (they show what was just saved). A command forgets what this instance remembers of
//     its organization once it commits (core/callable.ts), so whoever saved sees it at once; other instances may
//     show the old value for up to READ_CACHE_MS.
//   - A read that failed is not remembered: the next call reads again.
//   - Off in tests and the emulators (core/options.ts IN_PRODUCTION), which read every time; a test switches it on.
// The module switches (core/modules.ts, 30 seconds) and the notification settings (core/notifySettings.ts) keep their
// own copies the same way; roles need no read (they are compiled into the code and copied into each membership).

/** How long a document is remembered. */
export const READ_CACHE_MS = 5_000;
/** At most this many documents per instance (the oldest go first). */
const MAX_ENTRIES = 2_000;

let on = IN_PRODUCTION;
const entries = new Map<string, { at: number; value: Promise<unknown> }>();

/** Switches the cache on or off (on for the live project; tests switch it on), forgetting everything. */
export function enableReadCache(enabled = true): void {
  on = enabled;
  entries.clear();
}

/** How many reads are remembered (tests). */
export const rememberedReads = () => entries.size;

/**
 * `load()`'s answer, as this instance last had it for `key` if that was under `ttlMs` ago; else loaded now. Calls
 * that ask at the same time share one read.
 */
export function remember<T>(key: string, load: () => Promise<T>, ttlMs = READ_CACHE_MS, now = Date.now()): Promise<T> {
  if (!on) return load();
  const hit = entries.get(key);
  if (hit && now - hit.at < ttlMs) return hit.value as Promise<T>;
  entries.delete(key);
  if (entries.size >= MAX_ENTRIES) {
    for (const [k, v] of entries) if (now - v.at >= READ_CACHE_MS) entries.delete(k);
    while (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value as string);
  }
  const value = load();
  entries.set(key, { at: now, value });
  value.catch(() => {
    if (entries.get(key)?.value === value) entries.delete(key);
  });
  return value;
}

const docKey = (path: string) => `doc:${path}`;

/** A document as this instance read it in the last READ_CACHE_MS (see the rules above: for what is shown only). */
export const cachedDoc = (ref: DocumentReference): Promise<DocumentSnapshot> => remember(docKey(ref.path), () => ref.get());

/**
 * Forgets the documents remembered at `path` and under it (`orgs/o1` takes the organization and its branches), or
 * everything.
 */
export function forgetReads(path?: string): void {
  if (path === undefined) {
    entries.clear();
    return;
  }
  const key = docKey(path);
  for (const k of entries.keys()) if (k === key || k.startsWith(`${key}/`)) entries.delete(k);
}
