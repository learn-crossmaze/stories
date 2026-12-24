// The joining page (/join?o=<organization>&l=<link>&c=<code>, docs/HRMS.md §18): a new joiner opens the link HR sent
// by email or WhatsApp and fills in their personal details, emergency contact, ID and bank details, and uploads their
// photo and documents, without signing in. GET /api/join shows what the form asks for, POST uploads one file or sends
// the form (functions/src/hr/joiningPublic.ts, which checks the link, limits tries per hour and seals the numbers).
// Built with DOM calls and textContent only: nothing from the server is read as HTML.

import { applyBrandColour } from './theme';

export type Level = 'REQUIRED' | 'OPTIONAL';
export type DocumentKind = 'photo' | 'aadhaar' | 'pan-card' | 'address-proof' | 'bank-proof' | 'education';
export type IdKind = 'aadhaar' | 'pan' | 'bank' | 'uan' | 'esiNumber';
export type PersonalKey = 'dob' | 'gender' | 'bloodGroup' | 'personalEmail' | 'personalPhone' | 'currentAddress' | 'permanentAddress' | 'emergencyName' | 'emergencyRelation' | 'emergencyPhone';

export interface JoinFile {
  fileId?: string;
  kind: string;
  fileName: string;
  size: number;
}
export interface JoinPage {
  ok: true;
  org: { name: string; shortName: string | null; color: string | null; logoUrl: string | null };
  /** True once the form was sent: the link says only that. */
  sent: boolean;
  person?: { firstName: string };
  expiresOn?: string;
  form: { personal: { key: PersonalKey; required: boolean }[]; ids: Partial<Record<IdKind, Level>>; documents: Partial<Record<DocumentKind, Level>> } | null;
  files?: JoinFile[];
}
export interface JoinLink {
  o: string;
  l: string;
  c: string;
}

export const UNAVAILABLE = 'This joining link is not available. Please ask HR for a new one.';
const SOMETHING_WRONG = 'Something went wrong. Please try again in a little while.';
export const SENT_TEXT = 'Thank you! Your details have been sent. HR will check them and get in touch if anything is missing.';

/** Largest files taken (the server checks again): a photo, and any other document. */
export const MAX_PHOTO_BYTES = 1_000_000;
export const MAX_FILE_BYTES = 5_000_000;

export const PERSONAL_WORDS: Record<PersonalKey, { label: string; type: 'date' | 'text' | 'email' | 'tel' | 'textarea' | 'gender'; autocomplete?: string }> = {
  dob: { label: 'Date of birth', type: 'date', autocomplete: 'bday' },
  gender: { label: 'Gender', type: 'gender', autocomplete: 'sex' },
  bloodGroup: { label: 'Blood group', type: 'text' },
  personalEmail: { label: 'Your email (if you have one)', type: 'email', autocomplete: 'email' },
  personalPhone: { label: 'Your mobile number', type: 'tel', autocomplete: 'tel' },
  currentAddress: { label: 'Where you live now', type: 'textarea', autocomplete: 'street-address' },
  permanentAddress: { label: 'Permanent address (if different)', type: 'textarea' },
  emergencyName: { label: 'Emergency contact: name', type: 'text' },
  emergencyRelation: { label: 'Emergency contact: how they are related to you', type: 'text' },
  emergencyPhone: { label: 'Emergency contact: phone', type: 'tel' },
};
export const ID_WORDS: Record<Exclude<IdKind, 'bank'>, { label: string; hint: string }> = {
  aadhaar: { label: 'Aadhaar number', hint: '12 digits' },
  pan: { label: 'PAN', hint: 'like ABCDE1234F' },
  uan: { label: 'UAN (provident fund)', hint: '12 digits, if you have one' },
  esiNumber: { label: 'ESI number', hint: '10 to 17 digits, if you have one' },
};
export const DOCUMENT_WORDS: Record<DocumentKind, string> = {
  photo: 'Your photo (a clear picture of your face)',
  aadhaar: 'Aadhaar card',
  'pan-card': 'PAN card',
  'address-proof': 'Address proof',
  'bank-proof': 'Bank proof (a cancelled cheque or passbook page)',
  education: 'Education certificate',
};

