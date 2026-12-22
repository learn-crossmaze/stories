// The feedback page (/feedback?o=<organization>&b=<branch>, docs/FEEDBACK.md §4): a branch's link or QR code opens it,
// and anyone answers the forms open to everyone there, without signing in. GET /api/feedback lists them, POST sends
// one answer (functions/src/feedback/public.ts, which limits how many come in an hour and keeps nothing that names the
// visitor). Built with DOM calls and textContent only: what staff wrote is never read as HTML.

import { applyBrandColour } from './theme';

export type QuestionKind = 'RATING' | 'CHOICE' | 'TEXT';
export interface Question {
  key: string;
  kind: QuestionKind;
  label: string;
  required: boolean;
  options: string[];
}
export interface PublicForm {
  id: string;
  title: string;
  intro: string;
  closesOn: string | null;
  questions: Question[];
}
export interface FeedbackPage {
  ok: true;
  org: { name: string; shortName: string | null; color: string | null; logoUrl: string | null };
  branch: { id: string; name: string };
  forms: PublicForm[];
}
type Answers = Record<string, number | string>;

export const UNAVAILABLE = 'This feedback page is not available. Please ask at the library for a new link.';
const SOMETHING_WRONG = 'Something went wrong. Please try again in a little while.';
const NEEDED = 'Please answer this question.';

/** The organization and branch a link names, or null when it names none. */
export function placeOf(search: string): { o: string; b: string } | null {
  const q = new URLSearchParams(search);
  const o = q.get('o') ?? '';
  const b = q.get('b') ?? '';
  const ok = (v: string) => /^[\w-]{1,64}$/.test(v);
  return ok(o) && ok(b) ? { o, b } : null;
}

/** The answers worth sending: blank written answers and unanswered questions left out. */
export const filled = (answers: Answers): Answers => Object.fromEntries(Object.entries(answers).filter(([, v]) => (typeof v === 'string' ? v.trim() !== '' : Number.isFinite(v))));

/** The questions that need an answer and have none. */
export const missing = (questions: Question[], answers: Answers) => questions.filter((q) => q.required && !(q.key in filled(answers))).map((q) => q.key);

