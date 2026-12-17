import { useEffect, useState } from 'react';

import { build, type BuildInfo, differentBuild } from './buildInfo';

// A release published while a tab is open: every build writes /version.json (staffBuildFiles in buildStamp.ts), and
// the open page asks for it now and then. When it names another app (another id: a release that didn't change the app
// keeps its id), the page offers to reload (NewVersionBar). Pages whose code already went missing still reload by
// themselves (staleChunks.ts).

/** How often an open tab asks (it also asks when it comes back into view). */
export const CHECK_EVERY_MS = 10 * 60_000;
/** Coming back into view this soon after asking doesn't ask again. */
export const FOCUS_GAP_MS = 60_000;
export const VERSION_URL = '/version.json';

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The build the server publishes now, or null when it can't tell (offline, no file, something else answered). */
export async function publishedBuild(fetcher: Fetch = (url, init) => fetch(url, init), url = VERSION_URL): Promise<BuildInfo | null> {
  try {
    const response = await fetcher(url, { cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object') return null;
    const { id, commit, builtAt } = data as Record<string, unknown>;
    if (typeof id !== 'string' || !id) return null;
    return { id, commit: typeof commit === 'string' ? commit : '', builtAt: typeof builtAt === 'string' ? builtAt : '' };
  } catch {
    return null;
  }
}

export interface NewVersionOptions {
  /** This page's build. */
  mine?: BuildInfo;
  /** Production builds only by default: a development server has no version file. */
  enabled?: boolean;
  fetcher?: Fetch;
  every?: number;
}

/**
 * The newer build the server publishes, once it does (null until then): asked every ten minutes while the tab is in
 * view, and when it comes back into view (at most once a minute).
 */
export function useNewVersion({ mine = build, enabled = import.meta.env.PROD, fetcher, every = CHECK_EVERY_MS }: NewVersionOptions = {}): BuildInfo | null {
  const [newer, setNewer] = useState<BuildInfo | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    // The page has just loaded, so it is the newest build for now.
    let asked = Date.now();
    const hidden = () => document.visibilityState === 'hidden';
    const check = async () => {
      asked = Date.now();
      const published = await publishedBuild(fetcher);
      if (stopped || !published) return;
      // The same build again (a release taken back) means this page is current after all.
      setNewer((shown) => (!differentBuild(mine, published) ? null : shown && !differentBuild(shown, published) ? shown : published));
    };
    const timer = window.setInterval(() => {
      if (!hidden()) void check();
    }, every);
    const onBack = () => {
      if (!hidden() && Date.now() - asked >= FOCUS_GAP_MS) void check();
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [mine, enabled, fetcher, every]);
  return newer;
}
