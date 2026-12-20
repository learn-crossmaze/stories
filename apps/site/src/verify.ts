// The page that checks a member letter or certificate (/verify?code=<code>, docs/MEMBER_LETTERS.md §5). GET
// /api/verify says whether a document with that code was issued, and shows only what tells it is genuine: what it is,
// its number and date, who it was issued to and by which library (functions/src/memberLetters/verify.ts, which limits
// how many checks come in an hour). Built with DOM calls and textContent only: names are never read as HTML.

export interface VerifiedDocument {
  valid: boolean;
  title: string;
  number: string;
  issuedOn: string;
  issuedTo: string;
  library: string;
  branch: string;
}

const SOMETHING_WRONG = 'Something went wrong. Please try again in a little while.';
export const NOT_A_CODE = 'Please type the 10-letter code printed at the foot of the document.';

/** The code as typed (spaces and dashes left out), or null when it can't be one. */
export function codeFrom(text: string): string | null {
  const c = text.replace(/[\s-]/g, '').toUpperCase();
  return /^[A-HJKMNP-Z2-9]{10}$/.test(c) ? c : null;
}

/** "19 December 2026". */
export const dayInWords = (d: string) => {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};

function say(box: HTMLElement, text: string, tone: 'ok' | 'error') {
  const p = document.createElement('p');
  p.className = 'form-status';
  p.dataset.tone = tone;
  p.textContent = text;
  box.replaceChildren(p);
}

/** The answer for a document that was found: genuine, or withdrawn by the library. */
export function renderDocument(box: HTMLElement, d: VerifiedDocument) {
  const card = document.createElement('div');
  card.className = 'card';
  const head = document.createElement('h2');
  head.textContent = d.valid ? 'This document is genuine' : 'This document was withdrawn';
  const note = document.createElement('p');
  note.className = 'muted';
  note.textContent = d.valid ? `${d.library} issued it, and it is still valid.` : `${d.library} issued it, then withdrew it: it is no longer valid.`;
  const list = document.createElement('dl');
  const rows: [string, string][] = [
    ['Document', d.title],
    ['Number', d.number],
    ['Issued to', d.issuedTo],
    ['Issued on', dayInWords(d.issuedOn)],
    ['Library', d.branch ? `${d.library}, ${d.branch}` : d.library],
  ];
  for (const [k, v] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    list.append(dt, dd);
  }
  card.append(head, note, list);
  box.replaceChildren(card);
}

/** Asks the server about a code and shows the answer. */
export async function check(box: HTMLElement, code: string, ask: (code: string) => Promise<Response> = (c) => fetch(`/api/verify?code=${encodeURIComponent(c)}`)) {
  try {
    const res = await ask(code);
    const answer = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; document?: VerifiedDocument };
    if (res.ok && answer.ok && answer.document) return renderDocument(box, answer.document);
    say(box, answer.error || SOMETHING_WRONG, 'error');
  } catch {
    say(box, SOMETHING_WRONG, 'error');
  }
}

function start() {
  const box = document.querySelector<HTMLElement>('[data-verify]');
  const form = document.querySelector<HTMLFormElement>('[data-vf-form]');
  if (!box || !form) return;
  const input = form.querySelector<HTMLInputElement>('input[name="code"]')!;
  const status = form.querySelector<HTMLElement>('.form-status')!;
  const run = (text: string) => {
    const code = codeFrom(text);
    if (!code) {
      status.textContent = NOT_A_CODE;
      status.dataset.tone = 'error';
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      return;
    }
    input.removeAttribute('aria-invalid');
    status.textContent = '';
    void check(box, code);
  };
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    run(input.value);
  });
  const given = new URLSearchParams(location.search).get('code');
  if (given) {
    input.value = given;
    run(given);
  }
}

if (typeof document !== 'undefined' && document.querySelector('[data-verify]')) start();
