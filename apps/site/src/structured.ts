import type { PublicSnapshot } from './data';

// Structured data (schema.org JSON-LD) for the Plans and Branches pages, built from the same live data the pages
// show (/api/public). Search engines that run scripts read it once the data has loaded; the page's text works
// without it.

const SITE = 'https://storiesforall.in';
const SCHEMA_DAY: Record<string, string> = {
  MON: 'https://schema.org/Monday',
  TUE: 'https://schema.org/Tuesday',
  WED: 'https://schema.org/Wednesday',
  THU: 'https://schema.org/Thursday',
  FRI: 'https://schema.org/Friday',
  SAT: 'https://schema.org/Saturday',
  SUN: 'https://schema.org/Sunday',
};
const PERIOD_NAME: Record<string, string> = { MONTHLY: 'monthly', QUARTERLY: '3 months', HALF_YEARLY: '6 months', ANNUAL: 'yearly' };
const amount = (minor: number) => (minor / 100).toFixed(2);

/** Plans as an OfferCatalog: one Offer per plan and billing period, at today's price in rupees. */
export function plansJsonLd(s: PublicSnapshot) {
  if (!s.plans.length) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'OfferCatalog',
    name: 'Stories for All membership plans',
    url: `${SITE}/plans`,
    itemListElement: s.plans.flatMap((plan) =>
      plan.prices.map((p) => ({
        '@type': 'Offer',
        name: `${plan.name} (${PERIOD_NAME[p.duration] ?? p.duration.toLowerCase()})`,
        description: plan.description || `Hold ${plan.booksAtATime} book${plan.booksAtATime === 1 ? '' : 's'} at a time, exchange as often as you like.`,
        price: amount(p.priceMinor),
        priceCurrency: 'INR',
        url: `${SITE}/plans`,
        availability: 'https://schema.org/InStock',
        eligibleDuration: { '@type': 'QuantitativeValue', value: p.months, unitCode: 'MON' },
        seller: { '@type': 'Organization', name: 'Stories for All', url: `${SITE}/` },
      })),
    ),
  };
}

/** Branches as Library (a LocalBusiness) entries with address, phone and opening hours. */
export function branchesJsonLd(s: PublicSnapshot) {
  if (!s.branches.length) return null;
  return {
    '@context': 'https://schema.org',
    '@graph': s.branches.map((b) => ({
      '@type': 'Library',
      '@id': `${SITE}/branches#${b.id}`,
      name: `Stories for All, ${b.name}`,
      url: `${SITE}/branches`,
      image: `${SITE}/og-image.png`,
      ...(b.phone ? { telephone: b.phone } : {}),
      ...(b.email ? { email: b.email } : {}),
      address: {
        '@type': 'PostalAddress',
        streetAddress: [b.address.line1, b.address.line2].filter(Boolean).join(', '),
        addressLocality: b.address.city,
        addressRegion: b.address.state,
        postalCode: b.address.postalCode,
        addressCountry: 'IN',
      },
      openingHoursSpecification: b.hours
        .filter((h) => !b.weeklyOffs.includes(h.day) && SCHEMA_DAY[h.day])
        .map((h) => ({ '@type': 'OpeningHoursSpecification', dayOfWeek: SCHEMA_DAY[h.day], opens: h.open, closes: h.close })),
    })),
  };
}

/** Puts (or replaces) the page's JSON-LD for one kind of data. `<` is escaped so the text can't end the script. */
export function setJsonLd(kind: string, data: object | null) {
  document.querySelector(`script[data-jsonld="${kind}"]`)?.remove();
  if (!data) return;
  const script = document.createElement('script');
  script.type = 'application/ld+json';
  script.dataset.jsonld = kind;
  script.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
  document.head.append(script);
}
