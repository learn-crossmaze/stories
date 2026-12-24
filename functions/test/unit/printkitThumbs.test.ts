// The print & brand kit's previews and file addresses (printkit/thumbs.ts, printkit/passes.ts; docs/PRINT_KIT.md §3–4).
// A preview is drawn inside `api`, beside other calls: a picture too large to decode safely is refused from its header
// before anything is decoded. A kit file's download tokens are taken away, so no address opens it without a pass.
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';

import { dropTokens } from '../../src/printkit/passes.js';
import { CannotDraw, drawThumb, imageSize, MAX_THUMB_PIXELS, THUMB_SIDE } from '../../src/printkit/thumbs.js';

/** The start of a PNG: its signature and header chunk saying its size (no picture data after it). */
function pngHeader(width: number, height: number) {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'latin1');
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  ihdr.set([8, 6, 0, 0, 0], 16);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr]);
}

/** The start of a JPEG: an APP0 segment, then a baseline frame header saying its size. */
function jpegHeader(width: number, height: number) {
  const app0 = Buffer.concat([Buffer.from([0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0', 'latin1'), Buffer.alloc(9)]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(9)]);
}

describe('printkit/thumbs.ts', () => {
  it('reads a PNG’s and a JPEG’s size from its header', () => {
    expect(imageSize(pngHeader(1200, 800), 'image/png')).toEqual({ width: 1200, height: 800 });
    expect(imageSize(jpegHeader(7016, 9933), 'image/jpeg')).toEqual({ width: 7016, height: 9933 });
    expect(imageSize(Buffer.from('not a picture at all, just words'), 'image/png')).toBeNull();
    expect(imageSize(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]), 'image/jpeg')).toBeNull();
  });

  it('refuses a picture too large to decode, before decoding it', async () => {
    // An A1 poster at 300 dpi: about 70 million pixels, 280 MB once decoded.
    await expect(drawThumb(jpegHeader(7016, 9933), 'image/jpeg')).rejects.toBeInstanceOf(CannotDraw);
    await expect(drawThumb(pngHeader(10_000, 10_000), 'image/png')).rejects.toBeInstanceOf(CannotDraw);
    const side = Math.floor(Math.sqrt(MAX_THUMB_PIXELS)) + 1;
    await expect(drawThumb(pngHeader(side, side), 'image/png')).rejects.toBeInstanceOf(CannotDraw);
    // One whose size can't be read is not decoded either.
    await expect(drawThumb(Buffer.alloc(64, 3), 'image/png')).rejects.toBeInstanceOf(CannotDraw);
  });

  it('draws a picture within the cap, at most THUMB_SIDE pixels a side; one at a time', async () => {
    const canvas = createCanvas(1600, 900);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0a7c7c';
    ctx.fillRect(0, 0, 1600, 900);
    const png = await canvas.encode('png');
    const [a, b] = await Promise.all([drawThumb(png, 'image/png'), drawThumb(png, 'image/png')]);
    expect(a).toMatchObject({ width: THUMB_SIDE, height: 360 });
    expect(b.width).toBe(THUMB_SIDE);
    expect(a.bytes.subarray(8, 12).toString()).toBe('WEBP');
  });
});

describe('printkit/passes.ts', () => {
  it('takes away every download token of a file', async () => {
    const sent: unknown[] = [];
    await dropTokens({ setMetadata: (m: unknown) => (sent.push(m), Promise.resolve([{}])) } as never);
    expect(sent).toEqual([{ metadata: { firebaseStorageDownloadTokens: null } }]);
  });
});
