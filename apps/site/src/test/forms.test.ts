import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { wireForms } from '../forms';

// main.ts wires the enquiry forms on every page. The verify and referral forms share their look (class site-form)
// but send to their own endpoints, so a submit there must never also post an enquiry to /api/submit.
const page = (path: string) => {
  const html = readFileSync(resolve(import.meta.dirname, '../..', path), 'utf8');
  document.body.innerHTML = html.slice(html.indexOf('<main'), html.indexOf('</main>') + '</main>'.length);
};
const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const submits = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.filter(([url]) => url === '/api/submit');

afterEach(() => vi.unstubAllGlobals());

describe('the enquiry forms', () => {
  it.each(['verify/index.html', 'refer/index.html'])('leaves the form on %s to its own page script', async (path) => {
    page(path);
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal('fetch', fetchMock);
    wireForms();
    const form = document.querySelector<HTMLFormElement>('form.site-form')!;
    form.hidden = false;
    form.querySelectorAll('input').forEach((i) => (i.value = 'K7P2QX9MAB'));
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(submits(fetchMock)).toHaveLength(0);
  });

  it('sends the contact form to /api/submit with its kind', async () => {
    page('contact/index.html');
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal('fetch', fetchMock);
    wireForms();
    const form = document.querySelector<HTMLFormElement>('form[data-form="CONTACT"]')!;
    vi.spyOn(form, 'checkValidity').mockReturnValue(true);
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(submits(fetchMock)).toHaveLength(1));
    expect(JSON.parse(String((submits(fetchMock)[0][1] as RequestInit).body))).toMatchObject({ form: 'CONTACT' });
  });
});
