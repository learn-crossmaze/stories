// The words on a photo or a scanned page, by OCR in the browser (tesseract.js): its worker, its engine and its English
// data come from our own address with the app and are loaded only when a picture is chosen. The picture never leaves
// this device (docs/DECISIONS.md D182).
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
import english from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url';
import { createWorker, OEM, PSM, type Worker as Engine } from 'tesseract.js';

import { isbnsOn } from './layout';
import { linesOf, median } from './lines';
import { findIsbns } from './isbnText';
import type { Word } from './model';
import { closeUp, evenLight, type Grey, lean, toGrey, toPgm, withoutDarkBands, withoutRules } from './picture';
import { FileProblem } from './problems';

export interface PictureReader {
  /**
   * The words on a picture. When `enough` says they leave something to doubt, the picture is read a second time in
   * another way (`second`; null when not). `onProgress` gets 0 to 1.
   */
  read(source: CanvasImageSource, width: number, height: number, enough: (words: Word[]) => boolean, onProgress: (done: number) => void): Promise<{ first: Word[]; second: Word[] | null }>;
  close(): Promise<void>;
}

/** The shorter side a page is read at: about 300 dots to the inch on A4. */
const SIDE = 2400;
const MOST_PIXELS = 12_000_000;

/**
 * The engine asks for `{langPath}/eng.traineddata.gz`. The build gives our file a name of its own, so the engine's name
 * for it goes after a "?", which the web server passes over.
 */
const langPath = `${english}?as=`;
const ENGLISH_FILE = '/eng.traineddata.gz';

const pause = () => new Promise((r) => setTimeout(r, 0));

/** Rejects as soon as the person cancels, whatever is still running (its worker is stopped by whoever started it). */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Longest the engine may take to start once its files are here: past that it isn't going to. */
const START_MS = 60_000;

/** Starts the reader (about 7 MB the first time, kept by the browser after that). */
export async function startReader(signal: AbortSignal): Promise<PictureReader> {
  let report: (done: number) => void = () => undefined;
  let starting: Promise<Engine> | null = null;
  let engine: Engine;
  try {
    // Fetched here first, so that Cancel stops the download; the engine then takes both from the browser's cache.
    await Promise.all(
      [`${langPath}${ENGLISH_FILE}`, corePath].map(async (url) => {
        const res = await fetch(url, { signal });
        if (!res.ok) throw new Error(`${url}: ${res.status}`);
        await res.arrayBuffer();
      }),
    );
    starting = createWorker('eng', OEM.LSTM_ONLY, {
      langPath,
      workerPath,
      corePath,
      workerBlobURL: false,
      cacheMethod: 'none',
      logger: (m) => {
        if (m.status === 'recognizing text') report(m.progress);
      },
      errorHandler: () => undefined,
    });
    // A browser that won't run the engine leaves its start hanging: that is said, not waited for.
    engine = await untilAborted(Promise.race([starting, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('did not start')), START_MS))]), signal);
  } catch {
    void starting?.then((late) => late.terminate()).catch(() => undefined);
    signal.throwIfAborted();
    throw new FileProblem('readerMissing');
  }
  const words = async (g: Grey, mode: PSM, only: string): Promise<Word[]> => {
    await engine.setParameters({ tessedit_pageseg_mode: mode, tessedit_char_whitelist: only, user_defined_dpi: '300' });
    const { data } = await untilAborted(engine.recognize(toPgm(g) as unknown as Blob, {}, { text: false, blocks: true }), signal);
    const out: Word[] = [];
    for (const block of data.blocks ?? []) {
      for (const line of block.paragraphs.flatMap((p) => p.lines)) {
        const tall = median(line.words.map((w) => w.bbox.y1 - w.bbox.y0));
        const { x0, y0, x1, y1 } = line.baseline;
        for (const w of line.words) {
          if (!w.text.trim()) continue;
          const middle = (w.bbox.x0 + w.bbox.x1) / 2;
          // The middle of a word by its line's foot: "copy" and "1,250" stand level though their boxes don't.
          const foot = x1 > x0 ? y0 + ((y1 - y0) * (middle - x0)) / (x1 - x0) : w.bbox.y1;
          const own = (w.bbox.y0 + w.bbox.y1) / 2;
          const y = Math.abs(foot - tall / 2 - own) < 0.45 * tall ? foot - tall / 2 : own;
          out.push({ text: w.text, x: w.bbox.x0, x2: w.bbox.x1, y, h: tall, sure: w.confidence });
        }
      }
    }
    return out;
  };

  return {
    async read(source, width, height, enough, onProgress) {
      let page = await prepare(source, width, height, 0);
      report = (p) => onProgress(p * 0.5);
      let found = await words(page, PSM.SINGLE_BLOCK, '');
      // Hardly a word it is sure of: the photo was probably taken sideways. Each way up is tried.
      if (!upright(found)) {
        for (const turn of [90, 270, 180]) {
          signal.throwIfAborted();
          const turned = await prepare(source, width, height, turn);
          const again = await words(turned, PSM.SINGLE_BLOCK, '');
          if (score(again) > score(found)) ((found = again), (page = turned));
          if (upright(found)) break;
        }
      }
      signal.throwIfAborted();
      report = () => undefined;
      await secondLook(found, page, words, signal);
      onProgress(0.55);
      let second: Word[] | null = null;
      if (!enough(found)) {
        // As scattered words, not lines of one block: slower to come right on some layouts, better on others.
        report = (p) => onProgress(0.55 + p * 0.4);
        second = await words(page, PSM.SPARSE_TEXT, '');
        report = () => undefined;
        await secondLook(second, page, words, signal);
      }
      onProgress(1);
      return { first: found, second };
    },
    close: async () => void (await engine.terminate().catch(() => undefined)),
  };
}

