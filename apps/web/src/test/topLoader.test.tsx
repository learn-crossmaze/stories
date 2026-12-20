import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The top loading bar: shown only for waits longer than a moment, kept a moment so it never blinks, hidden from
// screen readers, and fed by the server calls the person waits for (data/api.ts) and by pages' code arriving.
type Sent = Record<string, unknown> & { action: string };
const pending: { data: Sent; answer: (v: unknown) => void; fail: (e: unknown) => void }[] = [];

vi.mock('firebase/functions', () => ({
  httpsCallable: () => (data: Sent) => new Promise((answer, fail) => pending.push({ data, answer: (v) => answer({ data: v }), fail })),
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));

const { call, command } = await import('../data/api');
const { ASKED_WITHIN_MS, loadingCount, track, waitingFor } = await import('../shared/loadingBar');
const { MIN_SHOWN_MS, SHOW_AFTER_MS, TopLoader } = await import('../shared/TopLoader');

const bar = () => document.querySelector('.top-loader');
/** Starts a wait, as a server call would (inside act: the bar takes it in at once). */
const start = () => {
  let done = () => {};
  act(() => {
    done = waitingFor();
  });
  return () => act(() => done());
};
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
/** Lets settled promises run their `finally`. */
const flush = () => act(async () => undefined);

beforeEach(() => {
  vi.useFakeTimers();
  pending.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('top loading bar', () => {
  it('shows after a short wait, stays a moment after it ends, and is not read out', async () => {
    render(<TopLoader />);
    const done = start();
    await wait(SHOW_AFTER_MS - 10);
    expect(bar()).toBeNull();
    await wait(20);
    expect(bar()).toBeInTheDocument();
    expect(bar()).toHaveAttribute('aria-hidden', 'true');
    expect(bar()).not.toHaveAttribute('role');
    done();
    done(); // Ending twice counts once.
    expect(loadingCount()).toBe(0);
    await wait(MIN_SHOWN_MS - 10);
    expect(bar()).toBeInTheDocument();
    await wait(20);
    expect(bar()).toBeNull();
  });

  it('shows nothing for a quick answer', async () => {
    render(<TopLoader />);
    const done = start();
    await wait(SHOW_AFTER_MS / 2);
    done();
    await wait(SHOW_AFTER_MS + MIN_SHOWN_MS);
    expect(bar()).toBeNull();
  });

  it('stays while any of several waits is still going', async () => {
    render(<TopLoader />);
    const first = start();
    const second = start();
    await wait(SHOW_AFTER_MS + 1);
    first();
    await wait(MIN_SHOWN_MS * 2);
    expect(bar()).toBeInTheDocument();
    second();
    await wait(MIN_SHOWN_MS + 1);
    expect(bar()).toBeNull();
  });

  it('counts tracked work until it settles, failed or not', async () => {
    const ok = track(Promise.resolve('page'));
    expect(loadingCount()).toBe(1);
    await expect(ok).resolves.toBe('page');
    const broken = track(Promise.reject(new Error('chunk')));
    expect(loadingCount()).toBe(1);
    await expect(broken).rejects.toThrow('chunk');
    expect(loadingCount()).toBe(0);
  });
});

describe('server calls on the bar', () => {
  it('counts every command while it runs', async () => {
    const saved = command('books-create', { title: 'Matilda' });
    await flush();
    expect(loadingCount()).toBe(1);
    pending[0].answer({ bookId: 'b1' });
    await expect(saved).resolves.toEqual({ bookId: 'b1' });
    expect(loadingCount()).toBe(0);
  });

  it('counts a read the person just asked for, not one a page starts by itself later', async () => {
    window.dispatchEvent(new Event('pointerdown'));
    const asked = call('members-search', { q: 'asha' });
    await flush();
    expect(loadingCount()).toBe(1);
    pending[0].fail(new Error('offline'));
    await expect(asked).rejects.toBeTruthy();
    expect(loadingCount()).toBe(0);

    // Minutes later, a background refresh: the bar stays still.
    vi.advanceTimersByTime(ASKED_WITHIN_MS + 1);
    const refresh = call('circulation-waitingCounts', {});
    await flush();
    expect(pending).toHaveLength(2);
    expect(loadingCount()).toBe(0);
    pending[1].answer({});
    await refresh;
  });

  it('counts the reads that follow on from a slow save or a slow page, however long after the click', async () => {
    window.dispatchEvent(new Event('pointerdown'));
    const saved = command('members-update', { memberId: 'm1' });
    await flush();
    // The save takes a while: the click is long past when it answers, and the list is read again.
    vi.advanceTimersByTime(3 * ASKED_WITHIN_MS);
    pending[0].answer({});
    await saved;
    expect(loadingCount()).toBe(0);
    const reload = call('members-list', {});
    await flush();
    expect(loadingCount()).toBe(1);
    // A read that starts while that one is still running, long after, counts too.
    vi.advanceTimersByTime(3 * ASKED_WITHIN_MS);
    const more = call('members-photos', {});
    await flush();
    expect(loadingCount()).toBe(2);
    pending[1].answer([]);
    pending[2].answer([]);
    await Promise.all([reload, more]);
    expect(loadingCount()).toBe(0);

    // A page whose code is slow to arrive: its first reads count.
    vi.advanceTimersByTime(3 * ASKED_WITHIN_MS);
    let arrive = () => {};
    const page = track(new Promise<void>((resolve) => (arrive = resolve)));
    vi.advanceTimersByTime(3 * ASKED_WITHIN_MS);
    arrive();
    await page;
    const first = call('members-get', { memberId: 'm1' });
    await flush();
    expect(loadingCount()).toBe(1);
    pending[3].answer({});
    await first;

    // Once all that is a moment past, a background refresh still leaves the bar alone.
    vi.advanceTimersByTime(ASKED_WITHIN_MS + 1);
    const refresh = call('circulation-waitingCounts', {});
    await flush();
    expect(pending).toHaveLength(5);
    expect(loadingCount()).toBe(0);
    pending[4].answer({});
    await refresh;
  });
});
