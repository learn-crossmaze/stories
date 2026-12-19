import { type PDFDocument, type PDFImage, rgb, type RGB } from 'pdf-lib';

import { type Branding, type LetterheadLogo, logoForPdf } from './branding.js';

/** The organization's look on its payslips, letters and purchase orders: its logo and brand colour, when it has set them. */
export interface LetterheadBrand {
  logo: LetterheadLogo | null;
  color: string | null;
}

export const NO_LETTERHEAD_BRAND: LetterheadBrand = { logo: null, color: null };

/** The letterhead's look from the organization's branding (Master control → Branding; read with brandingOf). */
export async function letterheadBrand(branding: Branding): Promise<LetterheadBrand> {
  return { logo: await logoForPdf(branding), color: branding.color };
}

/** The tallest and widest a logo is drawn, in points: about the height of the name and the line under it. */
const LOGO_HEIGHT = 40;
const LOGO_WIDTH = 120;

export interface PlacedLogo {
  image: PDFImage;
  width: number;
  height: number;
}

/**
 * The logo embedded in the PDF and scaled to fit the letterhead, or null when there is none. A logo pdf-lib can't
 * read leaves the document as it was before logos: the name alone.
 */
export async function embedLogo(pdf: PDFDocument, logo: LetterheadLogo | null): Promise<PlacedLogo | null> {
  if (!logo) return null;
  try {
    const image = logo.kind === 'png' ? await pdf.embedPng(logo.bytes) : await pdf.embedJpg(logo.bytes);
    const scale = Math.min(LOGO_HEIGHT / image.height, LOGO_WIDTH / image.width);
    return { image, width: image.width * scale, height: image.height * scale };
  } catch {
    return null;
  }
}

/** '#rrggbb' as a pdf-lib colour, or the fallback when none is set. */
export function brandRgb(color: string | null, fallback: RGB): RGB {
  const m = color ? /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color) : null;
  if (!m) return fallback;
  return rgb(parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255);
}