/** Words of three letters or digits and more it is sure of. */
const score = (words: Word[]) => words.filter((w) => (w.sure ?? 0) > 75 && /[a-z0-9]{3}/i.test(w.text)).length;
const upright = (words: Word[]) => score(words) >= 12 && score(words) > words.length * 0.2;

/** The picture at reading size: turned the right way up, level, evenly lit, without the table's lines. */
async function prepare(source: CanvasImageSource, width: number, height: number, turn: number): Promise<Grey> {
  const side = turn % 180 ? [height, width] : [width, height];
  const draw = (scale: number, degrees: number): Grey => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(side[0] * scale));
    canvas.height = Math.max(1, Math.round(side[1] * scale));
    const g = canvas.getContext('2d', { willReadFrequently: true });
    if (!g) throw new FileProblem('tooManyPixels');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.imageSmoothingQuality = 'high';
    g.translate(canvas.width / 2, canvas.height / 2);
    g.rotate(((turn - degrees) * Math.PI) / 180);
    g.drawImage(source, (-width * scale) / 2, (-height * scale) / 2, width * scale, height * scale);
    const pixels = g.getImageData(0, 0, canvas.width, canvas.height);
    const grey = toGrey(pixels.data, canvas.width, canvas.height);
    // Frees its memory at once (phones keep little for canvases).
    canvas.width = canvas.height = 0;
    return grey;
  };
  const small = evenLight(draw(Math.min(1, 1100 / Math.min(...side)), 0), 16);
  const degrees = lean(small);
  await pause();
  const scale = Math.min(2.5, SIDE / Math.min(...side), Math.sqrt(MOST_PIXELS / (width * height)));
  const page = evenLight(draw(scale, degrees));
  await pause();
  const clean = withoutRules(withoutDarkBands(page), 90, 75);
  await pause();
  return clean;
}

/**
 * A number that looks like an ISBN but fails its check digit is looked at once more, on its own and larger. A reading
 * that passes the check digit is taken, and marked to be checked; one that doesn't stays "could not be read".
 */
async function secondLook(found: Word[], page: Grey, words: (g: Grey, mode: PSM, only: string) => Promise<Word[]>, signal: AbortSignal) {
  for (const p of isbnsOn(linesOf(found), true)) {
    if (p.isbn) continue;
    signal.throwIfAborted();
    const h = Math.max(...p.words.map((w) => w.h));
    const box = {
      x: Math.min(...p.words.map((w) => w.x)) - h * 0.4,
      x2: Math.max(...p.words.map((w) => w.x2)) + h * 0.4,
      y: Math.min(...p.words.map((w) => w.y)) - h * 0.85,
      y2: Math.max(...p.words.map((w) => w.y)) + h * 0.85,
    };
    for (const times of [2, 1.5, 3]) {
      const text = (await words(closeUp(page, box, times), PSM.SINGLE_LINE, '0123456789-X')).map((w) => w.text).join('');
      const [hit] = findIsbns(text, { labelled: true });
      if (!hit?.isbn) continue;
      const [first, ...rest] = p.words;
      // The words around it ("ISBN:") stay as they were.
      first.text = first.text.includes(p.raw) ? first.text.replace(p.raw, hit.isbn) : hit.isbn;
      first.x2 = Math.max(...p.words.map((w) => w.x2));
      first.again = true;
      for (const w of rest) w.text = '';
      break;
    }
  }
  for (let i = found.length - 1; i >= 0; i--) if (!found[i].text) found.splice(i, 1);
}
