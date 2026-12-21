import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { IdCard } from '../shared/IdCard';

describe('member ID card', () => {
  it('shows the name, member code and a QR code of the member code', async () => {
    render(<IdCard info={{ orgName: 'StoryMaze Corporate', branchName: 'Central', fullName: 'Asha Rao', code: 'MEM-000001', validUntil: '2026-12-28T00:00:00Z', guardianName: null }} />);
    expect(screen.getByRole('img', { name: /Asha Rao, member code MEM-000001/ })).toBeInTheDocument();
    expect(screen.getByText('MEM-000001')).toBeInTheDocument();
    expect(screen.getByText(/Plan valid until 28 Dec 2026/)).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'QR code MEM-000001' })).toBeInTheDocument();
  });
});

describe('member ID card in the organization’s look', () => {
  const base = { orgName: 'StoryMaze Corporate', branchName: 'Central', fullName: 'Asha Rao', code: 'MEM-000001' };

  it('shows StoryMaze’s own band while the organization has no branding', () => {
    const { container } = render(<IdCard info={base} />);
    expect(container.querySelector('.id-card-brand')?.textContent).toBe('StoryMaze');
    expect(container.querySelector('.id-card-logo')).toBeNull();
    expect((container.querySelector('.id-card-band') as HTMLElement).style.background).toBe('rgb(180, 80, 43)');
  });

  it('shows the organization’s logo, short name and colour, with text that reads on it', () => {
    const { container } = render(<IdCard info={{ ...base, brand: { shortName: 'City Reads', color: '#ffeb3b', logoUrl: 'https://example.test/logo.png' } }} />);
    const band = container.querySelector('.id-card-band') as HTMLElement;
    expect(band.style.background).toBe('rgb(255, 235, 59)');
    // A light yellow band gets dark text.
    expect(band.style.color).toBe('rgb(30, 42, 47)');
    expect(container.querySelector('.id-card-brand')?.textContent).toBe('City Reads');
    const logo = container.querySelector('.id-card-logo') as HTMLImageElement;
    expect(logo.getAttribute('src')).toBe('https://example.test/logo.png');
    // The card is one image to assistive technology; the logo is decoration inside it.
    expect(logo.getAttribute('alt')).toBe('');
    // The member code is never left in a colour too light to read on the card.
    expect((container.querySelector('.id-card-code') as HTMLElement).style.color).not.toBe('rgb(255, 235, 59)');
  });
});
