// The offer page (/offer?o=<organization>&l=<letter>&c=<code>, docs/HRMS.md §12): the joining link HR sends someone who
// has no StoryMaze sign-in yet opens it. They read their offer letter (its PDF opens from the same link) and accept it,
// or decline it with a reason, on or before the date to accept by. GET /api/offer shows the letter, POST answers it
// (functions/src/hr/offerPublic.ts, which checks the link and limits tries per hour). Built with DOM calls and
// textContent only: nothing from the server is read as HTML.

import { applyBrandColour } from './theme';

export interface OfferPage {
  ok: true;
  org: { name: string; shortName: string | null; color: string | null; logoUrl: string | null };
  /** The letter's terms, only while it can be answered: an answered or lapsed letter's link shows only `why`. */
  offer: {
    offerId: string;
    number: string;
    employeeName: string;
    designation: string | null;
    department: string | null;
    joiningDate: string | null;
    annualCtc: number | null;
    workLocation: string | null;
    acceptBy: string | null;
    issuedOn: string;
    acceptance: 'WAITING' | 'ACCEPTED' | 'DECLINED';
  } | null;
  acceptance: 'WAITING' | 'ACCEPTED' | 'DECLINED' | null;
  canAnswer: boolean;
  why: string | null;
}
export interface OfferLink {
  o: string;
  l: string;
  c: string;
}

export const UNAVAILABLE = 'This offer link is not available. Please ask HR for a new one.';
const SOMETHING_WRONG = 'Something went wrong. Please try again in a little while.';
export const REASON_NEEDED = 'Please say why you are declining (a few words are enough).';

/** The organization, letter and code a link names, or null when it names none. */
export function linkOf(search: string): OfferLink | null {
  const q = new URLSearchParams(search);
  const o = q.get('o') ?? '';
  const l = q.get('l') ?? '';
  const c = q.get('c') ?? '';
  const ok = (v: string) => /^[\w-]{1,64}$/.test(v);
  return ok(o) && ok(l) && /^[0-9a-f]{64}$/.test(c) ? { o, l, c } : null;
}

