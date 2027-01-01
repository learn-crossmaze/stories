// Making a photo of an invoice easier to read before OCR: even light, a level page, and no table lines (which OCR
// takes for letters). Works on plain arrays of grey values, no canvas here. Pure.

export interface Grey {
  data: Uint8Array;
  width: number;
  height: number;
}

/** RGBA pixels as grey. */
export function toGrey(rgba: Uint8ClampedArray, width: number, height: number): Grey {
  const data = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) data[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  return { data, width, height };
}

/** Paper made white whatever the light: each point against how bright the paper is around it (shadows, grey paper). */
export function evenLight({ data, width, height }: Grey, block = 32): Grey {
  const cols = Math.max(1, Math.ceil(width / block));
  const rows = Math.max(1, Math.ceil(height / block));
  const paper = new Float32Array(cols * rows);
  const sample: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      sample.length = 0;
      for (let y = r * block; y < Math.min(height, (r + 1) * block); y += 4) for (let x = c * block; x < Math.min(width, (c + 1) * block); x += 4) sample.push(data[y * width + x]);
      sample.sort((a, b) => a - b);
      paper[r * cols + c] = sample[Math.floor(sample.length * 0.8)] ?? 255;
    }
  }
  // A block that is mostly print takes its paper from its neighbours.
  const lit = paper.map((_, i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const near: number[] = [];
    for (let y = Math.max(0, r - 2); y <= Math.min(rows - 1, r + 2); y++) for (let x = Math.max(0, c - 2); x <= Math.min(cols - 1, c + 2); x++) near.push(paper[y * cols + x]);
    near.sort((a, b) => a - b);
    return Math.max(24, near[Math.floor(near.length * 0.6)]);
  });
  const out = new Uint8Array(data.length);
  for (let y = 0; y < height; y++) {
    const fy = Math.min(rows - 1, Math.max(0, (y + 0.5) / block - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(rows - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = Math.min(cols - 1, Math.max(0, (x + 0.5) / block - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(cols - 1, x0 + 1);
      const wx = fx - x0;
      const light = (lit[y0 * cols + x0] * (1 - wx) + lit[y0 * cols + x1] * wx) * (1 - wy) + (lit[y1 * cols + x0] * (1 - wx) + lit[y1 * cols + x1] * wx) * wy;
      // A little more contrast: what is nearly paper is paper, what is nearly ink is ink.
      const v = ((data[y * width + x] / light - 0.35) / 0.55) * 255;
      out[y * width + x] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return { data: out, width, height };
}

const DARK = 128;

/** How far the page leans, in degrees (up to 6 either way): the lean at which its lines of print are the sharpest. */
export function lean({ data, width, height }: Grey): number {
  const xs: number[] = [];
  const ys: number[] = [];
  const every = Math.max(1, Math.floor((width * height) / 1_500_000));
  for (let i = 0; i < data.length; i += every) {
    if (data[i] >= DARK) continue;
    xs.push(i % width);
    ys.push(Math.floor(i / width));
  }
  if (xs.length < 200) return 0;
  const thin = Math.max(1, Math.floor(xs.length / 60_000));
  const sharpness = (degrees: number) => {
    const slope = Math.tan((degrees * Math.PI) / 180);
    const pad = Math.ceil(Math.abs(slope) * width) + 1;
    const rows = new Float64Array(height + 2 * pad + 1);
    for (let i = 0; i < xs.length; i += thin) rows[Math.round(ys[i] - xs[i] * slope) + pad]++;
    let sum = 0;
    for (let r = 1; r < rows.length; r++) sum += (rows[r] - rows[r - 1]) ** 2;
    return sum;
  };
  let best = 0;
  let most = -1;
  const look = (from: number, to: number, step: number) => {
    for (let a = from; a <= to + 1e-9; a += step) {
      const s = sharpness(a);
      if (s > most) ((most = s), (best = a));
    }
  };
  look(-6, 6, 0.4);
  look(best - 0.35, best + 0.35, 0.07);
  return Math.abs(best) < 0.08 ? 0 : best;
}

/** White print on a dark band (many invoices' headings) turned the other way round, and a dark table under the page made white. */
export function withoutDarkBands({ data, width, height }: Grey, cell = 8): Grey {
  const cols = Math.floor(width / cell);
  const rows = Math.floor(height / cell);
  const dark = new Float32Array(cols * rows);
  // Sums of every cell above and to the left, so that a window's darkness is read off its four corners.
  const sums = new Float64Array((cols + 1) * (rows + 1));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let n = 0;
      for (let y = r * cell; y < (r + 1) * cell; y++) for (let x = c * cell; x < (c + 1) * cell; x++) if (data[y * width + x] < DARK) n++;
      dark[r * cols + c] = n / (cell * cell);
      sums[(r + 1) * (cols + 1) + c + 1] = dark[r * cols + c] + sums[r * (cols + 1) + c + 1] + sums[(r + 1) * (cols + 1) + c] - sums[r * (cols + 1) + c];
    }
  }
  // Wide and tall enough that neither a line of the table nor bold print fills it.
  const [across, up] = [10, 1];
  const inBand = (r: number, c: number) => {
    const [r0, r1, c0, c1] = [Math.max(0, r - up), Math.min(rows, r + up + 1), Math.max(0, c - across), Math.min(cols, c + across + 1)];
    const sum = sums[r1 * (cols + 1) + c1] - sums[r0 * (cols + 1) + c1] - sums[r1 * (cols + 1) + c0] + sums[r0 * (cols + 1) + c0];
    return sum > 0.62 * (r1 - r0) * (c1 - c0);
  };
  const out = data.slice();
  for (let r = 0; r < rows; r++) {
    const turn = new Uint8Array(cols);
    for (let c = 0; c < cols; c++) if (inBand(r, c)) turn[c] = 1;
    // On to where the band ends, past its last letters.
    for (const step of [1, -1]) {
      for (let c = step > 0 ? 0 : cols - 1, light = 9; c >= 0 && c < cols; c += step) {
        if (turn[c]) light = 0;
        else if (light < 4) {
          light = dark[r * cols + c] > 0.6 ? 0 : light + 1;
          if (!light) turn[c] = 1;
        }
      }
    }
    for (let c = 0; c < cols; c++) {
      // A light cell between two of the band is one of its letters.
      if (!turn[c] && !(turn[c - 1] && (turn[c + 1] || turn[c + 2]))) continue;
      turn[c] = 1;
      for (let y = r * cell; y < (r + 1) * cell; y++) for (let x = c * cell; x < (c + 1) * cell; x++) out[y * width + x] = 255 - data[y * width + x];
    }
  }
  return { data: out, width, height };
}

/** Takes out the lines of a table: dark runs far longer than any letter is wide or tall. Letters are left alone. */
export function withoutRules({ data, width, height }: Grey, across: number, down: number): Grey {
  const out = data.slice();
  const wipe = (from: number, count: number, step: number, side: number) => {
    for (let k = 0, i = from; k < count; k++, i += step) {
      out[i] = 255;
      if (i - side >= 0) out[i - side] = Math.max(out[i - side], 200);
      if (i + side < out.length) out[i + side] = Math.max(out[i + side], 200);
    }
  };
  const runs = (lines: number, length: number, step: number, stride: number, least: number) => {
    for (let l = 0; l < lines; l++) {
      let start = -1;
      let gap = 0;
      for (let k = 0; k <= length; k++) {
        const on = k < length && data[l * stride + k * step] < 165;
        if (on) {
          if (start < 0) start = k;
          gap = 0;
        } else if (start >= 0 && (++gap > 2 || k === length)) {
          const end = k - gap + 1;
          if (end - start >= least) wipe(l * stride + start * step, end - start, step, stride);
          start = -1;
          gap = 0;
        }
      }
    }
  };
  runs(height, width, 1, width, across);
  runs(width, height, width, 1, down);
  return { data: out, width, height };
}

/** The picture as a PGM file: what the OCR engine reads with no decoding to speak of. */
export function toPgm({ data, width, height }: Grey): Uint8Array {
  const head = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`);
  const out = new Uint8Array(head.length + data.length);
  out.set(head);
  out.set(data, head.length);
  return out;
}

/** A part of the picture, `times` as large (smoothly), with white around it. */
export function closeUp(g: Grey, box: { x: number; y: number; x2: number; y2: number }, times: number, margin = 24): Grey {
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const w = Math.max(1, Math.min(g.width, Math.ceil(box.x2)) - x0);
  const h = Math.max(1, Math.min(g.height, Math.ceil(box.y2)) - y0);
  const width = Math.round(w * times) + 2 * margin;
  const height = Math.round(h * times) + 2 * margin;
  const data = new Uint8Array(width * height).fill(255);
  const at = (x: number, y: number) => g.data[Math.min(g.height - 1, y0 + Math.min(h - 1, Math.max(0, y))) * g.width + Math.min(g.width - 1, x0 + Math.min(w - 1, Math.max(0, x)))];
  for (let y = 0; y < height - 2 * margin; y++) {
    const sy = (y + 0.5) / times - 0.5;
    const iy = Math.floor(sy);
    const wy = sy - iy;
    for (let x = 0; x < width - 2 * margin; x++) {
      const sx = (x + 0.5) / times - 0.5;
      const ix = Math.floor(sx);
      const wx = sx - ix;
      data[(y + margin) * width + x + margin] = (at(ix, iy) * (1 - wx) + at(ix + 1, iy) * wx) * (1 - wy) + (at(ix, iy + 1) * (1 - wx) + at(ix + 1, iy + 1) * wx) * wy;
    }
  }
  return { data, width, height };
}
