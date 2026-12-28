import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { bankProblem, DOCUMENT_MAX_SIDE, fileProblem, type JoinPage, linkOf, PHOTO_MAX_SIDE, prepareFile, renderJoin, SENT_TEXT, sizeText, UNAVAILABLE } from '../join';

// The website's joining page (join/index.html, src/join.ts; docs/HRMS.md §18): what a joining link names, the form
// drawn from what the link asks for, the checks before anything is sent, what is sent, and what the joiner is told.
const page = readFileSync(resolve(import.meta.dirname, '../../join/index.html'), 'utf8');
const CODE = 'b'.repeat(64);
const link = { o: 'corp', l: 'jl1', c: CODE };

const data = (over: Partial<JoinPage> = {}): JoinPage => ({
  ok: true,
  org: { name: 'Corp Libraries', shortName: 'Corp', color: null, logoUrl: null },
  sent: false,
  person: { firstName: 'Ravi <i>' },
  expiresOn: '2026-12-31',
  form: {
    personal: [
      { key: 'dob', required: true },
      { key: 'gender', required: true },
      { key: 'currentAddress', required: true },
      { key: 'emergencyName', required: true },
      { key: 'emergencyPhone', required: true },
      { key: 'bloodGroup', required: false },
    ],
    ids: { aadhaar: 'REQUIRED', uan: 'OPTIONAL', bank: 'OPTIONAL' },
    documents: { photo: 'REQUIRED', education: 'OPTIONAL' },
  },
  files: [],
  ...over,
});
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let box: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = page.slice(page.indexOf('<main'), page.indexOf('</main>') + '</main>'.length);
  box = document.querySelector<HTMLElement>('[data-join]')!;
});
const submit = () => box.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
const flush = () => new Promise((r) => setTimeout(r, 0));
const fill = (id: string, value: string) => {
  const input = box.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`#join-${id}`)!;
  input.value = value;
};
const fillNeeded = () => {
  fill('dob', '1999-04-02');
  fill('gender', 'MALE');
  fill('currentAddress', '12 MG Road');
  fill('emergencyName', 'Asha');
  fill('emergencyPhone', '9876543210');
  fill('aadhaar', '234123412346');
};

