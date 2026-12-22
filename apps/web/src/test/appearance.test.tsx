import { render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { applyAppearance, DEFAULT_APPEARANCE, loadAppearance, setOrgColor, useOrgColor } from '../shared/appearance';
import { AppearanceSettings } from '../shared/AppearanceSettings';

const root = document.documentElement;

describe('appearance settings', () => {
  afterEach(() => {
    setOrgColor(null);
    localStorage.clear();
    applyAppearance(DEFAULT_APPEARANCE);
  });

  it('applies choices straight away and remembers them', async () => {
    render(<AppearanceSettings />);
    await userEvent.click(screen.getByLabelText('Dark'));
    await userEvent.click(screen.getByLabelText('Teal'));
    await userEvent.click(screen.getByLabelText(/^Compact/));
    await userEvent.click(screen.getByLabelText('Larger'));
    expect(root.dataset.scheme).toBe('dark');
    expect(root.dataset.accent).toBe('teal');
    expect(root.dataset.density).toBe('compact');
    expect(root.style.getPropertyValue('--ui-scale')).toBe('1.25');
    expect(loadAppearance()).toMatchObject({ theme: 'dark', accent: 'teal', density: 'compact', textSize: 'larger' });

    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE);
    // The default accent is the organization's own colour (StoryMaze's terracotta while it has none) since 2026-12-18.
    expect(root.dataset.accent).toBe('org');
  });

  it('falls back to the defaults for missing or broken saved settings', () => {
    localStorage.setItem('stories.appearance', '{not json');
    expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE);
    localStorage.setItem('stories.appearance', JSON.stringify({ accent: 'neon', theme: 'light' }));
    expect(loadAppearance()).toEqual({ ...DEFAULT_APPEARANCE, theme: 'light' });
  });

  it('reads a terracotta saved before the organization colour as the default, and one chosen since as a choice', () => {
    localStorage.setItem('stories.appearance', JSON.stringify({ accent: 'terracotta', theme: 'dark' }));
    expect(loadAppearance()).toEqual({ ...DEFAULT_APPEARANCE, theme: 'dark', accent: 'org' });
    localStorage.setItem('stories.appearance', JSON.stringify({ accent: 'terracotta', v: 2 }));
    expect(loadAppearance().accent).toBe('terracotta');
    localStorage.setItem('stories.appearance', JSON.stringify({ accent: 'teal' }));
    expect(loadAppearance().accent).toBe('teal');
  });

  it('shows the organization’s colour unless the person picked an accent of their own', async () => {
    applyAppearance({ ...DEFAULT_APPEARANCE, theme: 'light' });
    expect(root.style.getPropertyValue('--primary')).toBe('');
    setOrgColor('#1F6F8B');
    expect(root.style.getPropertyValue('--primary')).toMatch(/^#[0-9a-f]{6}$/);
    expect(localStorage.getItem('stories.orgColor')).toBe('#1f6f8b');

    render(<AppearanceSettings />);
    await userEvent.click(screen.getByLabelText('Teal'));
    // The person's own accent wins: the organization's inline colour goes, so styles.css's teal shows.
    expect(root.dataset.accent).toBe('teal');
    expect(root.style.getPropertyValue('--primary')).toBe('');
    setOrgColor('#2e7d32');
    expect(root.style.getPropertyValue('--primary')).toBe('');

    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    expect(root.dataset.accent).toBe('org');
    expect(root.style.getPropertyValue('--primary')).not.toBe('');

    // An organization without a colour: StoryMaze's own (styles.css), no inline colour left behind.
    setOrgColor(null);
    expect(root.style.getPropertyValue('--primary')).toBe('');
    expect(localStorage.getItem('stories.orgColor')).toBeNull();
  });

  it('keeps the remembered colour while the console’s organizations load, and follows the one that opens', () => {
    applyAppearance({ ...DEFAULT_APPEARANCE, theme: 'light' });
    setOrgColor('#1f6f8b');
    const remembered = root.style.getPropertyValue('--primary');
    // Loading: no organization is open yet, so nothing is known about its colour.
    const shell = renderHook(({ color, known }) => useOrgColor(color, known), { initialProps: { color: null as string | null, known: false } });
    expect(localStorage.getItem('stories.orgColor')).toBe('#1f6f8b');
    expect(root.style.getPropertyValue('--primary')).toBe(remembered);

    shell.rerender({ color: '#2e7d32', known: true });
    expect(localStorage.getItem('stories.orgColor')).toBe('#2e7d32');
    expect(root.style.getPropertyValue('--primary')).not.toBe(remembered);
    // An organization with no colour of its own, once it is open: StoryMaze's own.
    shell.rerender({ color: null, known: true });
    expect(localStorage.getItem('stories.orgColor')).toBeNull();
    expect(root.style.getPropertyValue('--primary')).toBe('');
  });
});
