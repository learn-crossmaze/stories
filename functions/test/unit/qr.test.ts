// The server's QR encoder (core/qr.ts), checked module by module against the web app's QR package (`qrcode`, the one
// the console's posters and ID cards draw with) for the same text, version and mask, and read back as it encodes.
import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';

import { makeQr } from '../../src/core/qr.js';

const TEXTS = [
  'A',
  'https://storiesforall.in',
  'https://storiesforall.in/account/sign-in?create=1&next=%2Fmembership%3Forg%3Dorg_1%26branch%3Dbr_1',
  'Kannada ಕನ್ನಡ and Hindi हिन्दी, as UTF-8 bytes',
  'x'.repeat(300),
  'y'.repeat(1200),
];

const theirs = (text: string, version: number, mask: number) =>
  QRCode.create([{ data: Buffer.from(text, 'utf8'), mode: 'byte' }], { errorCorrectionLevel: 'M', version, maskPattern: mask as QRCode.QRCodeMaskPattern });

describe('core/qr.ts', () => {
  for (const text of TEXTS) {
    it(`draws the same modules as the web's package for ${text.length} characters, with every mask`, () => {
      for (let mask = 0; mask < 8; mask++) {
        const ours = makeQr(text, { mask });
        const ref = theirs(text, ours.version, mask);
        expect(ours.size).toBe(ref.modules.size);
        expect(ours.version).toBe(ref.version);
        const flat = ours.modules.flatMap((row) => row.map((dark) => (dark ? 1 : 0)));
        expect(flat).toEqual([...ref.modules.data]);
      }
    });
  }

  it('picks the smallest version the text fits, and a size of 17 + 4 per version', () => {
    for (const text of TEXTS) {
      const qr = makeQr(text);
      expect(qr.version).toBe(QRCode.create([{ data: Buffer.from(text, 'utf8'), mode: 'byte' }], { errorCorrectionLevel: 'M' }).version);
      expect(qr.size).toBe(17 + 4 * qr.version);
    }
    expect(makeQr('A', { minVersion: 5 }).version).toBe(5);
  });

  it('refuses text too long for any version', () => {
    expect(() => makeQr('z'.repeat(3000))).toThrow();
  });
});
