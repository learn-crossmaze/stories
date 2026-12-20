// An organization's brand colour (Master control → Branding) made into the console's accent tokens, readable in light
// and dark: as in LITMUS (apps/web/src/theme.ts), a colour is never used as it comes when text on it, or it as text,
// would be hard to read. No DOM here, so it can be tested on its own.

type Rgb = [number, number, number];

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

export const isBrandColor = (v: string | null | undefined): v is string => !!v && HEX.test(v);

function rgb(hex: string): Rgb {
  const m = HEX.exec(hex);
  if (!m) throw new Error(`not a colour: ${hex}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

const hex = (c: Rgb) =>
  `#${c
    .map((v) =>
      Math.round(Math.min(255, Math.max(0, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

/** `a` moved towards `b` by `t` (0: a, 1: b). */
export const mix = (a: string, b: string, t: number) => {
  const x = rgb(a);
  const y = rgb(b);
  return hex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * t) as Rgb);
};

/** WCAG relative luminance. */
export function luminance(color: string): number {
  const [r, g, b] = rgb(color).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The colour, moved towards `towards` only as far as it takes to reach `ratio` against `against`. */
function untilReadable(color: string, against: string, towards: string, ratio: number): string {
  for (let t = 0; t <= 1; t += 0.05) {
    const c = mix(color, towards, t);
    if (contrast(c, against) >= ratio) return c;
  }
  return towards;
}

/** Text that reads on `color`: white or near-black, whichever stands out more. */
export const textOn = (color: string) => (contrast(color, '#ffffff') >= contrast(color, '#1e2a2f') ? '#ffffff' : '#1e2a2f');

export interface AccentTokens {
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
}

/** The page backgrounds the accent is read against (styles.css `--surface`). */
const SURFACE = { light: '#fbf7f0', dark: '#12181b' };

/**
 * The console's accent tokens from a brand colour: in light, darkened as far as links and buttons need to be read on
 * the page (4.5:1); in dark, lightened the same way, with dark text on it; the soft container a tint of it.
 */
export function brandTokens(color: string, scheme: 'light' | 'dark'): AccentTokens {
  const c = color.toLowerCase();
  if (scheme === 'light') {
    const primary = untilReadable(c, SURFACE.light, '#000000', 4.5);
    const primaryContainer = mix(c, '#ffffff', 0.85);
    return { primary, onPrimary: textOn(primary), primaryContainer, onPrimaryContainer: untilReadable(mix(c, '#000000', 0.5), primaryContainer, '#000000', 7) };
  }
  const primary = untilReadable(c, SURFACE.dark, '#ffffff', 6);
  const primaryContainer = untilReadable(mix(c, SURFACE.dark, 0.6), '#ffffff', SURFACE.dark, 4.5);
  return { primary, onPrimary: textOn(primary), primaryContainer, onPrimaryContainer: untilReadable(mix(c, '#ffffff', 0.85), primaryContainer, '#ffffff', 7) };
}