/** The organization, link and code a link names, or null when it names none. */
export function linkOf(search: string): JoinLink | null {
  const q = new URLSearchParams(search);
  const o = q.get('o') ?? '';
  const l = q.get('l') ?? '';
  const c = q.get('c') ?? '';
  const ok = (v: string) => /^[\w-]{1,64}$/.test(v);
  return ok(o) && ok(l) && /^[0-9a-f]{64}$/.test(c) ? { o, l, c } : null;
}

/** "2027-01-05" as "5 January 2027". */
export function longDate(d: string | null | undefined): string {
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return '';
  return new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** 1234567 bytes as "1.2 MB". */
export const sizeText = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

/** Long side of a shrunk picture: the photo (a profile picture), and a document (enough for the small print on an ID). */
export const PHOTO_MAX_SIDE = 800;
export const DOCUMENT_MAX_SIDE = 2200;
/** Pictures larger than this are made smaller before they are sent: a phone's camera takes 2 to 6 MB. */
const SHRINK_PHOTO_ABOVE = 300_000;
const SHRINK_DOCUMENT_ABOVE = 1_000_000;

/** Base64 text's size in bytes. */
const bytesOf = (base64: string) => Math.floor((base64.length * 3) / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);

/**
 * Shrinks a picture to a JPEG of at most `maxSide` pixels on its long side, as base64 (no data: prefix), on a white
 * background (a transparent PNG would turn black). Throws where the browser can't read it.
 */
export async function shrinkToJpeg(file: File, maxSide: number): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1] ?? '';
}

/**
 * What to upload for a chosen file (review 2026-12-24: phone pictures are far over the limits): a large picture (the
 * photo, or a JPEG or PNG of a document) is re-encoded as a smaller JPEG named `.jpg`; a PDF, a small picture, and a
 * picture the browser can't read or that would not get smaller go as they are. What is still over the limit is
 * refused in plain words (`problem`). The server checks the size and type again. `shrink` is replaceable for tests.
 */
export async function prepareFile(
  kind: DocumentKind,
  file: File,
  shrink: (file: File, maxSide: number) => Promise<string> = shrinkToJpeg,
): Promise<{ fileName: string; content: string; size: number } | { problem: string }> {
  const picture = kind === 'photo' ? ['image/jpeg', 'image/png', 'image/webp'].includes(file.type) : ['image/jpeg', 'image/png'].includes(file.type);
  const name = file.name.slice(0, 120) || 'file';
  if (file.size === 0) return { problem: fileProblem(kind, 0)! };
  if (picture && file.size > (kind === 'photo' ? SHRINK_PHOTO_ABOVE : SHRINK_DOCUMENT_ABOVE)) {
    // A very large picture can fail to decode on a phone: then the original goes, if it fits.
    const small = await shrink(file, kind === 'photo' ? PHOTO_MAX_SIDE : DOCUMENT_MAX_SIDE).catch(() => '');
    const size = bytesOf(small);
    if (small && size < file.size && !fileProblem(kind, size)) return { fileName: (name.replace(/\.[^.]*$/, '') || 'photo').slice(0, 116) + '.jpg', content: small, size };
  }
  const problem = fileProblem(kind, file.size);
  if (problem) return { problem };
  return { fileName: name, content: await asBase64(file), size: file.size };
}

/** Whether a file may be sent, by size (the server checks its type by its first bytes). Null when it may. */
export function fileProblem(kind: DocumentKind, size: number): string | null {
  if (size === 0) return 'The file is empty. Please choose it again.';
  if (kind === 'photo' && size > MAX_PHOTO_BYTES) return 'The photo is too large. Please choose one under 1 MB.';
  if (size > MAX_FILE_BYTES) return 'The file is too large. Please choose one under 5 MB.';
  return null;
}