/** Answered on this device already (a courtesy, so a visitor isn't asked twice; the server limits answers itself). */
const answeredKey = (formId: string) => `stories.feedback.${formId}`;
const answeredHere = (formId: string) => {
  try {
    return localStorage.getItem(answeredKey(formId)) !== null;
  } catch {
    return false;
  }
};
const rememberAnswered = (formId: string) => {
  try {
    localStorage.setItem(answeredKey(formId), new Date().toISOString().slice(0, 10));
  } catch {
    // Private browsing: nothing kept, nothing lost.
  }
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A message in the page's box, in place of what was there. */
function say(box: HTMLElement, text: string, tone: 'muted' | 'ok' | 'error' = 'muted') {
  const p = el('p', { class: tone === 'muted' ? 'muted' : 'form-status', 'data-tone': tone }, text);
  box.replaceChildren(p);
}

/** One question's controls: a rating from 1 to 5 or a choice as radio buttons, a written answer as a text box. */
function questionField(q: Question, n: number, onChange: (v: number | string) => void): { node: HTMLElement; error: HTMLElement } {
  const id = `fb-${q.key}`;
  const error = el('p', { class: 'form-status', 'data-tone': 'error', id: `${id}-error` });
  const label = `${n}. ${q.label}${q.required ? '' : ' (optional)'}`;
  if (q.kind === 'TEXT') {
    const row = el('div', { class: 'form-row' });
    const lab = el('label', { for: id }, label);
    const area = el('textarea', { id, name: q.key, rows: '4', maxlength: '1000', 'aria-describedby': `${id}-error` });
    area.addEventListener('input', () => onChange(area.value));
    row.append(lab, area, error);
    return { node: row, error };
  }
  const set = el('fieldset', { class: 'fb-question', 'aria-describedby': `${id}-error` });
  set.append(el('legend', {}, label));
  const options = el('div', { class: 'fb-options' });
  const values: (number | string)[] = q.kind === 'RATING' ? [1, 2, 3, 4, 5] : q.options;
  values.forEach((v, i) => {
    const opt = el('label', { class: 'fb-option' });
    const input = el('input', { type: 'radio', name: id, id: `${id}-${i}` });
    if (q.kind === 'RATING') input.setAttribute('aria-label', `${v} out of 5`);
    input.addEventListener('change', () => input.checked && onChange(v));
    opt.append(input, el('span', q.kind === 'RATING' ? { 'aria-hidden': 'true' } : {}, String(v)));
    options.append(opt);
  });
  set.append(options);
  if (q.kind === 'RATING') {
    const scale = el('p', { class: 'fb-scale muted', 'aria-hidden': 'true' });
    scale.append(el('span', {}, 'Poor'), el('span', {}, 'Excellent'));
    set.append(scale);
  }
  set.append(error);
  return { node: set, error };
}

/** A form to answer: its questions, the field robots fill in, and the button. Resolves once it is sent. */
export function renderForm(box: HTMLElement, place: { o: string; b: string }, form: PublicForm, send: (body: unknown) => Promise<Response>) {
  const answers: Answers = {};
  const node = el('form', { class: 'card fb-form', novalidate: '' });
  node.append(el('h2', {}, form.title));
  if (form.intro) node.append(el('p', { class: 'muted' }, form.intro));
  const errors = new Map<string, HTMLElement>();
  form.questions.forEach((q, i) => {
    const field = questionField(q, i + 1, (v) => {
      answers[q.key] = v;
      const e = errors.get(q.key);
      if (e) e.textContent = '';
    });
    errors.set(q.key, field.error);
    node.append(field.node);
  });
  // Hidden from people, filled in by robots: the server thanks them and keeps nothing (as the enquiry forms do).
  const hp = el('div', { class: 'hp', 'aria-hidden': 'true' });
  hp.append(el('label', { for: 'fb-website' }, 'Leave this empty'), el('input', { id: 'fb-website', name: 'website', tabindex: '-1', autocomplete: 'off' }));
  node.append(hp);
  const status = el('p', { class: 'form-status', role: 'status' });
  const button = el('button', { class: 'btn btn-filled', type: 'submit' }, 'Send my answers');
  node.append(status, button);
  node.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const gaps = missing(form.questions, answers);
    for (const key of gaps) {
      const e = errors.get(key);
      if (e) e.textContent = NEEDED;
    }
    if (gaps.length) {
      status.textContent = 'Please answer the questions marked.';
      status.dataset.tone = 'error';
      node.querySelector<HTMLElement>(`#fb-${gaps[0]}, [name="fb-${gaps[0]}"]`)?.focus();
      return;
    }
    button.disabled = true;
    status.textContent = 'Sending…';
    status.dataset.tone = '';
    const website = (node.querySelector<HTMLInputElement>('input[name="website"]')?.value ?? '').trim();
    void send({ o: place.o, b: place.b, f: form.id, answers: filled(answers), website })
      .then(async (res) => {
        const answer = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; issues?: { path: string; message: string }[] };
        if (res.ok && answer.ok) {
          rememberAnswered(form.id);
          say(box, 'Thank you! Your answers are sent.', 'ok');
          return;
        }
        for (const issue of answer.issues ?? []) {
          const e = errors.get(issue.path.replace(/^answers\./, ''));
          if (e) e.textContent = issue.message;
        }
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
  box.replaceChildren(node);
}

/** The page: the library's name and logo, then its one form, or a choice of its forms. */
export function renderPage(box: HTMLElement, place: { o: string; b: string }, page: FeedbackPage, send: (body: unknown) => Promise<Response>) {
  const name = page.org.shortName || page.org.name;
  const brand = document.querySelector<HTMLElement>('[data-fb-brand]');
  const logo = document.querySelector<HTMLImageElement>('[data-fb-logo]');
  const org = document.querySelector<HTMLElement>('[data-fb-org]');
  if (brand && org) {
    org.textContent = name;
    if (logo) {
      if (page.org.logoUrl && /^https:\/\//.test(page.org.logoUrl)) logo.src = page.org.logoUrl;
      else logo.remove();
    }
    brand.hidden = false;
  }
  applyBrandColour(page.org.color);
  const lead = document.querySelector<HTMLElement>('[data-fb-lead]');
  if (lead) lead.textContent = `${page.branch.name}: a few quick questions. No sign-in needed, and your answers are kept without your name.`;
  const forms = page.forms.filter((f) => !answeredHere(f.id));
  if (!page.forms.length) return say(box, 'There are no questions right now. Thank you for wanting to help!');
  if (!forms.length) return say(box, 'You have already answered from this device. Thank you!', 'ok');
  if (forms.length === 1) return renderForm(box, place, forms[0], send);
  const list = el('ul', { class: 'fb-list' });
  for (const f of forms) {
    const item = el('li');
    const button = el('button', { type: 'button', class: 'btn btn-outlined' }, f.title);
    button.addEventListener('click', () => renderForm(box, place, f, send));
    item.append(button);
    list.append(item);
  }
  box.replaceChildren(el('h2', {}, 'Choose what to answer'), list);
}

async function start() {
  const box = document.querySelector<HTMLElement>('[data-feedback]');
  if (!box) return;
  const place = placeOf(location.search);
  if (!place) return say(box, UNAVAILABLE, 'error');
  try {
    const res = await fetch(`/api/feedback?o=${encodeURIComponent(place.o)}&b=${encodeURIComponent(place.b)}`);
    const page = (await res.json().catch(() => ({}))) as FeedbackPage | { ok?: false; error?: string };
    if (!res.ok || !page.ok) return say(box, ('error' in page && page.error) || UNAVAILABLE, 'error');
    renderPage(box, place, page, (body) => fetch('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  } catch {
    say(box, SOMETHING_WRONG, 'error');
  }
}

if (typeof document !== 'undefined' && document.querySelector('[data-feedback]')) void start();
