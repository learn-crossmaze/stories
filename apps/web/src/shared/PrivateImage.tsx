// Album photos (docs/ALBUMS.md §4, D77): stored in Cloud Storage with no public address and no download token. The
// browser asks the Storage API for them as the person signed in, and the Storage rules let them through only while
// the person holds an unexpired pass to the album, which the server gives when the album is opened. Each image is
// held in memory once read (a blob: address), for the life of the page.
import { useEffect, useState } from 'react';

import { loadBlob } from '../data/storage';
import { t } from '../strings';

const read = new Map<string, Promise<string>>();

/** A stored file's blob: address, read once per page. */
export function privateImageUrl(path: string): Promise<string> {
  let url = read.get(path);
  if (!url) {
    url = loadBlob(path).then((blob) => URL.createObjectURL(blob));
    // A failure (no pass yet, offline) is not kept: the next showing tries again.
    url.catch(() => read.delete(path));
    read.set(path, url);
  }
  return url;
}

/** An album photo or its small copy. `alt` says what it shows (its caption, or the album and its number). */
export function PrivateImage({ path, alt, className, width, height }: { path: string; alt: string; className?: string; width?: number; height?: number }) {
  const [state, setState] = useState<{ path: string; url: string | null; failed: boolean }>({ path, url: null, failed: false });
  useEffect(() => {
    let live = true;
    privateImageUrl(path).then(
      (url) => live && setState({ path, url, failed: false }),
      () => live && setState({ path, url: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [path]);
  const shown = state.path === path ? state : { url: null, failed: false };
  if (shown.failed) {
    return (
      <span className={`private-image private-image-missing ${className ?? ''}`} {...(alt ? { role: 'img', 'aria-label': `${alt} (${t.imageNotLoaded})` } : {})}>
        {t.imageNotLoaded}
      </span>
    );
  }
  // An image with no words of its own (alt="": the text beside it says it) stays out of what screen readers read.
  if (!shown.url) return <span className={`private-image private-image-loading ${className ?? ''}`} {...(alt ? { role: 'img', 'aria-label': alt } : { 'aria-hidden': true })} aria-busy="true" />;
  return <img src={shown.url} alt={alt} className={className} width={width} height={height} loading="lazy" decoding="async" />;
}