/** The bank fields: all four, or none (when the account is optional). Null when fine. */
export function bankProblem(bank: Record<string, string>, level: Level | undefined): string | null {
  const filled = Object.values(bank).filter((v) => v.trim() !== '').length;
  if (filled === 0) return level === 'REQUIRED' ? 'Please fill in your bank account.' : null;
  if (filled < 4) return 'Please fill in all four bank details, or leave them all empty.';
  return null;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

function say(box: HTMLElement, text: string, tone: 'muted' | 'ok' | 'error' = 'muted') {
  box.replaceChildren(el('p', { class: tone === 'muted' ? 'muted' : 'form-status', 'data-tone': tone }, text));
}

/** A labelled field; returns its input. */
function field(
  parent: HTMLElement,
  idName: string,
  label: string,
  kind: 'date' | 'text' | 'email' | 'tel' | 'textarea' | 'gender',
  required: boolean,
  extra: Record<string, string> = {},
  hint?: string,
) {
  const row = el('div', { class: 'form-row' });
  const labelEl = el('label', { for: `join-${idName}` }, required ? `${label} (needed)` : label);
  let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  if (kind === 'textarea') input = el('textarea', { id: `join-${idName}`, name: idName, rows: '3', maxlength: '300', ...extra });
  else if (kind === 'gender') {
    input = el('select', { id: `join-${idName}`, name: idName, ...extra });
    for (const [value, text] of [
      ['', 'Choose'],
      ['FEMALE', 'Female'],
      ['MALE', 'Male'],
      ['OTHER', 'Other'],
    ])
      input.append(el('option', { value }, text));
  } else input = el('input', { id: `join-${idName}`, name: idName, type: kind, ...extra });
  if (required) input.setAttribute('aria-required', 'true');
  row.append(labelEl);
  if (hint) {
    input.setAttribute('aria-describedby', `join-${idName}-hint`);
    row.append(el('p', { class: 'muted', id: `join-${idName}-hint` }, hint));
  }
  row.append(input);
  parent.append(row);
  return input;
}

/** Reads a chosen file as base64 (without the data: prefix). */
const asBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('read failed'));
    reader.readAsDataURL(file);
  });

