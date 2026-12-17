import type { BuildStamp } from '../../buildStamp';
import { t } from '../strings';
import { todayIST } from './dates';

// Which build of Stories this is (vite.config.ts writes it in): the account menu shows it, Master control → Versions
// tells it in full, and open tabs compare it with /version.json to offer a newer release (newVersion.ts).
declare const __STORIES_BUILD__: BuildStamp | undefined;

export type { BuildStamp };

/** This build; empty where nothing stamped it (a test run without Vite's define). */
export const build: BuildStamp = typeof __STORIES_BUILD__ === 'undefined' ? { commit: '', builtAt: '' } : __STORIES_BUILD__;

/** The commit as people quote it (7 characters), or "local build". */
export const shortCommit = (b: BuildStamp = build) => (b.commit ? b.commit.slice(0, 7) : t.localBuild);

/** "2026.12.17 · 4926e8c": the day it was built (India time) and its commit. */
export function versionOf(b: BuildStamp = build): string {
  const builtAt = Date.parse(b.builtAt);
  if (Number.isNaN(builtAt)) return shortCommit(b);
  return `${todayIST(new Date(builtAt)).replaceAll('-', '.')} · ${shortCommit(b)}`;
}

/** Two stamps of different builds (a missing one is never "different": nothing to compare). */
export const differentBuild = (a: BuildStamp, b: BuildStamp | null) => !!b && !!b.builtAt && (a.commit !== b.commit || a.builtAt !== b.builtAt);
