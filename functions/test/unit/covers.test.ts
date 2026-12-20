import { afterEach, describe, expect, it, vi } from 'vitest';

import { download, MAX_COVER_BYTES } from '../../src/catalogue/covers.js';

const reasonOf = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { details?: { reason?: string } }) => e.details?.reason,
  );

/** Fake catalogue: answers by URL; records every URL asked for and how many bytes of each body were read. */
function fakeWeb(routes: Record<string, () => Response>) {
  const asked: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    asked.push(url);
    expect(init?.redirect).toBe('manual');
    const route = routes[url];
    return route ? route() : new Response('nope', { status: 404 });
  });
  return asked;
}
const redirect = (to: string) => () => new Response(null, { status: 302, headers: { location: to } });
const image = (bytes: number) => () => new Response(new Uint8Array(bytes).fill(1));

afterEach(() => vi.restoreAllMocks());

describe('cover download', () => {
  it('follows a redirect only to an allowed host, checking every hop', async () => {
    const asked = fakeWeb({
      'https://covers.openlibrary.org/b/id/1-L.jpg': redirect('https://ia800.us.archive.org/c/1.jpg'),
      'https://ia800.us.archive.org/c/1.jpg': image(5000),
      'https://covers.openlibrary.org/b/id/2-L.jpg': redirect('http://169.254.169.254/computeMetadata/v1/'),
      'https://books.google.com/books/content?id=x': redirect('https://evil.example/x.jpg'),
    });
    expect((await download('https://covers.openlibrary.org/b/id/1-L.jpg')).length).toBe(5000);
    expect(await reasonOf(download('https://covers.openlibrary.org/b/id/2-L.jpg'))).toBe('COVER_UNAVAILABLE');
    expect(await reasonOf(download('https://books.google.com/books/content?id=x'))).toBe('COVER_UNAVAILABLE');
    expect(await reasonOf(download('https://ia800.us.archive.org/c/1.jpg'))).toBe('INVALID_INPUT'); // not a starting point
    expect(asked).not.toContain('http://169.254.169.254/computeMetadata/v1/');
    expect(asked).not.toContain('https://evil.example/x.jpg');
  });

  it('stops reading a body past the size limit', async () => {
    let pulled = 0;
    const endless = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(c) {
            pulled += 1;
            c.enqueue(new Uint8Array(256_000));
          },
        }),
      );
    fakeWeb({ 'https://covers.openlibrary.org/b/id/3-L.jpg': endless, 'https://books.google.com/big': () => new Response('x', { headers: { 'content-length': String(MAX_COVER_BYTES + 1) } }) });
    expect(await reasonOf(download('https://covers.openlibrary.org/b/id/3-L.jpg'))).toBe('INVALID_INPUT');
    expect(pulled).toBeLessThan(12);
    expect(await reasonOf(download('https://books.google.com/big'))).toBe('INVALID_INPUT');
  });
});
