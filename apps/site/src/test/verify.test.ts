import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { check, codeFrom, renderDocument, type VerifiedDocument } from '../verify';

// The website's page that checks a member letter or certificate (verify/index.html, src/verify.ts;
// docs/MEMBER_LETTERS.md §5): the code as typed, the answer drawn as text, and what a visitor is told.
const html = readFileSync(resolve(import.meta.dirname, '../../verify/index.html'), 'utf8');

const doc = (over: Partial<VerifiedDocument> = {}): VerifiedDocument => ({
  valid: true,
  title: 'Reading Challenge certificate',
  number: 'DOC-2026-00012',
  issuedOn: '2026-12-18',
  issuedTo: '<b>Asha</b> Rao',
  library: 'Corp Libraries',
  branch: 'Central',
  ...over,
});
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let box: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = html.slice(html.indexOf('<main'), html.indexOf('</main>') + '</main>'.length);
  box = document.querySelector<HTMLElement>('[data-verify]')!;
});

describe('the verification page', () => {
  it('takes a code as typed, with spaces, dashes and small letters, and nothing that could not be one', () => {
    expect(codeFrom('k7p2-qx9m ab')).toBe('K7P2QX9MAB');
    expect(codeFrom('K7P2QX9M')).toBeNull();
    expect(codeFrom('O0I1L00000')).toBeNull();
    expect(codeFrom('<script>')).toBeNull();
  });

  it('shows a genuine document as text, never as HTML', () => {
    renderDocument(box, doc());
    expect(box.querySelector('h2')!.textContent).toBe('This document is genuine');
    expect(box.textContent).toContain('<b>Asha</b> Rao');
    expect(box.querySelector('dd b')).toBeNull();
    expect(box.textContent).toContain('18 December 2026');
    expect(box.textContent).toContain('Corp Libraries, Central');
  });

  it('says plainly when the library withdrew it', () => {
    renderDocument(box, doc({ valid: false }));
    expect(box.querySelector('h2')!.textContent).toBe('This document was withdrawn');
    expect(box.textContent).toContain('no longer valid');
  });

  it("asks the server about the code and shows its words when there's no such document", async () => {
    const ask = vi.fn().mockResolvedValue(reply(404, { ok: false, error: 'No letter or certificate has this code.' }));
    await check(box, 'K7P2QX9MAB', ask);
    expect(ask).toHaveBeenCalledWith('K7P2QX9MAB');
    expect(box.textContent).toBe('No letter or certificate has this code.');
  });

  it('says something went wrong when the server cannot be reached', async () => {
    await check(box, 'K7P2QX9MAB', vi.fn().mockRejectedValue(new Error('offline')));
    expect(box.textContent).toContain('Something went wrong');
  });

  it('labels its one field and has one heading', () => {
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelector('label[for="vf-code"]')).not.toBeNull();
  });
});
