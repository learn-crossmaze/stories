import { describe, expect, it } from 'vitest';

import { brandTokens, contrast, isBrandColor, textOn } from '../shared/brandColor';

// An organization's brand colour becomes the console's accent (Master Control → Branding): whatever colour is
// chosen, buttons, links and the soft highlight stay readable in light and dark.
const PAGE = { light: '#fbf7f0', dark: '#12181b' };
const SAMPLES = ['#b4502b', '#1f6f8b', '#ffeb3b', '#f5f5f5', '#111111', '#00ff00', '#8e3a8a', '#ff0000'];

describe('brand colour', () => {
  it('accepts only #rrggbb colour codes', () => {
    expect(isBrandColor('#1f6f8b')).toBe(true);
    expect(isBrandColor('#1F6F8B')).toBe(true);
    for (const bad of ['1f6f8b', '#fff', 'red', '#1f6f8bff', '', null, undefined]) expect(isBrandColor(bad)).toBe(false);
  });

  it('puts white or dark text on a colour, whichever reads better', () => {
    expect(textOn('#111111')).toBe('#ffffff');
    expect(textOn('#ffeb3b')).toBe('#1e2a2f');
    expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 0);
  });

  it.each(SAMPLES)('keeps %s readable in light and dark', (color) => {
    for (const scheme of ['light', 'dark'] as const) {
      const tk = brandTokens(color, scheme);
      expect(contrast(tk.primary, PAGE[scheme])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tk.onPrimary, tk.primary)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tk.onPrimaryContainer, tk.primaryContainer)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('leaves a colour that already reads well as it is', () => {
    expect(brandTokens('#1f6f8b', 'light').primary).toBe('#1f6f8b');
  });
});
