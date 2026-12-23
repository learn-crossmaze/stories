import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CHECK_EVERY_MS, FOCUS_GAP_MS, publishedBuild, VERSION_URL } from '../shared/newVersion';
import { NewVersionBar, page } from '../shared/NewVersionBar';
import { t } from '../strings';

// A release published while a tab is open: the page asks for /version.json every ten minutes and when it comes back
// into view, and offers "A new version is ready" with Reload. It never reloads by itself.

const mine = { id: '111111111111', commit: 'a'.repeat(40), builtAt: '2026-12-17T08:00:00.000Z' };
const next = { id: '222222222222', commit: 'b'.repeat(40), builtAt: '2026-12-17T12:00:00.000Z' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let published: unknown = mine;
const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
  void url;
  void init;
  return json(published);
});
let visibility: DocumentVisibilityState = 'visible';

const bar = () => screen.queryByText(t.newVersionReady);
/** Lets a check's reply arrive. */
const flush = () => act(async () => undefined);
const later = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await flush();
};
const comeBack = async () => {
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await flush();
};

beforeEach(() => {
  vi.useFakeTimers();
  published = mine;
  fetcher.mockClear();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the published build', () => {
  it('is read from /version.json, never from a cache', async () => {
    expect(await publishedBuild(fetcher)).toEqual(mine);
    expect(fetcher).toHaveBeenCalledWith(VERSION_URL, expect.objectContaining({ cache: 'no-store' }));
  });

  it('is unknown when offline, missing, or something else answers', async () => {
    expect(await publishedBuild(async () => Promise.reject(new TypeError('Failed to fetch')))).toBeNull();
    expect(await publishedBuild(async () => json({}, 404))).toBeNull();
    expect(await publishedBuild(async () => new Response('<!doctype html><title>StoryMaze</title>'))).toBeNull();
    expect(await publishedBuild(async () => json({ commit: 'x' }))).toBeNull();
    expect(await publishedBuild(async () => json({ id: '', commit: 'x', builtAt: next.builtAt }))).toBeNull();
    // A build that couldn't say its commit or time is still a build.
    expect(await publishedBuild(async () => json({ id: next.id }))).toEqual({ id: next.id, commit: '', builtAt: '' });
  });
});

describe('A new version is ready', () => {
  const mount = () => render(<NewVersionBar mine={mine} enabled fetcher={fetcher} />);

  it('asks every ten minutes, and says so once a newer build is out', async () => {
    mount();
    // The page has just loaded: nothing to ask yet.
    expect(fetcher).not.toHaveBeenCalled();
    await later(CHECK_EVERY_MS);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(bar()).toBeNull();

    published = next;
    await later(CHECK_EVERY_MS);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(bar()).toBeInTheDocument();
    // Said politely, without taking the focus from the work in hand.
    expect(screen.getByRole('status')).toHaveTextContent(t.newVersionReady);
    expect(document.body).toHaveFocus();
  });

  it('asks when the tab comes back into view, at most once a minute, and not while it is hidden', async () => {
    mount();
    await comeBack();
    expect(fetcher).not.toHaveBeenCalled(); // Just loaded.
    await later(FOCUS_GAP_MS);
    published = next;
    visibility = 'hidden';
    await later(CHECK_EVERY_MS - FOCUS_GAP_MS);
    expect(fetcher).not.toHaveBeenCalled();
    visibility = 'visible';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(bar()).toBeInTheDocument();
    await comeBack();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reloads only when asked, and "Not now" waits for the next release', async () => {
    const reload = vi.spyOn(page, 'reload').mockImplementation(() => undefined);
    mount();
    published = next;
    await later(CHECK_EVERY_MS);
    expect(reload).not.toHaveBeenCalled();
    act(() => screen.getByRole('button', { name: t.reload }).click());
    expect(reload).toHaveBeenCalledTimes(1);

    act(() => screen.getByRole('button', { name: t.newVersionLater }).click());
    expect(bar()).toBeNull();
    await later(CHECK_EVERY_MS);
    expect(bar()).toBeNull();
    published = { ...next, commit: 'c'.repeat(40), builtAt: '2026-12-17T16:00:00.000Z' };
    await later(CHECK_EVERY_MS);
    expect(bar()).toBeNull(); // Published again with the same app: still nothing new.
    published = { id: '333333333333', commit: 'd'.repeat(40), builtAt: '2026-12-17T18:00:00.000Z' };
    await later(CHECK_EVERY_MS);
    expect(bar()).toBeInTheDocument();
  });

  it('stays quiet when a release changed nothing in the app (only the backend or the docs)', async () => {
    mount();
    published = { ...mine, commit: 'b'.repeat(40), builtAt: '2026-12-17T12:00:00.000Z' };
    await later(CHECK_EVERY_MS);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(bar()).toBeNull();
  });

  it('goes away when the release is taken back, and stays quiet when the server cannot say', async () => {
    mount();
    published = next;
    await later(CHECK_EVERY_MS);
    expect(bar()).toBeInTheDocument();
    published = mine;
    await later(CHECK_EVERY_MS);
    expect(bar()).toBeNull();
    published = 'not json';
    await later(CHECK_EVERY_MS);
    expect(bar()).toBeNull();
  });

  it('does nothing in development (no version file)', async () => {
    render(<NewVersionBar mine={mine} enabled={false} fetcher={fetcher} />);
    await later(CHECK_EVERY_MS * 2);
    await comeBack();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
