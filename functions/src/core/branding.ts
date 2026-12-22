import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { bucket, IMAGE_TYPES } from './storage.js';

/**
 * An organization's own look (`orgs/{o}.branding`, Master control → Branding, set by its Owners): its logo, brand
 * colour and short name. The console's menu and accent, the member area's header, ID cards and the letterhead of
 * payslips and letters show it; without it they show StoryMaze's own. In the core because those live in several modules.
 */
export interface Branding {
  /** A few words where the full name doesn't fit: the console's menu, ID cards, the member area's header. */
  shortName: string | null;
  /** '#rrggbb': the console's accent (unless someone chose their own), ID cards' band, the letterhead's rule. */
  color: string | null;
  /** The logo's public download URL and its Storage path (`branding/{orgId}/…`); null: no logo. */
  logoUrl: string | null;
  logoPath: string | null;
}

/** What browsers get: never the Storage path. */
export type PublicBranding = Pick<Branding, 'shortName' | 'color' | 'logoUrl'>;

export const NO_BRANDING: Branding = { shortName: null, color: null, logoUrl: null, logoPath: null };

export const brandColor = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^#[0-9a-f]{6}$/, 'must be a colour like #1f6f8b');
export const brandShortName = z.string().trim().max(24, 'is too long (24 characters at most)');

/** Logos are PNG or JPEG: the PDF letterhead (pdf-lib) can draw only those. */
export const LOGO_TYPES = IMAGE_TYPES.filter((t) => t.ext === 'png' || t.ext === 'jpg');
/** Largest logo accepted; the console shrinks a picked image to 512 pixels before sending. */
export const MAX_LOGO_BYTES = 500_000;

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The branding stored on an organization, each part checked again (anything unexpected reads as not set). */
export function brandingOf(org: DocumentSnapshot | undefined): Branding {
  const b = org?.get('branding') as Record<string, unknown> | undefined;
  if (!b || typeof b !== 'object') return NO_BRANDING;
  const color = brandColor.safeParse(b.color);
  return {
    shortName: text(b.shortName),
    color: color.success ? color.data : null,
    logoUrl: text(b.logoUrl),
    logoPath: text(b.logoPath),
  };
}

export const publicBranding = ({ shortName, color, logoUrl }: Branding): PublicBranding => ({ shortName, color, logoUrl });

/** A letterhead's logo: its bytes and kind, ready for a PDF. */
export interface LetterheadLogo {
  bytes: Uint8Array;
  kind: 'png' | 'jpg';
}

/**
 * The logo's bytes for a PDF, or null when there is none or it can't be read: a payslip or letter is never refused
 * for want of a logo, it goes out with the name alone.
 */
export async function logoForPdf(branding: Branding): Promise<LetterheadLogo | null> {
  if (!branding.logoPath) return null;
  try {
    const [bytes] = await bucket().file(branding.logoPath).download();
    const kind = LOGO_TYPES.find((t) => t.matches(bytes));
    if (!kind) return null;
    return { bytes: new Uint8Array(bytes), kind: kind.ext === 'png' ? 'png' : 'jpg' };
  } catch (e) {
    logger.warn(`branding: the logo ${branding.logoPath} could not be read; the PDF goes without it`, { error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}
