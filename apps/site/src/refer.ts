// The referral page (/refer?c=<code>, docs/ENQUIRIES.md §5): a member's own link or QR code from the member app opens
// it, and their friend leaves a name and number for the library to call. GET /api/refer says who invited them (first
// name only), the library and the branches to choose from; POST sends the details, which become an enquiry that
// records the member (functions/src/enquiries/referrals.ts, which limits how many come in an hour). Built with DOM
// calls and textContent only: names typed by people are never read as HTML.

import { applyBrandColour } from './theme';

export interface ReferPage {
  ok: true;
  org: { name: string; shortName: string | null; color: string | null; logoUrl: string | null };
  referrer: { firstName: string };
  branches: { id: string; name: string }[];
  branchId: string;
}

export const UNAVAILABLE = 'This invitation link is not in use. Please ask your friend for a new one, or contact the library.';
const SOMETHING_WRONG = 'Something went wrong. Please try again in a little while.';

/** The code a link carries, or null when it carries none that could be one. */
export function codeOf(search: string): string | null {
  const c = (new URLSearchParams(search).get('c') ?? '').trim().toUpperCase();
  return /^[2-9A-Z]{8}$/.test(c) ? c : null;
}

/** Something@somewhere.tld, without spaces (the server checks it properly). */
function looksLikeEmail(text: string): boolean {
  const parts = text.split('@');
  if (parts.length !== 2 || /\s/.test(text)) return false;
  const [local, domain] = parts;
  const dot = domain.lastIndexOf('.');
  return local.length > 0 && dot > 0 && dot < domain.length - 1;
}

/** What the form says before it is sent: the first thing to put right, with the field it is about. */
export function check(v: { name: string; phone: string; email: string; branchId: string }): { field: string; message: string } | null {
  if (v.name.trim().length < 2) return { field: 'name', message: 'Please tell us your name.' };
  if (v.phone.replace(/\D/g, '').length < 10) return { field: 'phone', message: 'Please give a mobile number we can call, e.g. 98765 43210.' };
  if (v.email.trim() && !looksLikeEmail(v.email.trim())) return { field: 'email', message: 'Please check the email address.' };
  if (!v.branchId) return { field: 'branchId', message: 'Please choose a branch.' };
  return null;
}

function say(box: HTMLElement, text: string, tone: 'ok' | 'error') {
  const p = document.createElement('p');
  p.className = 'form-status';
  p.dataset.tone = tone;
  p.textContent = text;
  box.replaceChildren(p);
}

/** The page filled in: who invited them, the library, its branches; the form sends through `send`. */
export function renderPage(box: HTMLElement, code: string, page: ReferPage, send: (body: unknown) => Promise<Response>) {
  const name = page.org.shortName || page.org.name;
  const brand = document.querySelector<HTMLElement>('[data-rf-brand]');
  const logo = document.querySelector<HTMLImageElement>('[data-rf-logo]');
  const org = document.querySelector<HTMLElement>('[data-rf-org]');
  if (brand && org) {
    org.textContent = name;
    if (logo) {
      if (page.org.logoUrl && /^https:\/\//.test(page.org.logoUrl)) logo.src = page.org.logoUrl;
      else logo.remove();
    }
    brand.hidden = false;
  }
  applyBrandColour(page.org.color);
  const title = document.querySelector<HTMLElement>('[data-rf-title]');
  if (title) title.textContent = `${page.referrer.firstName} invited you to ${name}`;
  const lead = document.querySelector<HTMLElement>('[data-rf-lead]');
  if (lead) lead.textContent = 'Leave your details and the library will call you about joining. No payment now.';

  const form = box.querySelector<HTMLFormElement>('[data-rf-form]');
  box.querySelector('[data-rf-loading]')?.remove();
  if (!form) return;
  const select = form.querySelector<HTMLSelectElement>('select[name="branchId"]')!;
  select.replaceChildren(
    ...page.branches.map((b) => {
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = b.name;
      opt.selected = b.id === page.branchId;
      return opt;
    }),
  );
  form.hidden = false;
  const status = form.querySelector<HTMLElement>('.form-status')!;
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const field = (n: string) => form.querySelector<HTMLInputElement>(`[name="${n}"]`);
  const value = (n: string) => (field(n)?.value ?? '').trim();
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    for (const el of form.querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid');
    const v = { name: value('name'), phone: value('phone'), email: value('email'), branchId: select.value };
    const wrong = check(v);
    if (wrong) {
      status.textContent = wrong.message;
      status.dataset.tone = 'error';
      const input = wrong.field === 'branchId' ? select : field(wrong.field);
      input?.setAttribute('aria-invalid', 'true');
      input?.focus();
      return;
    }
    button.disabled = true;
    status.textContent = 'Sending…';
    status.dataset.tone = '';
    const body = { c: code, ...v, children: !!field('children')?.checked, adult: !!field('adult')?.checked, message: value('message'), website: value('website') };
    void send(body)
      .then(async (res) => {
        const answer = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (res.ok && answer.ok) return say(box, `Thank you! ${name} will call you soon.`, 'ok');
        status.textContent = answer.error || SOMETHING_WRONG;
        status.dataset.tone = 'error';
      })
      .catch(() => {
        status.textContent = SOMETHING_WRONG;
        status.dataset.tone = 'error';
      })
      .finally(() => {
        button.disabled = false;
      });
  });
}

async function start() {
  const box = document.querySelector<HTMLElement>('[data-refer]');
  if (!box) return;
  const code = codeOf(location.search);
  if (!code) return say(box, UNAVAILABLE, 'error');
  try {
    const res = await fetch(`/api/refer?c=${encodeURIComponent(code)}`);
    const page = (await res.json().catch(() => ({}))) as ReferPage | { ok?: false; error?: string };
    if (!res.ok || !page.ok) return say(box, ('error' in page && page.error) || UNAVAILABLE, 'error');
    renderPage(box, code, page, (body) => fetch('/api/refer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  } catch {
    say(box, SOMETHING_WRONG, 'error');
  }
}

if (typeof document !== 'undefined' && document.querySelector('[data-refer]')) void start();
