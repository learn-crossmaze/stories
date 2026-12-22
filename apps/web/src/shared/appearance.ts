import { useEffect, useState } from 'react';

import { brandTokens, isBrandColor } from './brandColor';

/**
 * Personal appearance settings (each person, remembered in this browser).
 * Applied as data-* attributes on <html>; styles.css maps them to tokens.
 * index.html applies the saved choice before the first paint (no flash) with the same rules. The organization's
 * colour needs brandColor.ts to be made readable, so it follows when main.tsx applies everything, from the colour
 * remembered on this device, before the app draws anything.
 *
 * The accent starts as the organization's own colour ('org': Master control → Branding; StoryMaze's terracotta when it
 * has none). A colour someone picks here wins over it, for them, on this device (docs/DECISIONS.md D30).
 */
export interface Appearance {
  theme: 'system' | 'light' | 'dark';
  accent: Accent;
  textSize: 'default' | 'large' | 'larger';
  density: 'comfortable' | 'compact';
  corners: 'rounded' | 'square';
  contrast: 'default' | 'more';
  motion: 'system' | 'reduce';
}

export const ACCENTS = {
  terracotta: { label: 'Terracotta', light: '#b4502b', dark: '#f0b49a' },
  teal: { label: 'Teal', light: '#0f766e', dark: '#5eead4' },
  indigo: { label: 'Indigo', light: '#4338ca', dark: '#a5b4fc' },
  forest: { label: 'Forest', light: '#2e7d32', dark: '#a5d6a7' },
  plum: { label: 'Plum', light: '#8e3a8a', dark: '#e8a6e0' },
  slate: { label: 'Slate', light: '#475569', dark: '#cbd5e1' },
} as const;
/** 'org': the colour of the organization being worked in. */
export type Accent = 'org' | keyof typeof ACCENTS;

export const DEFAULT_APPEARANCE: Appearance = {
  theme: 'system',
  accent: 'org',
  textSize: 'default',
  density: 'comfortable',
  corners: 'rounded',
  contrast: 'default',
  motion: 'system',
};

const KEY = 'stories.appearance';
/** Saved settings carry this from when 'org' became the default: before it, a saved 'terracotta' was the default, not a choice. */
const VERSION = 2;
/** The last organization colour shown on this device, so the next visit starts in it (shared/appearance.ts `setOrgColor`). */
const ORG_COLOR_KEY = 'stories.orgColor';
const isAccent = (v: unknown): v is Accent => v === 'org' || (typeof v === 'string' && v in ACCENTS);
const TEXT_SCALE: Record<Appearance['textSize'], string> = {
  default: '1',
  large: '1.125',
  larger: '1.25',
};
const darkQuery = () => (typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null);

export function loadAppearance(): Appearance {
  try {
    const { v, ...saved } = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Appearance> & { v?: number };
    // Saved before the organization's colour was the default: terracotta was then the default, not a choice.
    if (v !== VERSION && saved.accent === 'terracotta') delete saved.accent;
    const merged = { ...DEFAULT_APPEARANCE, ...saved };
    return isAccent(merged.accent) ? merged : { ...merged, accent: DEFAULT_APPEARANCE.accent };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

function save(a: Appearance) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...a, v: VERSION }));
  } catch {
    /* storage unavailable: the choice lasts for this visit only */
  }
}

let orgColor: string | null | undefined;

/** The organization colour in use: the one set this visit, else the one remembered on this device. */
function currentOrgColor(): string | null {
  if (orgColor === undefined) {
    try {
      const saved = localStorage.getItem(ORG_COLOR_KEY);
      orgColor = isBrandColor(saved) ? saved : null;
    } catch {
      orgColor = null;
    }
  }
  return orgColor;
}

const ACCENT_VARS = ['--primary', '--on-primary', '--primary-container', '--on-primary-container'] as const;

export function applyAppearance(a: Appearance, root: HTMLElement = document.documentElement) {
  const scheme = a.theme === 'system' ? (darkQuery()?.matches ? 'dark' : 'light') : a.theme;
  root.dataset.scheme = scheme;
  root.dataset.accent = a.accent;
  root.dataset.density = a.density;
  root.dataset.corners = a.corners;
  root.dataset.contrast = a.contrast;
  root.dataset.motion = a.motion;
  root.style.setProperty('--ui-scale', TEXT_SCALE[a.textSize]);
  // The organization's colour is set on the element itself (it isn't one styles.css knows); any other accent comes
  // from styles.css, so the organization's must go, or it would win.
  const brand = a.accent === 'org' ? currentOrgColor() : null;
  const tokens = brand ? brandTokens(brand, scheme) : null;
  if (tokens) {
    const values = [tokens.primary, tokens.onPrimary, tokens.primaryContainer, tokens.onPrimaryContainer];
    ACCENT_VARS.forEach((name, i) => root.style.setProperty(name, values[i]));
  } else ACCENT_VARS.forEach((name) => root.style.removeProperty(name));
  const themeColor = tokens?.primary ?? ACCENTS[a.accent === 'org' ? 'terracotta' : a.accent][scheme];
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColor);
}

/**
 * The colour of the organization now being worked in (null: it has none, or none is open), from the console's shell
 * once its organizations are in (never while they load, which would forget the remembered one). Remembered on this
 * device so the next visit opens in it; shown unless the person picked an accent of their own.
 */
export function setOrgColor(color: string | null) {
  const next = isBrandColor(color) ? color.toLowerCase() : null;
  if (next === currentOrgColor()) return;
  orgColor = next;
  try {
    if (next) localStorage.setItem(ORG_COLOR_KEY, next);
    else localStorage.removeItem(ORG_COLOR_KEY);
  } catch {
    /* storage unavailable: this visit only */
  }
  applyAppearance(loadAppearance());
}

/**
 * Keeps the 'org' accent on the colour of the organization open in the console's shell. `known` is false while its
 * organizations are on their way (or could not be read): nothing is open yet, and forgetting the colour remembered on
 * this device would show StoryMaze's own until the organization arrives.
 */
export function useOrgColor(color: string | null, known: boolean) {
  useEffect(() => {
    if (known) setOrgColor(color);
  }, [known, color]);
}

/** The organization colour the 'org' accent shows now (for the Appearance page's swatch). */
export const orgAccentColor = () => currentOrgColor();

/** Current settings plus a setter that saves and applies them (main.tsx follows the system theme). */
export function useAppearance() {
  const [appearance, setAppearance] = useState(loadAppearance);
  useEffect(() => applyAppearance(appearance), [appearance]);
  const update = (next: Appearance) => {
    save(next);
    setAppearance(next);
  };
  return [appearance, update] as const;
}