describe('the joining page', () => {
  it('takes the organization, the link and the code from its address, and nothing else', () => {
    expect(linkOf(`?o=corp&l=jl1&c=${CODE}`)).toEqual(link);
    expect(linkOf('?o=corp&l=jl1&c=short')).toBeNull();
    expect(linkOf(`?o=corp&l=../x&c=${CODE}`)).toBeNull();
    expect(page).toContain('<meta name="robots" content="noindex" />');
    expect(page).toContain('<meta name="referrer" content="no-referrer" />');
    expect(page.match(/<h1/g)).toHaveLength(1);
  });

  it('asks only for what the link asks for, with labels, and draws names as text', () => {
    renderJoin(box, link, data(), vi.fn());
    expect(document.querySelector('[data-fb-org]')!.textContent).toBe('Corp');
    expect(box.textContent).toContain('Hello Ravi <i>!');
    expect(box.querySelector('i')).toBeNull();
    expect(box.querySelector('#join-aadhaar')).not.toBeNull();
    expect(box.querySelector('#join-uan')).not.toBeNull();
    // PAN and ESI are not asked for here.
    expect(box.querySelector('#join-pan')).toBeNull();
    expect(box.querySelector('#join-esiNumber')).toBeNull();
    expect(box.querySelector('#join-accountNumber')).not.toBeNull();
    expect(box.querySelector('#join-file-photo')).not.toBeNull();
    expect(box.querySelector('#join-file-aadhaar')).toBeNull();
    for (const input of box.querySelectorAll('input, select, textarea')) expect(box.querySelector(`label[for="${input.id}"]`)).not.toBeNull();
    expect(box.querySelector('label[for="join-aadhaar"]')!.textContent).toContain('(needed)');
  });

  it('refuses to send with a needed detail or document missing, and says which', () => {
    const send = vi.fn();
    renderJoin(box, link, data(), send);
    submit();
    expect(box.textContent).toContain('Please fill in: date of birth.');
    fillNeeded();
    submit();
    expect(box.textContent).toContain('Please upload: your photo');
    expect(send).not.toHaveBeenCalled();
  });

  it('takes all four bank details or none, and checks file sizes before uploading', () => {
    expect(bankProblem({ accountHolder: '', accountNumber: '', ifsc: '', bankName: '' }, 'OPTIONAL')).toBeNull();
    expect(bankProblem({ accountHolder: '', accountNumber: '', ifsc: '', bankName: '' }, 'REQUIRED')).toContain('Please fill in');
    expect(bankProblem({ accountHolder: 'Ravi', accountNumber: '', ifsc: '', bankName: '' }, 'OPTIONAL')).toContain('all four');
    expect(fileProblem('photo', 1_200_000)).toContain('under 1 MB');
    expect(fileProblem('education', 1_200_000)).toBeNull();
    expect(fileProblem('education', 6_000_000)).toContain('under 5 MB');
    expect(fileProblem('education', 0)).toContain('empty');
    expect(sizeText(1_234_567)).toBe('1.2 MB');
  });

  // Review 2026-12-24: a phone's camera takes pictures of 2 to 6 MB, far over the photo's 1 MB.
  const big = (type: string, name: string, size = 4_000_000) => new File([new Uint8Array(size)], name, { type });
  const SMALL = btoa('x'.repeat(60_000));

  it('makes a large picture smaller before it is sent, and leaves PDFs and small pictures as they are', async () => {
    const shrink = vi.fn().mockResolvedValue(SMALL);
    const photo = await prepareFile('photo', big('image/jpeg', 'IMG_2041.JPG'), shrink);
    expect(shrink).toHaveBeenCalledWith(expect.any(File), PHOTO_MAX_SIDE);
    expect(photo).toEqual({ fileName: 'IMG_2041.jpg', content: SMALL, size: 60_000 });
    const scan = await prepareFile('aadhaar', big('image/png', 'aadhaar.png'), shrink);
    expect(shrink).toHaveBeenLastCalledWith(expect.any(File), DOCUMENT_MAX_SIDE);
    expect(scan).toMatchObject({ fileName: 'aadhaar.jpg', content: SMALL });
    shrink.mockClear();
    const pdf = await prepareFile('aadhaar', big('application/pdf', 'aadhaar.pdf', 2_000_000), shrink);
    expect(shrink).not.toHaveBeenCalled();
    expect(pdf).toMatchObject({ fileName: 'aadhaar.pdf', size: 2_000_000 });
    const small = await prepareFile('photo', big('image/jpeg', 'me.jpg', 200_000), shrink);
    expect(shrink).not.toHaveBeenCalled();
    expect(small).toMatchObject({ fileName: 'me.jpg', size: 200_000 });
  });

  it('sends the original when the browser cannot shrink it, and refuses in plain words what is still too large', async () => {
    const cannot = vi.fn().mockRejectedValue(new Error('decode failed'));
    expect(await prepareFile('photo', big('image/jpeg', 'me.jpg'), cannot)).toEqual({ problem: 'The photo is too large. Please choose one under 1 MB.' });
    expect(await prepareFile('education', big('image/jpeg', 'cert.jpg', 3_000_000), cannot)).toMatchObject({ fileName: 'cert.jpg', size: 3_000_000 });
    expect(await prepareFile('education', big('application/pdf', 'cert.pdf', 6_000_000), cannot)).toEqual({ problem: 'The file is too large. Please choose one under 5 MB.' });
  });

  it('uploads the smaller picture for a photo chosen on a phone', async () => {
    const send = vi.fn().mockResolvedValue(reply(200, { ok: true, kind: 'photo', fileName: 'IMG_2041.jpg', size: 60_000 }));
    renderJoin(box, link, data(), send, vi.fn().mockResolvedValue(SMALL));
    const input = box.querySelector<HTMLInputElement>('#join-file-photo')!;
    Object.defineProperty(input, 'files', { value: [big('image/jpeg', 'IMG_2041.JPG')], configurable: true });
    input.dispatchEvent(new Event('change'));
    for (let i = 0; i < 5; i++) await flush();
    expect(send).toHaveBeenCalledWith({ ...link, action: 'upload', kind: 'photo', fileName: 'IMG_2041.jpg', content: SMALL });
    expect(box.textContent).toContain('Uploaded: IMG_2041.jpg (60 KB)');
  });

  it('sends the form with only what was asked, and says it was sent', async () => {
    const send = vi.fn().mockResolvedValue(reply(200, { ok: true, sent: true }));
    renderJoin(box, link, data({ files: [{ kind: 'photo', fileName: 'me.jpg', size: 40_000 }] }), send);
    expect(box.textContent).toContain('Uploaded: me.jpg');
    fillNeeded();
    submit();
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    const body = send.mock.calls[0][0] as Record<string, unknown>;
    expect(body).toMatchObject({ ...link, action: 'submit', ids: { aadhaar: '234123412346', uan: '' }, bank: null });
    expect(Object.keys(body.details as object)).toEqual(['dob', 'gender', 'currentAddress', 'emergencyName', 'emergencyPhone', 'bloodGroup']);
    await flush();
    expect(box.textContent).toContain(SENT_TEXT);
  });

  it("shows the server's refusal in plain words", async () => {
    const send = vi.fn().mockResolvedValue(reply(404, { ok: false, error: UNAVAILABLE }));
    renderJoin(box, link, data({ files: [{ kind: 'photo', fileName: 'me.jpg', size: 40_000 }] }), send);
    fillNeeded();
    submit();
    await flush();
    await flush();
    expect(box.textContent).toContain(UNAVAILABLE);
  });

  it('says only that the form was sent once it has been', () => {
    renderJoin(box, link, data({ sent: true, form: null }), vi.fn());
    expect(box.textContent).toContain(SENT_TEXT);
    expect(box.querySelector('form')).toBeNull();
  });
});
