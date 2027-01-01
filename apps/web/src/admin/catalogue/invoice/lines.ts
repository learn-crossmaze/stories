// Words with their places on a page, put together into lines and into words that were printed in pieces. Pure.
import type { Word } from './model';
import { plainMarks } from './isbnText';

/** A piece of text as a PDF gives it: `x`, `y` its left end and middle, from the top left corner. */
export interface TextPiece {
  text: string;
  x: number;
  y: number;
  width: number;
  h: number;
}

export interface Line {
  words: Word[];
  y: number;
  h: number;
}

export const median = (list: number[]) => {
  if (!list.length) return 0;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
};

/** A PDF's pieces of text as words: split at spaces, joined where a word was printed in pieces, and once each. */
export function wordsOf(pieces: TextPiece[]): Word[] {
  const words: (Word & { stuck: boolean; ends: boolean })[] = [];
  for (const p of pieces) {
    const text = plainMarks(p.text);
    if (!text.trim() || !(p.h > 0)) continue;
    const each = p.width / text.length;
    for (const m of text.matchAll(/\S+/g)) {
      const x = p.x + m.index * each;
      words.push({ text: m[0], x, x2: x + m[0].length * each, y: p.y, h: p.h, stuck: m.index === 0, ends: m.index + m[0].length === text.length });
    }
  }
  const out: Word[] = [];
  for (const line of linesOf(words)) {
    let last: (typeof words)[number] | null = null;
    for (const w of line.words as typeof words) {
      // Bold is sometimes printed as the same word twice, a hair apart.
      if (last && last.text === w.text && Math.abs(last.x - w.x) < 0.15 * w.h) continue;
      const gap = last ? w.x - last.x2 : Infinity;
      if (last && last.ends && w.stuck && gap < 0.12 * w.h && gap > -0.35 * w.h) {
        last.text += w.text;
        last.x2 = Math.max(last.x2, w.x2);
        last.ends = w.ends;
        continue;
      }
      last = { ...w };
      out.push(last);
    }
  }
  return out.map(({ text, x, x2, y, h }) => ({ text, x, x2, y, h }));
}

/**
 * Words as lines, top to bottom. Each word joins the line whose last word is level with it, so a line that climbs or
 * falls a little across the page (a photo not quite straight) stays one line.
 */
export function linesOf(words: Word[]): Line[] {
  const lines: Line[] = [];
  for (const w of [...words].sort((a, b) => a.x - b.x)) {
    let best: Line | null = null;
    let least = Infinity;
    for (const line of lines) {
      const end = line.words[line.words.length - 1];
      const off = Math.abs(end.y - w.y);
      if (off < 0.42 * Math.max(Math.min(end.h, w.h), 0.6 * Math.max(end.h, w.h)) && off < least) {
        best = line;
        least = off;
      }
    }
    if (best) best.words.push(w);
    else lines.push({ words: [w], y: w.y, h: w.h });
  }
  for (const line of lines) {
    line.y = line.words.reduce((n, w) => n + w.y, 0) / line.words.length;
    line.h = median(line.words.map((w) => w.h));
  }
  return lines.sort((a, b) => a.y - b.y);
}

/** Runs of words with no more than `gap` line heights between them. */
export function runsOf(line: Line, gap: number): Word[][] {
  const out: Word[][] = [];
  for (const w of line.words) {
    const run = out[out.length - 1];
    if (run && w.x - run[run.length - 1].x2 <= gap * line.h) run.push(w);
    else out.push([w]);
  }
  return out;
}

export const textOf = (words: Word[]) => words.map((w) => w.text).join(' ');
export const overlap = (a: { x: number; x2: number }, b: { x: number; x2: number }) => Math.min(a.x2, b.x2) - Math.max(a.x, b.x);
