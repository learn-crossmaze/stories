// The Training hub's slide decks (docs/HELP.md): every Help guide is also a deck, built here from the guide itself and
// never written by hand. An opening slide (what it is for, where it is, who it is for), its tasks a few steps a slide,
// each flow chart, and its tips. A change to a guide is a change to its deck, and a new guide is a new deck.
//
// Each slide has an id that stays while its heading stays, and a hash of what it says. Someone's progress is the
// hash they saw for each slide id (stored on the server, functions/src/training): when a slide's words change, its
// hash changes and it counts as not seen again. Plain data, no React: the help index generator loads it too.
import type { Role } from '../generated/rbac';
import type { Flow, Guide } from './kit';

export type SlideKind = 'intro' | 'steps' | 'flow' | 'tips';

export interface Slide {
  /** Stays while the heading stays: intro, task:<heading>:<part>, flow:<title>, tips:<part>. */
  id: string;
  kind: SlideKind;
  title: string;
  /** The steps, or the tips; the intro's summary. */
  lines: string[];
  /** A task split over several slides: the number of the first step on this one. */
  firstStep?: number;
  /** The intro: where it is in the menu. */
  where?: string;
  /** The intro: the roles the guide is written for (part of what the slide says, so hashed with it). */
  roles?: readonly Role[];
  flow?: Flow;
  /** What the slide says, hashed: a change makes it "not seen" again. */
  hash: string;
}

export interface Deck {
  key: string;
  title: string;
  slides: Slide[];
  /** A hash of every slide's id and hash: changes whenever the guide does. */
  version: string;
}

/** At most this many steps, and about this much text, on one slide (a long task goes on to the next). */
export const STEPS_PER_SLIDE = 4;
export const CHARS_PER_SLIDE = 600;
export const TIPS_PER_SLIDE = 5;

/** FNV-1a (32 bits) in base 36: short, stable, and the same wherever it runs. */
export function hashOf(value: unknown): string {
  const s = JSON.stringify(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** A heading as an id part: lower case, letters and digits joined by hyphens. */
export function slug(s: string): string {
  const words = s
    .toLowerCase()
    .normalize('NFKD')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.join('-').slice(0, 48) || 'x';
}

/** Lines a few at a time, without passing about CHARS_PER_SLIDE of text (one long line stays whole). */
function chunks(lines: readonly string[], most: number): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (cur.length && (cur.length >= most || size + line.length > CHARS_PER_SLIDE)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(line);
    size += line.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

const part = (title: string, i: number, n: number) => (n > 1 ? `${title} (${i + 1} of ${n})` : title);

/** One guide's deck. */
export function deckOf(g: Guide): Deck {
  const raw: Omit<Slide, 'hash'>[] = [{ id: 'intro', kind: 'intro', title: g.title, lines: [g.summary], where: g.where, roles: g.roles }];
  for (const task of g.tasks) {
    const parts = chunks(task.steps, STEPS_PER_SLIDE);
    let first = 1;
    parts.forEach((lines, i) => {
      raw.push({ id: `task:${slug(task.title)}:${i + 1}`, kind: 'steps', title: part(task.title, i, parts.length), lines, firstStep: first });
      first += lines.length;
    });
  }
  for (const f of g.flows) raw.push({ id: `flow:${slug(f.title)}`, kind: 'flow', title: f.title, lines: [], flow: f });
  const tips = chunks(g.tips, TIPS_PER_SLIDE);
  tips.forEach((lines, i) => raw.push({ id: `tips:${i + 1}`, kind: 'tips', title: part('Good to know', i, tips.length), lines }));
  // Two tasks with the same heading get a number, so ids stay unique within the deck.
  const seen = new Map<string, number>();
  const slides = raw.map((s): Slide => {
    const n = (seen.get(s.id) ?? 0) + 1;
    seen.set(s.id, n);
    const { id, ...content } = s;
    return { ...s, id: n > 1 ? `${id}~${n}` : id, hash: hashOf(content) };
  });
  return { key: g.key, title: g.title, slides, version: hashOf(slides.map((s) => [s.id, s.hash])) };
}

/** A deck as the help index keeps it: each slide's id and hash, in order. */
export type SlideMarks = readonly (readonly [id: string, hash: string])[];

export interface Progress {
  total: number;
  /** Slides seen as they are now. */
  done: number;
  /** Slides seen before and changed since: to look at again. */
  changed: number;
  percent: number;
}

/** How much of a deck someone has seen: a slide counts only if they saw it as it is now. */
export function progressOf(slides: SlideMarks, seen: Readonly<Record<string, string>> | undefined): Progress {
  const total = slides.length;
  const done = slides.filter(([id, hash]) => seen?.[id] === hash).length;
  const changed = slides.filter(([id, hash]) => seen?.[id] !== undefined && seen[id] !== hash).length;
  return { total, done, changed, percent: total ? Math.floor((done / total) * 100) : 0 };
}
