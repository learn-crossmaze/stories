import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { PublicSnapshot } from '../data';
import head from '../partials/head.html?raw';
import { branchesJsonLd, plansJsonLd, setJsonLd } from '../structured';

// What a shared link and a search engine see: the social card, each page's description, the text Plans and
// Branches show before (or without) their live data, and the structured data built from it.
const site = resolve(import.meta.dirname, '../..');
const page = (path: string) => readFileSync(resolve(site, path), 'utf8');

const snapshot: PublicSnapshot = {
  generatedAt: '2026-11-10T10:00:00Z',
  titles: 2400,
  orgs: [{ id: 'corp', name: 'Stories for All', type: 'CORPORATE' }],
  branches: [
    {
      id: 'b1',
      orgId: 'corp',
      name: 'Indiranagar',
      phone: '+91 72599 21508',
      email: null,
      address: { line1: '12, 100 Feet Road', line2: '', city: 'Bengaluru', state: 'Karnataka', postalCode: '560038' },
      hours: ['MON', 'TUE', 'SUN'].map((day) => ({ day, open: '10:00', close: '19:00' })),
      weeklyOffs: ['SUN'],
      delivery: { offered: true, feeMinor: 4900 },
    },
  ],
  plans: [
    {
      id: 'p1',
      orgId: 'corp',
      name: 'Reader',
      description: '',
      booksAtATime: 3,
      depositMinor: 100000,
      audiences: ['ADULTS'],
      homeDelivery: true,
      prices: [
        { duration: 'MONTHLY', months: 1, listPriceMinor: 40000, priceMinor: 36000, discountLabel: '10% off' },
        { duration: 'ANNUAL', months: 12, listPriceMinor: 400000, priceMinor: 399900, discountLabel: null },
      ],
    },
  ],
};

describe('social cards', () => {
  it('shares a wide picture (not the square app icon) as a large card', () => {
    expect(head).toContain('<meta property="og:image" content="https://storiesforall.in/og-image.png" />');
    expect(head).toContain('<meta property="og:image:width" content="1200" />');
    expect(head).toContain('<meta name="twitter:card" content="summary_large_image" />');
    // 1200 × 630, read from the PNG's header.
    const png = readFileSync(resolve(site, 'public/og-image.png'));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  });

  it.each(['index.html', 'books/index.html', 'plans/index.html', 'branches/index.html', 'how-it-works/index.html', 'franchise/index.html', 'contact/index.html'])(
    '%s describes itself to link previews as it does to search engines',
    (file) => {
      const html = page(file);
      const og = html.match(/<meta property="og:description" content="([^"]+)" \/>/);
      expect(og).not.toBeNull();
      if (file !== 'index.html') expect(og![1]).toBe(html.match(/<meta name="description" content="([^"]+)" \/>/)![1]);
    },
  );
});

describe('Plans and Branches before their data loads', () => {
  it.each(['plans/index.html', 'branches/index.html'])('%s says what is there, with a way on for readers without scripts', (file) => {
    const live = page(file).match(/<div data-live="[a-z]+"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/section>/)![1];
    expect(live.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').length).toBeGreaterThan(200);
    expect(live).toContain('<noscript>');
  });
});

describe('structured data', () => {
  it('lists each plan and period as an offer in rupees', () => {
    const ld = plansJsonLd(snapshot)!;
    expect(ld['@type']).toBe('OfferCatalog');
    expect(ld.itemListElement).toHaveLength(2);
    expect(ld.itemListElement[0]).toMatchObject({ '@type': 'Offer', name: 'Reader (monthly)', price: '360.00', priceCurrency: 'INR' });
    expect(ld.itemListElement[1]).toMatchObject({ name: 'Reader (yearly)', price: '3999.00', eligibleDuration: { value: 12, unitCode: 'MON' } });
    expect(plansJsonLd({ ...snapshot, plans: [] })).toBeNull();
  });

  it('describes each branch as a library with its address and opening hours (not on its weekly off)', () => {
    const ld = branchesJsonLd(snapshot)!;
    const [b] = ld['@graph'];
    expect(b).toMatchObject({ '@type': 'Library', name: 'Stories for All, Indiranagar', telephone: '+91 72599 21508' });
    expect(b.address).toMatchObject({ addressLocality: 'Bengaluru', postalCode: '560038', addressCountry: 'IN' });
    expect(b.openingHoursSpecification.map((h) => h.dayOfWeek)).toEqual(['https://schema.org/Monday', 'https://schema.org/Tuesday']);
  });

  it('puts it in the head once, and text in it cannot close the script', () => {
    setJsonLd('plans', { name: '</script><b>x' });
    setJsonLd('plans', { name: 'again </script>' });
    const scripts = document.head.querySelectorAll('script[type="application/ld+json"]');
    expect(scripts).toHaveLength(1);
    expect(scripts[0].textContent).not.toContain('</script>');
    expect(JSON.parse(scripts[0].textContent!)).toEqual({ name: 'again </script>' });
    setJsonLd('plans', null);
    expect(document.head.querySelector('script[data-jsonld]')).toBeNull();
  });
});
