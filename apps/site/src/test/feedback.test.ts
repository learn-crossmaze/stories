import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type FeedbackPage, filled, missing, placeOf, type PublicForm, renderPage } from '../feedback';

// The website's feedback page (feedback/index.html, src/feedback.ts; docs/FEEDBACK.md §4): what a link names, the
// questions drawn as text, the checks before sending, what is sent, and what the visitor is told.
const page = readFileSync(resolve(import.meta.dirname, '../../feedback/index.html'), 'utf8');

const form = (over: Partial<PublicForm> = {}): PublicForm => ({
  id: 'f1',
  title: 'How was your visit?',
  intro: 'Two minutes, <b>promise</b>.',
  closesOn: null,
  questions: [
    { key: 'q1', kind: 'RATING', label: 'How was the service?', required: true, options: [] },
    { key: 'q2', kind: 'CHOICE', label: 'How did you hear of us?', required: false, options: ['A friend', 'The website'] },
    { key: 'q3', kind: 'TEXT', label: 'Anything else?', required: false, options: [] },
  ],
  ...over,
});

const data = (forms: PublicForm[]): FeedbackPage => ({
  ok: true,
  org: { name: 'Corp Libraries', shortName: 'Corp', color: null, logoUrl: 'https://example.com/logo.png' },
  branch: { id: 'cen', name: 'Central' },
  forms,
});

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let box: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = page.slice(page.indexOf('<main'), page.indexOf('</main>') + '</main>'.length);
  box = document.querySelector<HTMLElement>('[data-feedback]')!;
  localStorage.clear();
});

const submit = () => box.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the feedback page', () => {
  it('takes the organization and the branch from its address, and nothing else', () => {
    expect(placeOf('?o=corp&b=cen')).toEqual({ o: 'corp', b: 'cen' });
    expect(placeOf('?o=corp')).toBeNull();
    expect(placeOf('?o=corp&b=../x')).toBeNull();
    expect(filled({ q1: 4, q2: '', q3: '  ' })).toEqual({ q1: 4 });
    expect(missing(form().questions, { q2: 'A friend' })).toEqual(['q1']);
  });

  it("shows the library's name and logo and the one form, with what staff wrote as text", () => {
    renderPage(box, { o: 'corp', b: 'cen' }, data([form()]), vi.fn());
    expect(document.querySelector('[data-fb-org]')!.textContent).toBe('Corp');
    expect(document.querySelector<HTMLImageElement>('[data-fb-logo]')!.src).toBe('https://example.com/logo.png');
    expect(document.querySelector<HTMLElement>('[data-fb-brand]')!.hidden).toBe(false);
    expect(box.querySelector('h2')!.textContent).toBe('How was your visit?');
    expect(box.textContent).toContain('Two minutes, <b>promise</b>.');
    expect(box.querySelector('b')).toBeNull();
    expect(box.querySelectorAll('input[type="radio"]')).toHaveLength(7);
    expect(box.querySelector('textarea')).not.toBeNull();
  });

  it('asks for the required answers first, then sends only what was answered with the hidden field', async () => {
    const send = vi.fn(async (_body: unknown) => reply(200, { ok: true }));
    renderPage(box, { o: 'corp', b: 'cen' }, data([form()]), send);
    submit();
    expect(send).not.toHaveBeenCalled();
    expect(box.querySelector('#fb-q1-error')!.textContent).toBe('Please answer this question.');
    box.querySelector<HTMLInputElement>('input[aria-label="4 out of 5"]')!.click();
    expect(box.querySelector('#fb-q1-error')!.textContent).toBe('');
    submit();
    await flush();
    expect(send).toHaveBeenCalledWith({ o: 'corp', b: 'cen', f: 'f1', answers: { q1: 4 }, website: '' });
    expect(box.textContent).toBe('Thank you! Your answers are sent.');
    // The same device isn't asked again.
    renderPage(box, { o: 'corp', b: 'cen' }, data([form()]), send);
    expect(box.textContent).toBe('You have already answered from this device. Thank you!');
  });

  it("shows the server's problems at their questions, and its refusal in its own words", async () => {
    const send = vi.fn(async () => reply(400, { ok: false, error: 'Please check your answers.', issues: [{ path: 'answers.q1', message: 'Choose from 1 to 5.' }] }));
    renderPage(box, { o: 'corp', b: 'cen' }, data([form()]), send);
    box.querySelector<HTMLInputElement>('input[aria-label="5 out of 5"]')!.click();
    submit();
    await flush();
    await flush();
    expect(box.querySelector('#fb-q1-error')!.textContent).toBe('Choose from 1 to 5.');
    expect(box.querySelector('[role="status"]')!.textContent).toBe('Please check your answers.');
    expect(box.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });

  it('offers a choice when there are several forms, and says so when there are none', () => {
    renderPage(box, { o: 'corp', b: 'cen' }, data([form(), form({ id: 'f2', title: 'Our new reading corner' })]), vi.fn());
    const buttons = [...box.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons).toEqual(['How was your visit?', 'Our new reading corner']);
    box.querySelectorAll('button')[1].click();
    expect(box.querySelector('h2')!.textContent).toBe('Our new reading corner');
    renderPage(box, { o: 'corp', b: 'cen' }, data([]), vi.fn());
    expect(box.textContent).toBe('There are no questions right now. Thank you for wanting to help!');
  });

  it('does not load a logo from an address that is not https', () => {
    renderPage(box, { o: 'corp', b: 'cen' }, { ...data([form()]), org: { name: 'Corp Libraries', shortName: null, color: null, logoUrl: 'javascript:alert(1)' } }, vi.fn());
    expect(document.querySelector('[data-fb-logo]')).toBeNull();
    expect(document.querySelector('[data-fb-org]')!.textContent).toBe('Corp Libraries');
  });
});
