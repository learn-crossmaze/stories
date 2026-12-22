import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { staffServiceWorker } from '../../buildStamp';

// The staff app's service worker (src/sw.js), run against a fake browser: it keeps only the offline page and the
// build's hashed files, never serves an old page (so never old code after a release), and leaves data alone.

const ORIGIN = 'https://staff.example';
const source = readFileSync(resolve(import.meta.dirname, '../sw.js'), 'utf8');

class FakeResponse {
  constructor(
    readonly body: string,
    readonly status = 200,
  ) {}
  get ok() {
    return this.status >= 200 && this.status < 300;
  }
  clone() {
    return new FakeResponse(this.body, this.status);
  }
  static error() {
    return new FakeResponse('network error', 0);
  }
}
class FakeRequest {
  readonly url: string;
  readonly method: string;
  readonly mode: string;
  constructor(url: string, init: { method?: string; mode?: string } = {}) {
    this.url = new URL(url, ORIGIN).href;
    this.method = init.method ?? 'GET';
    this.mode = init.mode ?? 'cors';
  }
}
type Req = FakeRequest | string;
const keyOf = (r: Req) => (typeof r === 'string' ? new URL(r, ORIGIN).href : r.url);

type Handler = (event: Record<string, unknown>) => void;

/** Loads the worker of build `id`, with `stores` as the browser's caches and `network` answering its fetches. */
function worker(id: string, stores = new Map<string, Map<string, FakeResponse>>()) {
  const handlers: Record<string, Handler> = {};
  let online = true;
  const network = vi.fn(async (r: Req) => {
    if (!online) throw new TypeError('Failed to fetch');
    const path = new URL(keyOf(r)).pathname;
    return new FakeResponse(`network ${path}`, path.includes('missing') ? 404 : 200);
  });
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    return {
      match: async (r: Req) => store.get(keyOf(r))?.clone(),
      put: async (r: Req, response: FakeResponse) => void store.set(keyOf(r), response),
      addAll: async (requests: Req[]) => {
        for (const r of requests) store.set(keyOf(r), await network(r));
      },
    };
  };
  const caches = {
    open,
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (r: Req, options: { cacheName: string }) => stores.get(options.cacheName)?.get(keyOf(r))?.clone(),
  };
  const self = {
    location: new URL(ORIGIN),
    addEventListener: (type: string, fn: Handler) => (handlers[type] = fn),
    skipWaiting: vi.fn(async () => undefined),
    clients: { claim: vi.fn(async () => undefined) },
  };
  new Function('self', 'caches', 'fetch', 'Request', 'Response', staffServiceWorker(id, source))(self, caches, network, FakeRequest, FakeResponse);

  /** Runs a lifecycle event to its end. */
  const lifecycle = async (type: 'install' | 'activate') => {
    let wait: Promise<unknown> = Promise.resolve();
    handlers[type]({ waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
  };
  /** A request as the page makes it: what the worker answers, or 'untouched' when it lets the browser handle it. */
  const request = async (url: string, init: { method?: string; mode?: string } = {}) => {
    const answered: { with?: Promise<FakeResponse> } = {};
    handlers.fetch({ request: new FakeRequest(url, init), respondWith: (p: Promise<FakeResponse>) => (answered.with = p) });
    return answered.with ? (await answered.with).body : 'untouched';
  };
  return {
    self,
    stores,
    network,
    lifecycle,
    request,
    goOffline: () => (online = false),
    cached: (name: string) => [...(stores.get(name)?.keys() ?? [])].map((u) => new URL(u).pathname).sort(),
  };
}

describe("the staff app's service worker", () => {
  it('keeps only the offline page (and its picture) when it installs, in caches named after its build', async () => {
    const sw = worker('b2');
    await sw.lifecycle('install');
    expect([...sw.stores.keys()]).toEqual(['stories-staff-offline-b2']);
    expect(sw.cached('stories-staff-offline-b2')).toEqual(['/icon-192.png', '/offline.html']);
    expect(sw.self.skipWaiting).toHaveBeenCalled();
  });

  it("clears the previous release's caches when it takes over, and nobody else's", async () => {
    const stores = new Map([
      ['stories-staff-offline-b1', new Map()],
      ['stories-staff-assets-b1', new Map()],
      ['stories-staff-assets-b2', new Map()],
      ['stories-account-shell-x', new Map()],
    ]);
    const sw = worker('b2', stores);
    await sw.lifecycle('install');
    await sw.lifecycle('activate');
    expect([...stores.keys()].sort()).toEqual(['stories-account-shell-x', 'stories-staff-assets-b2', 'stories-staff-offline-b2']);
    expect(sw.self.clients.claim).toHaveBeenCalled();
  });

  it('opens pages from the network every time, and the offline page without a connection', async () => {
    const sw = worker('b2');
    await sw.lifecycle('install');
    expect(await sw.request('/ops/desk', { mode: 'navigate' })).toBe('network /ops/desk');
    expect(await sw.request('/ops/desk', { mode: 'navigate' })).toBe('network /ops/desk');
    // No page is kept, so none can be served after a release: only the offline page is.
    expect(sw.cached('stories-staff-offline-b2')).toEqual(['/icon-192.png', '/offline.html']);
    sw.goOffline();
    expect(await sw.request('/ops/members', { mode: 'navigate' })).toBe('network /offline.html');
    expect(await sw.request('/icon-192.png')).toBe('network /icon-192.png');
  });

  it('keeps the check-in kiosk page each time it opens, and starts it from there without internet (2026-12-22)', async () => {
    const sw = worker('b2');
    await sw.lifecycle('install');
    expect(await sw.request('/kiosk', { mode: 'navigate' })).toBe('network /kiosk');
    await Promise.resolve();
    expect(sw.cached('stories-staff-offline-b2')).toEqual(['/icon-192.png', '/kiosk', '/offline.html']);
    sw.goOffline();
    expect(await sw.request('/kiosk', { mode: 'navigate' })).toBe('network /kiosk');
    // Only the kiosk: other pages still show the offline page.
    expect(await sw.request('/ops/desk', { mode: 'navigate' })).toBe('network /offline.html');
  });

  it('without a kept kiosk page, the kiosk shows the offline page', async () => {
    const sw = worker('b3');
    await sw.lifecycle('install');
    sw.goOffline();
    expect(await sw.request('/kiosk', { mode: 'navigate' })).toBe('network /offline.html');
  });

  it('keeps the hashed built files of its build, answering from the cache first', async () => {
    const sw = worker('b2');
    expect(await sw.request('/assets/index-abc.js')).toBe('network /assets/index-abc.js');
    expect(sw.network).toHaveBeenCalledTimes(1);
    expect(await sw.request('/assets/index-abc.js')).toBe('network /assets/index-abc.js');
    expect(sw.network).toHaveBeenCalledTimes(1);
    // A file that isn't there is not kept.
    await sw.request('/assets/missing-1.js');
    expect(sw.cached('stories-staff-assets-b2')).toEqual(['/assets/index-abc.js']);
  });

  it('leaves data, sign-in, other sites, the version file and changes to the browser', async () => {
    const sw = worker('b2');
    expect(await sw.request('/version.json')).toBe('untouched');
    expect(await sw.request('/manifest.webmanifest')).toBe('untouched');
    expect(await sw.request('/__/auth/handler', { mode: 'navigate' })).toBe('untouched');
    expect(await sw.request('https://firestore.googleapis.com/v1/projects/p/databases')).toBe('untouched');
    expect(await sw.request('https://www.gstatic.com/recaptcha/x.js')).toBe('untouched');
    expect(await sw.request('/assets/index-abc.js', { method: 'POST' })).toBe('untouched');
    expect(sw.network).not.toHaveBeenCalled();
  });
});
