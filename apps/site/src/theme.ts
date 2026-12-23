// The site's two looks (site.css): "candy" (the default, "Aurora night": a night sky over the page heads, calm paper
// for reading) and "library" (Reading room: warm paper only). The head script applies the choice before the first
// paint; this wires the footer switch. The member area (/account, same site) reads the same saved choice and names.
export const THEMES = ['candy', 'library'] as const;
export type Theme = (typeof THEMES)[number];
export const THEME_KEY = 'stories.siteTheme';

export const currentTheme = (): Theme => (document.documentElement.dataset.theme === 'library' ? 'library' : 'candy');

export function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  syncBarColour(theme);
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Private windows: the choice lasts for this page only.
  }
  syncSwitches();
}

export function syncSwitches(root: ParentNode = document) {
  root.querySelectorAll<HTMLButtonElement>('[data-set-theme]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.setTheme === currentTheme())));
}

export function wireThemeSwitch(root: ParentNode = document) {
  root.querySelectorAll<HTMLButtonElement>('[data-set-theme]').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.setTheme as Theme)));
  syncSwitches(root);
}

/** Only a plain six-digit hex colour is ever written into the page's styles. */
const HEX = /^#[0-9a-f]{6}$/i;

/** The browser bar's colour for each look: the night sky, or the Reading room's paper (site.css --paper-warm). */
const BAR_COLOUR: Record<Theme, string> = { candy: '#0b1030', library: '#fbf7ef' };

/** Colours the phone's browser bar to match the look (the head tag's value is the default look's); dark mode keeps
 *  the night, as its paper is dark too. */
export function syncBarColour(theme: Theme = currentTheme()) {
  const dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? BAR_COLOUR.candy : BAR_COLOUR[theme]);
}

// ------------------------------------------------------------------ brand shades for older browsers
// site.css works the shades out with relative colours (oklch(from var(--brand) …)). Browsers without them (Chrome
// before 119, Safari before 16.4) fall back to colour-mix values, which lose AA contrast for a light brand such as a
// yellow. For those, the same shades are worked out here and handed to the fallback (--brand-fb-*).

type Rgb = [number, number, number];
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

const hexToRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;
const rgbToHex = (rgb: Rgb) =>
  `#${rgb
    .map((c) =>
      Math.round(Math.min(1, Math.max(0, c)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

/** sRGB (0–1) → OKLCH [l, c, h in degrees] (Björn Ottosson's OKLab). */
function toOklch([r, g, b]: Rgb): Rgb {
  const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}

/** OKLCH → sRGB (0–1), unclamped: a value outside 0–1 means the colour is outside sRGB. */
function fromOklch([L, C, H]: Rgb): Rgb {
  const A = C * Math.cos((H * Math.PI) / 180);
  const B = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(toGamma) as Rgb;
}

/** The colour at this lightness and hue with as much of the chroma as sRGB can show. */
function inGamut(L: number, C: number, H: number): Rgb {
  const fits = (c: number) => fromOklch([L, c, H]).every((v) => v >= -0.0005 && v <= 1.0005);
  if (fits(C)) return fromOklch([L, C, H]);
  let [lo, hi] = [0, C];
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return fromOklch([L, lo, H]);
}

const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map((c) => toLinear(Math.min(1, Math.max(0, c))));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG contrast between two hex colours. */
export function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(hexToRgb(a)), luminance(hexToRgb(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const contrastWithWhite = (hex: string) => contrast(hex, '#ffffff');

/** A shade at most this light (as site.css's min(l, …)), darkened further until white text on it reads at AA. */
function darkShade([l, c, h]: Rgb, maxL: number, turn = 0) {
  let L = Math.min(l, maxL);
  let hex = rgbToHex(inGamut(L, c, (h + turn + 360) % 360));
  while (contrastWithWhite(hex) < 4.5 && L > 0.05) {
    L -= 0.01;
    hex = rgbToHex(inGamut(L, c, (h + turn + 360) % 360));
  }
  return hex;
}

/** The shades site.css derives from the brand colour, for browsers that can't derive them. */
export function brandShades(colour: string) {
  const lch = toOklch(hexToRgb(colour));
  return {
    ink: darkShade(lch, 0.45),
    btn: darkShade(lch, 0.5),
    btn2: darkShade(lch, 0.46, -40),
    light: rgbToHex(inGamut(0.84, Math.min(lch[1], 0.13), lch[2])),
  };
}

const relativeColours = () => typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('color', 'oklch(from red l c h)');

/**
 * The organization's colour drives every accent of the site (site.css derives the lighter, darker and companion
 * shades from --brand). Pages that know the organization (feedback, offer, referral) call this with its colour;
 * anything that isn't a plain hex colour is ignored and the default stays.
 */
export function applyBrandColour(colour: string | null | undefined, root: HTMLElement = document.documentElement, derives = relativeColours()) {
  if (!colour || !HEX.test(colour)) return false;
  root.style.setProperty('--brand', colour);
  if (!derives) {
    const shades = brandShades(colour);
    root.style.setProperty('--brand-fb-ink', shades.ink);
    root.style.setProperty('--brand-fb-btn', shades.btn);
    root.style.setProperty('--brand-fb-btn-2', shades.btn2);
    root.style.setProperty('--brand-fb-light', shades.light);
  }
  return true;
}