/** The form: personal details, ID and bank details, documents, then Send. */
export function renderJoin(box: HTMLElement, link: JoinLink, page: JoinPage, send: (body: unknown) => Promise<Response>, shrink: (file: File, maxSide: number) => Promise<string> = shrinkToJpeg) {
  const orgName = page.org.shortName || page.org.name;
  const brand = document.querySelector<HTMLElement>('[data-fb-brand]');
  const logo = document.querySelector<HTMLImageElement>('[data-fb-logo]');
  const org = document.querySelector<HTMLElement>('[data-fb-org]');
  if (brand && org) {
    org.textContent = orgName;
    if (logo) {
      if (page.org.logoUrl && /^https:\/\//.test(page.org.logoUrl)) logo.src = page.org.logoUrl;
      else logo.remove();
    }
    brand.hidden = false;
  }
  applyBrandColour(page.org.color);
  const card = el('div', { class: 'card offer-card' });
  if (page.sent || !page.form) {
    card.append(el('p', { class: 'form-status', 'data-tone': 'ok' }, SENT_TEXT));
    box.replaceChildren(card);
    return;
  }
  const form = page.form;
  const intro = `Hello${page.person?.firstName ? ` ${page.person.firstName}` : ''}! ${orgName} asks you to fill in this form before you join.`;
  card.append(el('p', {}, intro));
  if (page.expiresOn) card.append(el('p', { class: 'muted' }, `This link works until ${longDate(page.expiresOn)}, and only until you send the form.`));
  const formEl = el('form', { class: 'offer-answer', novalidate: '' });

  const personal = el('fieldset');
  personal.append(el('legend', {}, 'About you'));
  const inputs = new Map<string, HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>();
  for (const { key, required } of form.personal) {
    const words = PERSONAL_WORDS[key];
    inputs.set(key, field(personal, key, words.label, words.type, required, words.autocomplete ? { autocomplete: words.autocomplete } : {}));
  }
  formEl.append(personal);

  const idKeys = (['aadhaar', 'pan', 'uan', 'esiNumber'] as const).filter((k) => form.ids[k]);
  const idInputs = new Map<string, HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>();
  if (idKeys.length) {
    const ids = el('fieldset');
    ids.append(el('legend', {}, 'ID numbers'));
    for (const k of idKeys)
      idInputs.set(k, field(ids, k, ID_WORDS[k].label, 'text', form.ids[k] === 'REQUIRED', { autocomplete: 'off', inputmode: k === 'pan' ? 'text' : 'numeric' }, ID_WORDS[k].hint));
    formEl.append(ids);
  }

  const bankInputs = new Map<string, HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>();
  if (form.ids.bank) {
    const bank = el('fieldset');
    bank.append(el('legend', {}, form.ids.bank === 'REQUIRED' ? 'Bank account for your salary (needed)' : 'Bank account for your salary'));
    const req = form.ids.bank === 'REQUIRED';
    bankInputs.set('accountHolder', field(bank, 'accountHolder', 'Name on the account', 'text', req, { autocomplete: 'off' }));
    bankInputs.set('accountNumber', field(bank, 'accountNumber', 'Account number', 'text', req, { autocomplete: 'off', inputmode: 'numeric' }));
    bankInputs.set('ifsc', field(bank, 'ifsc', 'IFSC', 'text', req, { autocomplete: 'off' }, 'like HDFC0001234, printed on your cheque book or passbook'));
    bankInputs.set('bankName', field(bank, 'bankName', 'Bank name', 'text', req, { autocomplete: 'off' }));
    formEl.append(bank);
  }

  const uploaded = new Map<string, JoinFile>((page.files ?? []).map((f) => [f.kind, f]));
  const docKinds = (Object.keys(DOCUMENT_WORDS) as DocumentKind[]).filter((k) => form.documents[k]);
  if (docKinds.length) {
    const docs = el('fieldset');
    docs.append(el('legend', {}, 'Photo and documents'));
    docs.append(el('p', { class: 'muted' }, 'A PDF, JPEG or PNG each; the photo a JPEG, PNG or WebP picture. Pictures from your phone are made smaller before they are sent.'));
    for (const kind of docKinds) {
      const row = el('div', { class: 'form-row' });
      const required = form.documents[kind] === 'REQUIRED';
      const input = el('input', {
        id: `join-file-${kind}`,
        type: 'file',
        accept: kind === 'photo' ? 'image/jpeg,image/png,image/webp' : 'application/pdf,image/jpeg,image/png',
        'aria-describedby': `join-file-${kind}-status`,
      });
      const status = el('p', { class: 'muted', id: `join-file-${kind}-status`, role: 'status' });
      const showDone = () => {
        const f = uploaded.get(kind);
        status.textContent = f ? `Uploaded: ${f.fileName} (${sizeText(f.size)}). Choose another file to replace it.` : '';
      };
      showDone();
      input.addEventListener('change', () => {
        const file = input.files?.[0];
        if (!file) return;
        status.textContent = 'Uploading…';
        void prepareFile(kind, file, shrink)
          .then(async (ready) => {
            if ('problem' in ready) {
              status.textContent = ready.problem;
              return;
            }
            const res = await send({ ...link, action: 'upload', kind, fileName: ready.fileName, content: ready.content });
            const answer = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; fileName?: string; size?: number };
            if (res.ok && answer.ok) {
              uploaded.set(kind, { kind, fileName: answer.fileName ?? ready.fileName, size: answer.size ?? ready.size });
              return showDone();
            }
            status.textContent = answer.error || SOMETHING_WRONG;
          })
          .catch(() => {
            status.textContent = SOMETHING_WRONG;
          })
          .finally(() => {
            input.value = '';
          });
      });
      row.append(el('label', { for: `join-file-${kind}` }, required ? `${DOCUMENT_WORDS[kind]} (needed)` : DOCUMENT_WORDS[kind]), input, status);
      docs.append(row);
    }
    formEl.append(docs);
  }

  const status = el('p', { class: 'form-status', role: 'status' });
  const button = el('button', { class: 'btn btn-filled', type: 'submit' }, 'Send my details');
  formEl.append(el('p', { class: 'muted' }, 'Your details go only to HR, who check them before they go onto your record. Once you send the form, this link stops working.'), status, button);
  const fail = (text: string, focus?: HTMLElement | null) => {
    status.textContent = text;
    status.dataset.tone = 'error';
    focus?.focus();
  };
  formEl.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const value = (m: Map<string, HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>, k: string) => m.get(k)?.value.trim() ?? '';
    const missingPersonal = form.personal.find((p) => p.required && !value(inputs, p.key));
    if (missingPersonal) return fail(`Please fill in: ${PERSONAL_WORDS[missingPersonal.key].label.toLowerCase()}.`, inputs.get(missingPersonal.key));
    const missingId = idKeys.find((k) => form.ids[k] === 'REQUIRED' && !value(idInputs, k));
    if (missingId) return fail(`Please fill in: ${ID_WORDS[missingId].label}.`, idInputs.get(missingId));
    const bank = Object.fromEntries([...bankInputs.keys()].map((k) => [k, value(bankInputs, k)]));
    const bankIssue = form.ids.bank ? bankProblem(bank, form.ids.bank) : null;
    if (bankIssue) return fail(bankIssue, bankInputs.get('accountHolder'));
    const missingDoc = docKinds.find((k) => form.documents[k] === 'REQUIRED' && !uploaded.has(k));
    if (missingDoc) return fail(`Please upload: ${DOCUMENT_WORDS[missingDoc].toLowerCase()}.`, document.getElementById(`join-file-${missingDoc}`));
    button.disabled = true;
    status.textContent = 'Sending…';
    status.dataset.tone = '';
    const details = Object.fromEntries(form.personal.map((p) => [p.key, value(inputs, p.key)]));
    const ids = Object.fromEntries(idKeys.map((k) => [k, value(idInputs, k)]));
    const bankFilled = Object.values(bank).some((v) => v !== '');
    void send({ ...link, action: 'submit', details, ids, bank: form.ids.bank && bankFilled ? bank : null })
      .then(async (res) => {
        const answer = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (res.ok && answer.ok) return say(box, SENT_TEXT, 'ok');
        fail(answer.error || SOMETHING_WRONG);
      })
      .catch(() => fail(SOMETHING_WRONG))
      .finally(() => {
        button.disabled = false;
      });
  });
  card.append(formEl);
  box.replaceChildren(card);
}

async function start() {
  const box = document.querySelector<HTMLElement>('[data-join]');
  if (!box) return;
  const link = linkOf(location.search);
  if (!link) return say(box, UNAVAILABLE, 'error');
  try {
    const res = await fetch(`/api/join?o=${encodeURIComponent(link.o)}&l=${encodeURIComponent(link.l)}&c=${link.c}`);
    const page = (await res.json().catch(() => ({}))) as JoinPage | { ok?: false; error?: string };
    if (!res.ok || !page.ok) return say(box, ('error' in page && page.error) || UNAVAILABLE, 'error');
    renderJoin(box, link, page, (body) => fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  } catch {
    say(box, SOMETHING_WRONG, 'error');
  }
}

if (typeof document !== 'undefined' && document.querySelector('[data-join]')) void start();
