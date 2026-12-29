// The text of a PDF's pages and where it stands, with pdf.js: in the browser, in pdf.js's own worker, both from our own
// address. Loaded only when a PDF is chosen. A PDF is someone else's file: only its text and its pictures are read, no
// script of it is run, no form is filled and nothing is fetched that it asks for (this version of pdf.js has no eval).
import jbig2 from 'pdfjs-dist/wasm/jbig2.wasm?url';
import openjpeg from 'pdfjs-dist/wasm/openjpeg.wasm?url';
import { getDocument, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import PdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker';

import { type TextPiece, wordsOf } from './lines';
import type { Word } from './model';
import { FileProblem } from './problems';
import { atMost, untilAborted } from './waiting';

/** Pictures in some scans (JBIG2, JPEG 2000) are unpacked with pdf.js's own small wasm files, by the names it asks for. */
const WASM: Record<string, string> = { 'jbig2.wasm': jbig2, 'openjpeg.wasm': openjpeg };
class OwnFiles {
  async fetch({ filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const url = WASM[filename];
    if (!url) throw new Error(`${filename} is not kept here`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${filename}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

export interface OpenPdf {
  pages: number;
  /** The words of a page (from 1). */
  words(page: number): Promise<Word[]>;
  /** The page drawn for OCR, its shorter side about `side` pixels. */
  draw(page: number, side: number): Promise<HTMLCanvasElement>;
  close(): Promise<void>;
}

/** Largest picture inside a PDF that is unpacked, in pixels. */
const MAX_PICTURE = 60_000_000;

/** Longest one step may take (opening, or a page's words or picture): a broken or crafted file may never finish. */
const STEP_MS = 60_000;

/** Opens a PDF. When `signal` aborts, whatever is running is ended at once, worker and all, and every step rejects. */
export async function openPdf(data: Uint8Array, signal: AbortSignal): Promise<OpenPdf> {
  signal.throwIfAborted();
  const port = new PdfWorker();
  const worker = PDFWorker.create({ port });
  const task = getDocument({
    data,
    worker,
    BinaryDataFactory: OwnFiles,
    useWorkerFetch: false,
    maxImageSize: MAX_PICTURE,
    enableXfa: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  const kill = () => {
    port.terminate();
    // Not waited for: it asks the worker, which is gone.
    void task.destroy().catch(() => undefined);
    worker.destroy();
  };
  signal.addEventListener('abort', kill, { once: true });
  // The worker's own file can't be fetched: nothing would ever answer.
  const noWorker = new Promise<never>((_, reject) => port.addEventListener('error', () => reject(new FileProblem('readerMissing')), { once: true }));
  noWorker.catch(() => undefined);
  let stuck = false;
  const step = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await untilAborted(atMost(Promise.race([work, noWorker]), STEP_MS), signal);
    } catch (e) {
      stuck ||= e instanceof FileProblem;
      throw e;
    }
  };
  const close = async () => {
    signal.removeEventListener('abort', kill);
    if (signal.aborted) return;
    // A worker that still answers is asked to finish, which also frees the fonts; one that doesn't is ended.
    if (!stuck) await atMost(task.destroy(), 2000).catch(() => undefined);
    kill();
  };
  let doc: PDFDocumentProxy;
  try {
    doc = await step(task.promise);
  } catch (e) {
    await close();
    signal.throwIfAborted();
    if (e instanceof FileProblem) throw e;
    throw new FileProblem((e as Error)?.name === 'PasswordException' ? 'pdfPassword' : 'unreadable');
  }
  return {
    pages: doc.numPages,
    async words(n) {
      const page = await step(doc.getPage(n));
      const { items } = await step(page.getTextContent());
      const [a, b, c, d, e, f] = page.getViewport({ scale: 1 }).transform as number[];
      const pieces = items.flatMap((item): (TextPiece & { turn: number })[] => {
        if (!('str' in item) || !item.str.trim()) return [];
        const [p, q, r, s, x, y] = item.transform as number[];
        // Where the text runs on the page as shown (y down), and how tall it is.
        const along = [a * p + c * q, b * p + d * q];
        const h = Math.hypot(a * r + c * s, b * r + d * s);
        return [{ text: item.str, x: a * x + c * y + e, y: b * x + d * y + f, width: item.width, h, turn: Math.round((Math.atan2(along[1], along[0]) * 180) / Math.PI) }];
      });
      page.cleanup();
      return wordsOf(level(pieces));
    },
    async draw(n, side) {
      const page = await step(doc.getPage(n));
      const plain = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(side / Math.min(plain.width, plain.height), (side * 2) / Math.max(plain.width, plain.height)) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await step(page.render({ canvas, viewport, background: '#ffffff' }).promise);
      page.cleanup();
      return canvas;
    },
    close,
  };
}

/** The page's own way up: the direction most of its text runs in. Text across it (a stamp, a watermark) is left out. */
function level(pieces: (TextPiece & { turn: number })[]): TextPiece[] {
  const counts = new Map<number, number>();
  const quarter = (t: number) => (((Math.round(t / 90) * 90) % 360) + 360) % 360;
  const straight = pieces.filter((p) => Math.abs(p.turn - Math.round(p.turn / 90) * 90) <= 5);
  for (const p of straight) counts.set(quarter(p.turn), (counts.get(quarter(p.turn)) ?? 0) + p.text.length);
  const main = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  return straight
    .filter((p) => quarter(p.turn) === main)
    .map(({ text, x, y, width, h }) => {
      const [u, v] = main === 90 ? [y, -x] : main === 180 ? [-x, -y] : main === 270 ? [-y, x] : [x, y];
      // From the foot of the letters to their middle.
      return { text, x: u, y: v - 0.35 * h, width, h };
    });
}