/** "2027-01-05" as "5 January 2027". */
export function longDate(d: string | null): string {
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return '';
  return new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Whole rupees a year, Indian grouping. */
export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** Where the letter's PDF opens: the same link, asking for the file. */
export const fileUrl = (link: OfferLink) => `/api/offer?o=${encodeURIComponent(link.o)}&l=${encodeURIComponent(link.l)}&c=${link.c}&file=1`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

function say(box: HTMLElement, text: string, tone: 'muted' | 'ok' | 'error' = 'muted') {
  box.replaceChildren(el('p', { class: tone === 'muted' ? 'muted' : 'form-status', 'data-tone': tone }, text));
}

/** The letter's main terms, as a list of facts. */
function facts(o: NonNullable<OfferPage['offer']>) {
  const list = el('dl', { class: 'offer-facts' });
  const add = (term: string, value: string | null) => {
    if (!value) return;
    list.append(el('dt', {}, term), el('dd', {}, value));
  };
  add('For', o.employeeName);
  add('Position', [o.designation, o.department].filter(Boolean).join(', '));
  add('Joining on', longDate(o.joiningDate));
  add('Annual cost to company', o.annualCtc ? rupees(o.annualCtc) : null);
  add('Place of work', o.workLocation);
  add('Please answer by', longDate(o.acceptBy));
  add('Letter number', o.number);
  return list;
}

/** What the person is told once the offer is answered. */
export const answeredText = (acceptance: 'ACCEPTED' | 'DECLINED', org: string) =>
  acceptance === 'ACCEPTED'
    ? `Thank you! You have accepted the offer. ${org} has been told and will be in touch about your first day.`
    : `You have declined the offer. ${org} has been told. Thank you for letting us know.`;

/** The page: the letter's terms, a link to the PDF, and I accept / Decline (with a reason). */
export function renderOffer(box: HTMLElement, link: OfferLink, page: OfferPage, send: (body: unknown) => Promise<Response>) {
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
  // Answered, or its date has passed: the link is used up and says only that (no terms, no PDF).
  if (!page.canAnswer || !page.offer) {
    const answered = page.acceptance === 'ACCEPTED' || page.acceptance === 'DECLINED';
    card.append(el('p', { class: 'form-status', 'data-tone': answered ? 'ok' : 'error' }, page.why ?? UNAVAILABLE));
    box.replaceChildren(card);
    return;
  }
  card.append(facts(page.offer));
  const open = el('a', { class: 'btn btn-outlined', href: fileUrl(link), target: '_blank', rel: 'noopener noreferrer' }, 'Read the full letter (PDF)');
  card.append(open);
  const form = el('form', { class: 'offer-answer', novalidate: '' });
  const set = el('fieldset');
  set.append(el('legend', {}, 'Your answer'));
  const options = el('div', { class: 'fb-options' });
  const choice = (value: 'ACCEPT' | 'DECLINE', text: string) => {
    const label = el('label', { class: 'fb-option' });
    const input = el('input', { type: 'radio', name: 'decision', value, id: `offer-${value.toLowerCase()}` });
    label.append(input, el('span', {}, text));
    options.append(label);
    return input;
  };
  const accept = choice('ACCEPT', 'I accept this offer');
  const decline = choice('DECLINE', 'I decline this offer');
  set.append(options);
  const reasonRow = el('div', { class: 'form-row' });
  reasonRow.hidden = true;
  const reason = el('textarea', { id: 'offer-reason', name: 'reason', rows: '3', maxlength: '500', 'aria-describedby': 'offer-reason-error' });
  const reasonError = el('p', { class: 'form-status', 'data-tone': 'error', id: 'offer-reason-error' });
  reasonRow.append(el('label', { for: 'offer-reason' }, 'Why are you declining?'), reason, reasonError);
  const status = el('p', { class: 'form-status', role: 'status' });
  const button = el('button', { class: 'btn btn-filled', type: 'submit' }, 'Send my answer');
  const sync = () => {
    reasonRow.hidden = !decline.checked;
    button.textContent = accept.checked ? 'I accept' : decline.checked ? 'Decline the offer' : 'Send my answer';
  };
  accept.addEventListener('change', sync);
  decline.addEventListener('change', sync);
  form.append(set, reasonRow, el('p', { class: 'muted' }, 'Your answer is kept on the letter with the time, and the internet address and browser it came from.'), status, button);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    reasonError.textContent = '';
    if (!accept.checked && !decline.checked) {
      status.textContent = 'Please choose to accept or decline.';
      status.dataset.tone = 'error';
      accept.focus();
      return;
    }
    if (decline.checked && reason.value.trim().length < 3) {
      reasonError.textContent = REASON_NEEDED;
      reason.focus();
      return;
    }
    button.disabled = true;
    status.textContent = 'Sending…';
    status.dataset.tone = '';
    void send({ ...link, decision: accept.checked ? 'ACCEPT' : 'DECLINE', reason: decline.checked ? reason.value.trim() : '' })
      .then(async (res) => {
        const answer = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; acceptance?: 'ACCEPTED' | 'DECLINED' };
        if (res.ok && answer.ok && answer.acceptance) return say(box, answeredText(answer.acceptance, orgName), 'ok');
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
  card.append(form);
  box.replaceChildren(card);
}

async function start() {
  const box = document.querySelector<HTMLElement>('[data-offer]');
  if (!box) return;
  const link = linkOf(location.search);
  if (!link) return say(box, UNAVAILABLE, 'error');
  try {
    const res = await fetch(`/api/offer?o=${encodeURIComponent(link.o)}&l=${encodeURIComponent(link.l)}&c=${link.c}`);
    const page = (await res.json().catch(() => ({}))) as OfferPage | { ok?: false; error?: string };
    if (!res.ok || !page.ok) return say(box, ('error' in page && page.error) || UNAVAILABLE, 'error');
    renderOffer(box, link, page, (body) => fetch('/api/offer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  } catch {
    say(box, SOMETHING_WRONG, 'error');
  }
}

if (typeof document !== 'undefined' && document.querySelector('[data-offer]')) void start();
