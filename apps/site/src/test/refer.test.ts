import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { check, codeOf, type ReferPage, renderPage } from '../refer';

// The website's referral page (refer/index.html, src/refer.ts; docs/ENQUIRIES.md §5): the code a link carries, who
// invited the visitor drawn as text, the checks before sending, what is sent, and what the visitor is told.
const html = readFileSync(resolve(import.meta.dirname, '../../refer/index.html'), 'utf8');

const data = (over: Partial<ReferPage> = {}): ReferPage => ({
  ok: true,
  org: { name: 'Corp Libraries', shortName: 'Corp', color: null, logoUrl: 'https://example.com/logo.png' },
  referrer: { firstName: '<i>Asha</i>' },
  branches: [
    { id: 'cen', name: 'Central' },
    { id: 'nth', name: 'North' },
  ],
  branchId: 'nth',
  ...over,
});

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let box: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = html.slice(html.indexOf('<main'), html.indexOf('</main>') + '</main>'.length);
  box = document.querySelector<HTMLElement>('[data-refer]')!;
});
const type = (name: string, value: string) => {
  box.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value = value;
};
const submit = () => box.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the referral page', () => {
  it('takes a code from its address, and nothing that could not be one', () => {
    expect(codeOf('?c=ab23cd45')).toBe('AB23CD45');
    expect(codeOf('?c=AB23')).toBeNull();
    expect(codeOf('?c=../../x12')).toBeNull();
    expect(codeOf('')).toBeNull();
  });

  it('checks the name, the number, the email and the branch before sending', () => {
    const ok = { name: 'Nisha', phone: '98765 43210', email: '', branchId: 'cen' };
    expect(check(ok)).toBeNull();
    expect(check({ ...ok, name: 'N' })?.field).toBe('name');
    expect(check({ ...ok, phone: '12345' })?.field).toBe('phone');
    expect(check({ ...ok, email: 'not an email' })?.field).toBe('email');
    expect(check({ ...ok, branchId: '' })?.field).toBe('branchId');
  });

  it('says who invited them as text, and offers the branches with the friend’s own chosen', () => {
    renderPage(box, 'AB23CD45', data(), vi.fn());
    expect(document.querySelector('h1')!.textContent).toBe('<i>Asha</i> invited you to Corp');
    expect(document.querySelector('h1 i')).toBeNull();
    expect(document.querySelector('[data-rf-org]')!.textContent).toBe('Corp');
    expect(box.querySelector<HTMLFormElement>('form')!.hidden).toBe(false);
    expect([...box.querySelectorAll('option')].map((o) => [o.value, o.textContent])).toEqual([
      ['cen', 'Central'],
      ['nth', 'North'],
    ]);
    expect(box.querySelector<HTMLSelectElement>('select')!.value).toBe('nth');
  });

  it('asks for what is missing, then sends the details with the hidden field and thanks them', async () => {
    const send = vi.fn(async (_body: unknown) => reply(200, { ok: true }));
    renderPage(box, 'AB23CD45', data(), send);
    type('name', 'Nisha Verma');
    submit();
    expect(send).not.toHaveBeenCalled();
    expect(box.querySelector('[role="status"]')!.textContent).toBe('Please give a mobile number we can call, e.g. 98765 43210.');
    expect(box.querySelector('[name="phone"]')!.getAttribute('aria-invalid')).toBe('true');
    type('phone', '98765 43210');
    box.querySelector<HTMLInputElement>('[name="children"]')!.checked = true;
    submit();
    await flush();
    await flush();
    expect(send).toHaveBeenCalledWith({ c: 'AB23CD45', name: 'Nisha Verma', phone: '98765 43210', email: '', branchId: 'nth', children: true, adult: false, message: '', website: '' });
    expect(box.textContent).toBe('Thank you! Corp will call you soon.');
  });

  it("shows the server's refusal in its own words and lets them try again", async () => {
    const send = vi.fn(async () => reply(429, { ok: false, error: 'We are receiving a lot of messages right now.' }));
    renderPage(box, 'AB23CD45', data(), send);
    type('name', 'Nisha');
    type('phone', '9876543210');
    submit();
    await flush();
    await flush();
    expect(box.querySelector('[role="status"]')!.textContent).toBe('We are receiving a lot of messages right now.');
    expect(box.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });

  it('does not load a logo from an address that is not https', () => {
    renderPage(box, 'AB23CD45', data({ org: { name: 'Corp Libraries', shortName: null, color: null, logoUrl: 'javascript:alert(1)' } }), vi.fn());
    expect(document.querySelector('[data-rf-logo]')).toBeNull();
    expect(document.querySelector('[data-rf-org]')!.textContent).toBe('Corp Libraries');
  });
});
