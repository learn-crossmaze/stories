import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileProblem } from '../admin/catalogue/invoice/problems';
import { readFiles } from '../admin/catalogue/invoice/readFiles';
import { atMost, untilAborted } from '../admin/catalogue/invoice/waiting';
import { installChunkReload, loadOptional } from '../shared/staleChunks';

// A reader whose code can't be fetched (offline, or a new version was published): Vite tells the page, then the import fails.
const failing = vi.hoisted(() => ({ events: [] as Event[] }));
vi.mock('../admin/catalogue/invoice/readPdf', () => {
  const event = new Event('vite:preloadError', { cancelable: true });
  failing.events.push(event);
  window.dispatchEvent(event);
  throw new TypeError('Failed to fetch dynamically imported module: /assets/readPdf.js');
});

const RELOADED = 'stories:reloadedForUpdate';

describe('a reader that cannot be loaded', () => {
  beforeEach(() => sessionStorage.clear());

  it('is said, and does not reload the page with the list on it', async () => {
    installChunkReload();
    const file = new File(['%PDF-1.7 '], 'invoice.pdf');
    const [read] = await readFiles([file], { signal: new AbortController().signal, onProgress: () => undefined });
    expect(read).toMatchObject({ names: ['invoice.pdf'], problem: 'readerMissing', reading: null });
    expect(failing.events.length).toBeGreaterThan(0);
    expect(failing.events.every((e) => !e.defaultPrevented)).toBe(true);
    expect(sessionStorage.getItem(RELOADED)).toBeNull();
  });

  it('leaves the reload to the pages, which cannot do without theirs', async () => {
    const target = new EventTarget();
    installChunkReload(target as Window);
    // Reloaded a moment ago: it isn't tried again, but it was asked for.
    const storage = vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(String(Date.now()));
    await loadOptional(() => Promise.reject(new Error('gone'))).catch(() => undefined);
    await loadOptional(async () => target.dispatchEvent(new Event('vite:preloadError', { cancelable: true })));
    expect(storage).not.toHaveBeenCalled();
    target.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
    expect(storage).toHaveBeenCalledWith(RELOADED);
    storage.mockRestore();
  });
});

describe('waiting for a reader', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('ends at once when stopped, whatever is still running', async () => {
    const run = new AbortController();
    const waiting = untilAborted(new Promise(() => undefined), run.signal);
    run.abort();
    await expect(waiting).rejects.toBe(run.signal.reason);
    await expect(untilAborted(Promise.resolve(1), run.signal)).rejects.toBe(run.signal.reason);
  });

  it('gives up on a page that never finishes', async () => {
    const late = atMost(new Promise(() => undefined), 1000).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1000);
    const problem = await late;
    expect(problem).toBeInstanceOf(FileProblem);
    expect((problem as FileProblem).kind).toBe('tooSlow');
    await expect(atMost(Promise.resolve(7), 1000)).resolves.toBe(7);
  });
});
