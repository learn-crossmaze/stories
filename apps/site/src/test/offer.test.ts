import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { answeredText, fileUrl, linkOf, longDate, type OfferPage, REASON_NEEDED, renderOffer, UNAVAILABLE } from '../offer';

// The website's offer page (offer/index.html, src/offer.ts; docs/HRMS.md §12): what a joining link names, the letter's
// terms drawn as text, the checks before an answer is sent, what is sent, and what the person is told.
const page = readFileSync(resolve(import.meta.dirname, '../../offer/index.html'), 'utf8');
const CODE = 'a'.repeat(64);
const link = { o: 'corp', l: 'ol1', c: CODE };

const data = (over: Partial<OfferPage> = {}): OfferPage => ({
  ok: true,
  org: { name: 'Corp Libraries', shortName: 'Corp', color: null, logoUrl: null },
  offer: {
    offerId: 'ol1',
    number: 'OL/EMP-0007/2026/1',
    employeeName: 'Nita <b>Rao</b>',
    designation: 'Library Assistant',
    department: 'Operations',
    joiningDate: '2027-01-05',
    annualCtc: 264000,
    workLocation: 'Central, Bengaluru',
    acceptBy: '2026-12-28',
    issuedOn: '2026-12-18',
    acceptance: 'WAITING',
  },
  acceptance: 'WAITING',
  canAnswer: true,
  why: null,
  ...over,
});
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let box: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = page.slice(page.indexOf('<main'), page.indexOf('</main>') + '</main>'.length);
  box = document.querySelector<HTMLElement>('[data-offer]')!;
});
const submit = () => box.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
const flush = () => new Promise((r) => setTimeout(r, 0));
const choose = (value: 'ACCEPT' | 'DECLINE') => box.querySelector<HTMLInputElement>(`input[value="${value}"]`)!.click();

describe('the offer page', () => {
  it('takes the organization, the letter and the code from its address, and nothing else', () => {
    expect(linkOf(`?o=corp&l=ol1&c=${CODE}`)).toEqual(link);
    expect(linkOf('?o=corp&l=ol1&c=short')).toBeNull();
    expect(linkOf(`?o=corp&l=../x&c=${CODE}`)).toBeNull();
    expect(fileUrl(link)).toBe(`/api/offer?o=corp&l=ol1&c=${CODE}&file=1`);
    expect(longDate('2027-01-05')).toBe('5 January 2027');
    expect(page).toContain('<meta name="robots" content="noindex" />');
    expect(page).toContain('<meta name="referrer" content="no-referrer" />');
  });

  it("shows the letter's terms as text and the PDF link, with I accept and Decline", () => {
    renderOffer(box, link, data(), vi.fn());
    expect(document.querySelector('[data-fb-org]')!.textContent).toBe('Corp');
    expect(box.textContent).toContain('Nita <b>Rao</b>');
    expect(box.querySelector('b')).toBeNull();
    expect(box.textContent).toContain('₹2,64,000');
    expect(box.querySelector<HTMLAnchorElement>('a')!.getAttribute('href')).toBe(fileUrl(link));
    expect(box.querySelectorAll('input[type="radio"]')).toHaveLength(2);
  });

  it('asks for a choice, and a reason to decline, before sending', async () => {
    const send = vi.fn(async (_body: unknown) => reply(200, { ok: true, acceptance: 'DECLINED' }));
    renderOffer(box, link, data(), send);
    submit();
    expect(send).not.toHaveBeenCalled();
    expect(box.textContent).toContain('Please choose to accept or decline.');
    choose('DECLINE');
    submit();
    expect(send).not.toHaveBeenCalled();
    expect(box.querySelector('#offer-reason-error')!.textContent).toBe(REASON_NEEDED);
    box.querySelector<HTMLTextAreaElement>('#offer-reason')!.value = 'Moving to another city';
    submit();
    await flush();
    expect(send).toHaveBeenCalledWith({ ...link, decision: 'DECLINE', reason: 'Moving to another city' });
    expect(box.textContent).toBe(answeredText('DECLINED', 'Corp'));
  });

  it('accepts, and shows the refusal in plain words when the server says no', async () => {
    const send = vi.fn(async (_body: unknown) => reply(409, { ok: false, error: 'The date to accept this offer has passed. Ask HR for a new offer letter.' }));
    renderOffer(box, link, data(), send);
    choose('ACCEPT');
    expect(box.querySelector('button')!.textContent).toBe('I accept');
    submit();
    await flush();
    expect(send).toHaveBeenCalledWith({ ...link, decision: 'ACCEPT', reason: '' });
    expect(box.textContent).toContain('The date to accept this offer has passed.');
  });

  it('an answered or lapsed letter shows only why it takes no answer: no form, no terms, no PDF', () => {
    renderOffer(box, link, data({ canAnswer: false, why: 'This offer has already been accepted.', offer: null, acceptance: 'ACCEPTED' }), vi.fn());
    expect(box.querySelector('form')).toBeNull();
    expect(box.querySelector('a')).toBeNull();
    expect(box.textContent).toBe('This offer has already been accepted.');
    expect(box.querySelector('[data-tone]')!.getAttribute('data-tone')).toBe('ok');
    renderOffer(box, link, data({ canAnswer: false, why: 'The date to accept this offer has passed. Ask HR for a new offer letter.', offer: null, acceptance: 'WAITING' }), vi.fn());
    expect(box.textContent).not.toContain('Nita');
    expect(box.querySelector('[data-tone]')!.getAttribute('data-tone')).toBe('error');
    expect(UNAVAILABLE).toContain('ask HR');
  });
});
