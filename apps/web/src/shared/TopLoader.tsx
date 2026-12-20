import { useEffect, useState, useSyncExternalStore } from 'react';

import { loadingCount, onLoading } from './loadingBar';

/** Shown only when the wait is longer than this: fast answers show nothing, so it never flickers. */
export const SHOW_AFTER_MS = 150;
/** Once shown, it stays this long after the wait ends, so it never blinks. */
export const MIN_SHOWN_MS = 300;

/**
 * A thin bar across the top of the screen while the console waits for the server or a page (loadingBar.ts), as in
 * LITMUS. It is only a hint for the eye: hidden from screen readers, which would otherwise hear it on every call
 * (the page's own loading states say what is loading). With reduced motion set, it does not slide (styles.css).
 */
export function TopLoader() {
  const busy = useSyncExternalStore(onLoading, loadingCount, () => 0) > 0;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (busy) {
      if (shown) return;
      const timer = window.setTimeout(() => setShown(true), SHOW_AFTER_MS);
      return () => window.clearTimeout(timer);
    }
    if (!shown) return;
    const timer = window.setTimeout(() => setShown(false), MIN_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [busy, shown]);
  if (!shown) return null;
  return (
    <div className="top-loader" aria-hidden="true">
      <span className="top-loader-bar" />
    </div>
  );
}
