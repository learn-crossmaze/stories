import type { BuildInfo, BuildStamp } from '../../buildStamp';
import { t } from '../strings';
import { todayIST } from './dates';

// Which build of StoryMaze this is: index.html names it in a meta tag (staffBuildFiles in buildStamp.ts), so the
// JavaScript stays the same from one build of the same code to the next. The account menu shows it, Master Control →
// Versions tells it in full, and open tabs compare its id with /version.json to offer a newer release (newVersion.ts).

export type { BuildInfo, BuildStamp };

/** BUILD_META in buildStamp.ts (not imported: that file is for the build, not the browser). */
const META = 'stories-build';

/** The build the page names; empty where nothing did (development has no id, tests have no tag). */
export function readBuild(doc: Document = document): BuildInfo {
  const meta = doc.querySelector<HTMLMetaElement>(`meta[name="${META}"]`);
  return { id: meta?.content ?? '', commit: meta?.dataset.commit ?? '', builtAt: meta?.dataset.builtAt ?? '' };
}

/** This build. */
export const build: BuildInfo = readBuild();

/** The commit as people quote it (7 characters), or "local build". */
export const shortCommit = (b: BuildStamp = build) => (b.commit ? b.commit.slice(0, 7) : t.localBuild);

/** "2026.12.17 · 4926e8c": the day it was built (India time) and its commit. */
export function versionOf(b: BuildStamp = build): string {
  const builtAt = Date.parse(b.builtAt);
  if (Number.isNaN(builtAt)) return shortCommit(b);
  return `${todayIST(new Date(builtAt)).replaceAll('-', '.')} · ${shortCommit(b)}`;
}

/**
 * Two builds whose apps differ (by id: a release built from another commit, or at another time, but with the same
 * code is the same app). A build without an id is never "different": nothing to compare.
 */
export const differentBuild = (a: BuildInfo, b: BuildInfo | null) => !!b && !!a.id && !!b.id && a.id !== b.id;
