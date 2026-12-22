import { beforeEach, describe, expect, it } from 'vitest';

import { applyBrandColour, brandShades, contrast, currentTheme, setTheme, THEME_KEY, wireThemeSwitch } from '../theme';

beforeEach(() => {
  localStorage.clear();
  document.documentElement.dataset.theme = 'candy';
  document.head.innerHTML = '<meta name="theme-color" content="#0b1030" />';
  document.body.innerHTML = '<button data-set-theme="candy">Night sky</button><button data-set-theme="library">Reading room</button>';
});

describe('website look', () => {
  it('switches between Night sky and Reading room, remembers it and marks the pressed button', () => {
    wireThemeSwitch();
    const [candy, library] = [...document.querySelectorAll<HTMLButtonElement>('[data-set-theme]')];
    expect(candy.getAttribute('aria-pressed')).toBe('true');
    library.click();
    expect(currentTheme()).toBe('library');
    expect(document.documentElement.dataset.theme).toBe('library');
    expect(localStorage.getItem(THEME_KEY)).toBe('library');
    expect(library.getAttribute('aria-pressed')).toBe('true');
    expect(candy.getAttribute('aria-pressed')).toBe('false');
    setTheme('candy');
    expect(currentTheme()).toBe('candy');
  });

  it("colours the phone's browser bar to match the look", () => {
    const bar = () => document.querySelector('meta[name="theme-color"]')!.getAttribute('content');
    setTheme('library');
    expect(bar()).toBe('#fbf7ef');
    setTheme('candy');
    expect(bar()).toBe('#0b1030');
  });
});

describe('brand colour', () => {
  it('sets the colour every accent is derived from, and ignores anything that is not a colour', () => {
    const root = document.createElement('div');
    expect(applyBrandColour('#0F766E', root)).toBe(true);
    expect(root.style.getPropertyValue('--brand')).toBe('#0F766E');
    expect(applyBrandColour('red; background: url(x)', root)).toBe(false);
    expect(applyBrandColour('', root)).toBe(false);
    expect(applyBrandColour(null, root)).toBe(false);
    expect(root.style.getPropertyValue('--brand')).toBe('#0F766E');
  });
});

describe('brand shades for browsers without relative colours', () => {
  it('keeps white text on buttons and brand text on paper at AA, even for a light brand', () => {
    for (const colour of ['#f5c400', '#ffffff', '#7dd3fc', '#a3127a', '#0f766e', '#000000']) {
      const shades = brandShades(colour);
      expect(contrast(shades.ink, '#ffffff'), `${colour} ink`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(shades.ink, '#f8f6f1'), `${colour} ink on paper`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(shades.btn, '#ffffff'), `${colour} button`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(shades.btn2, '#ffffff'), `${colour} button end`).toBeGreaterThanOrEqual(4.5);
      // The light shade is for text on the night.
      expect(contrast(shades.light, '#0b1030'), `${colour} light on night`).toBeGreaterThanOrEqual(7);
    }
  });

  it('keeps the hue: a yellow stays a (dark) yellow, not grey', () => {
    const { ink } = brandShades('#f5c400');
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(ink.slice(i, i + 2), 16));
    expect(r).toBeGreaterThan(b + 40);
    expect(g).toBeGreaterThan(b + 20);
  });

  it('sets the worked-out shades only where the browser cannot derive them', () => {
    const old = document.createElement('div');
    applyBrandColour('#f5c400', old, false);
    expect(old.style.getPropertyValue('--brand-fb-ink')).toBe(brandShades('#f5c400').ink);
    expect(old.style.getPropertyValue('--brand-fb-btn')).toBe(brandShades('#f5c400').btn);
    const modern = document.createElement('div');
    applyBrandColour('#f5c400', modern, true);
    expect(modern.style.getPropertyValue('--brand')).toBe('#f5c400');
    expect(modern.style.getPropertyValue('--brand-fb-ink')).toBe('');
  });
});
