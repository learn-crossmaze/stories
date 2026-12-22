import { describe, expect, it } from 'vitest';

import type { PublicSnapshot } from '../data';
import {
  ageShelves,
  audienceLine,
  bookCard,
  bookDialog,
  branchCard,
  branchesSection,
  contactsSection,
  coverColour,
  esc,
  findBook,
  faqsHtml,
  formatPhone,
  genreChips,
  hoursLines,
  plansSection,
  postsStrip,
  priceNote,
  promoBar,
  promotionsFor,
  reason,
  ribbon,
  rupees,
  shelf,
  socialLinks,
  statsLine,
  testimonialsHtml,
  time12,
  topBook,
  whatsappUrl,
} from '../render';

const snapshot = (over: Partial<PublicSnapshot> = {}): PublicSnapshot => ({
  generatedAt: '2026-11-10T10:00:00Z',
  titles: 2400,
  orgs: [{ id: 'corp', name: 'StoryMaze', type: 'CORPORATE' }],
  branches: [],
  plans: [
    {
      id: 'p1',
      orgId: 'corp',
      name: 'Reader',
      description: 'For busy readers',
      booksAtATime: 3,
      depositMinor: 100000,
      audiences: ['TEENS', 'ADULTS'],
      homeDelivery: true,
      prices: [
        { duration: 'MONTHLY', months: 1, listPriceMinor: 40000, priceMinor: 36000, discountLabel: '10% off' },
        { duration: 'ANNUAL', months: 12, listPriceMinor: 400000, priceMinor: 400000, discountLabel: null },
      ],
    },
  ],
  ...over,
});

describe('formatting', () => {
  it('shows rupees from paise', () => {
    expect(rupees(139900)).toBe('₹1,399');
    expect(rupees(139950)).toBe('₹1,399.5');
    expect(rupees(10000000)).toBe('₹1,00,000');
  });

  it('shows times the Indian way', () => {
    expect(time12('10:00')).toBe('10 am');
    expect(time12('19:30')).toBe('7:30 pm');
    expect(time12('12:00')).toBe('12 pm');
    expect(time12('00:15')).toBe('12:15 am');
  });

  it('groups opening hours and lists closed days', () => {
    const week = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((day) => ({ day, open: '10:00', close: '19:00' }));
    expect(hoursLines(week, ['SUN'])).toEqual(['Mon–Sat: 10 am – 7 pm', 'Closed: Sun']);
    expect(hoursLines([...week.slice(0, 5), { day: 'SAT', open: '10:00', close: '14:00' }], ['SUN'])).toEqual(['Mon–Fri: 10 am – 7 pm', 'Sat: 10 am – 2 pm', 'Closed: Sun']);
    expect(hoursLines([], [])).toEqual([]);
    // Hours saved for a weekly off don't count.
    expect(hoursLines(week, ['MON'])).toEqual(['Tue–Sat: 10 am – 7 pm', 'Closed: Mon, Sun']);
  });

  it('escapes everything that comes from the data', () => {
    expect(esc('<b>"x"</b> & \'y\'')).toBe('&lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; &#39;y&#39;');
    const html = plansSection(snapshot({ plans: [{ ...snapshot().plans[0], name: '<img src=x onerror=alert(1)>' }] }), 'https://app.example');
    expect(html).not.toContain('<img');
  });
});

describe('plans', () => {
  it('shows the offer price, the old price and the facts', () => {
    const html = plansSection(snapshot(), 'https://app.example');
    expect(html).toContain('₹360');
    expect(html).toContain('<s class="was"');
    expect(html).toContain('10% off');
    expect(html).toContain('/ month');
    expect(html).toContain('/ year');
    expect(html).toContain('For Teens (13–17), Adults (18+)');
    expect(html).toContain('Home delivery available');
    expect(html).toContain('+ ₹1,000 refundable deposit (paid once)');
    // Choosing a plan keeps the plan and the period through sign-in.
    expect(html).toContain('href="https://app.example/membership?plan=p1&amp;d=MONTHLY"');
  });

  it('highlights the plan the data marks as featured, and no plan when none is', () => {
    // No plan recommended: every Choose button stays filled.
    const plain = plansSection(snapshot(), 'x');
    expect(plain).not.toContain('featured');
    expect(plain).not.toContain('Recommended');
    expect(plain).toContain('class="btn btn-filled"');
    expect(plain).not.toContain('class="btn btn-outlined"');
    const two = snapshot({ plans: [snapshot().plans[0], { ...snapshot().plans[0], id: 'p2', name: 'Family', featured: true }] });
    const html = plansSection(two, 'x');
    expect(html.match(/class="card plan featured"/g)).toHaveLength(1);
    expect(html.match(/Recommended/g)).toHaveLength(1);
    expect(html.indexOf('featured')).toBeGreaterThan(html.indexOf('Reader'));
    // The recommended plan's buttons are filled and the others' quieter.
    const [first, second] = html.split('class="card plan featured"');
    expect(first).toContain('class="btn btn-outlined"');
    expect(first).not.toContain('class="btn btn-filled"');
    expect(second).toContain('class="btn btn-filled"');
  });

  it('keeps the recommended plan on a short list (the home page’s), in its place by books and price', () => {
    const base = snapshot().plans[0];
    const plans = [1, 2, 3, 4].map((n) => ({ ...base, id: `p${n}`, name: `Plan ${n}`, booksAtATime: n, featured: n === 4 }));
    const home = plansSection(snapshot({ plans }), 'x', 3);
    expect(home.match(/class="card plan/g)).toHaveLength(3);
    expect(home).toContain('Plan 1');
    expect(home).toContain('Plan 2');
    expect(home).not.toContain('Plan 3');
    expect(home.match(/class="plan-ribbon">Recommended/g)).toHaveLength(1);
    expect(home.indexOf('Plan 4')).toBeGreaterThan(home.indexOf('class="card plan featured"'));
    // Already among the first three: the list is the first three as they come.
    const early = plansSection(snapshot({ plans: plans.map((p) => ({ ...p, featured: p.id === 'p2' })) }), 'x', 3);
    expect(['Plan 1', 'Plan 2', 'Plan 3'].every((n) => early.includes(n))).toBe(true);
    expect(early).not.toContain('Plan 4');
    // A plan marked false, as the feed sends for every other plan, is drawn like any other.
    expect(plansSection(snapshot({ plans: plans.map((p) => ({ ...p, featured: false })) }), 'x')).not.toContain('Recommended');
  });

  it('keeps each organization’s recommended plan on the home page’s short list, each with its ribbon', () => {
    const base = snapshot().plans[0];
    const plans = [
      ...[1, 2, 3].map((n) => ({ ...base, id: `a${n}`, orgId: 'oA', name: `Corporate ${n}`, booksAtATime: n, featured: n === 3 })),
      ...[1, 2].map((n) => ({ ...base, id: `b${n}`, orgId: 'oB', name: `Franchise ${n}`, booksAtATime: n, featured: n === 2 })),
    ];
    const s = snapshot({ plans });
    const orgs = [
      { ...s.orgs[0], id: 'oA', name: 'Corporate' },
      { ...s.orgs[0], id: 'oB', name: 'Franchise' },
    ];
    const home = plansSection({ ...s, orgs }, 'x', 3);
    expect(home.match(/class="card plan/g)).toHaveLength(3);
    expect(['Corporate 1', 'Corporate 3', 'Franchise 2'].every((n) => home.includes(n))).toBe(true);
    expect(home.match(/class="plan-ribbon">Recommended/g)).toHaveLength(2);
    // Beside its organization's recommended plan, the other plan's Choose buttons are outlined.
    const cards = home.split('class="card plan');
    const plain = cards.find((c) => c.includes('Choose Corporate 1')) ?? '';
    expect(plain).toContain('btn-outlined');
    expect(plain).not.toContain('btn-filled');
    expect(cards.find((c) => c.includes('Choose Franchise 2'))).toContain('btn-filled');
    // On the plans page each organization's group shows its own.
    const page = plansSection({ ...s, orgs }, 'x');
    expect(page.match(/class="plan-ribbon">Recommended/g)).toHaveLength(2);
  });

  it('shows one price per card, picked with a billing-period switcher', () => {
    const html = plansSection(snapshot(), 'x');
    expect(html).toContain('<div class="plans" data-show="MONTHLY">');
    expect(html.match(/class="period"/g)).toHaveLength(2);
    expect(html).toContain('data-period="ANNUAL" aria-pressed="false">Yearly');
    expect(html.match(/class="price-row" data-d="ANNUAL"/g)).toHaveLength(1);
    // A plan without a period the others have says so.
    const two = snapshot({ plans: [snapshot().plans[0], { ...snapshot().plans[0], id: 'p2', prices: [snapshot().plans[0].prices[0]] }] });
    expect(plansSection(two, 'x')).toContain('Not offered for year');
    // Only one period: no switcher.
    expect(plansSection(two, 'x', 1).includes('class="periods"')).toBe(true);
    expect(plansSection(snapshot({ plans: [two.plans[1]] }), 'x')).not.toContain('class="periods"');
  });

  it('works out the monthly cost and the saving of longer periods', () => {
    const monthly = { duration: 'MONTHLY', months: 1, listPriceMinor: 40000, priceMinor: 40000, discountLabel: null };
    expect(priceNote({ duration: 'QUARTERLY', months: 3, listPriceMinor: 120000, priceMinor: 100000, discountLabel: null }, monthly)).toBe('₹333 a month · save 17% on monthly');
    expect(priceNote(monthly, monthly)).toBe('');
    expect(priceNote({ duration: 'ANNUAL', months: 12, listPriceMinor: 480000, priceMinor: 480000, discountLabel: null }, monthly)).toBe('₹400 a month');
  });

  it('says "all ages" when a plan suits everyone', () => {
    expect(audienceLine(['CHILDREN', 'TEENS', 'ADULTS'])).toBe('For all ages');
    expect(audienceLine(['CHILDREN'])).toBe('For Children (under 13)');
  });

  it('groups plans by organization only when several sell plans', () => {
    const two = snapshot({
      orgs: [
        { id: 'corp', name: 'StoryMaze', type: 'CORPORATE' },
        { id: 'fr', name: 'StoryMaze Pune', type: 'FRANCHISE' },
      ],
      plans: [snapshot().plans[0], { ...snapshot().plans[0], id: 'p2', orgId: 'fr', name: 'Pune Reader' }],
    });
    expect(plansSection(two, 'x')).toContain('class="group-title">StoryMaze Pune');
    expect(plansSection(two, 'x', 3)).not.toContain('group-title');
    expect(plansSection(snapshot({ plans: [] }), 'x')).toContain('Plans will appear here soon');
    expect(plansSection(snapshot({ plans: [] }), 'x')).toContain('class="card empty-card"');
  });
});

describe('branches', () => {
  it('shows address, hours, delivery and a call link', () => {
    const html = branchCard({
      id: 'b1',
      orgId: 'corp',
      name: 'Central',
      phone: '+91 80 1234 5678',
      email: 'central@storymaze.in',
      address: { line1: '12 MG Road', line2: '', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001' },
      hours: [{ day: 'MON', open: '10:00', close: '19:00' }],
      weeklyOffs: ['SUN'],
      delivery: { offered: true, feeMinor: 5000 },
    });
    expect(html).toContain('href="tel:+918012345678"');
    expect(html).toContain('Home delivery: ₹50 a visit');
    expect(html).toContain('Mon: 10 am – 7 pm');
    expect(html).toContain('google.com/maps/search/?api=1&amp;query=12%20MG%20Road');
  });

  const branch = {
    id: 'b1',
    orgId: 'corp',
    name: 'Central',
    phone: '7259921508',
    email: null,
    address: { line1: '12 MG Road', line2: '', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001' },
    hours: [],
    weeklyOffs: [],
    delivery: { offered: false, feeMinor: 0 },
  };

  it('writes phone numbers the way people read them and offers WhatsApp for mobiles', () => {
    expect(formatPhone('7259921508')).toBe('+91 72599 21508');
    expect(formatPhone('+917259921508')).toBe('+91 72599 21508');
    expect(formatPhone('+91 80 1234 5678')).toBe('+91 80 1234 5678');
    expect(whatsappUrl('07259921508')).toBe('https://wa.me/917259921508');
    expect(whatsappUrl('+91 44 2345 6789')).toBeNull();
    expect(branchCard(branch)).toContain('href="https://wa.me/917259921508?text=');
  });

  it('puts a single branch beside its map, and lists every branch on the contact page', () => {
    const one = branchesSection(snapshot({ branches: [branch] }));
    expect(one).toContain('class="branch-solo"');
    expect(one).toContain('<iframe class="map" title="Map showing Central" loading="lazy"');
    expect(branchesSection(snapshot({ branches: [branch, { ...branch, id: 'b2' }] }))).not.toContain('iframe');
    expect(contactsSection(snapshot({ branches: [branch] }))).toContain('>Call <span class="visually-hidden">Central, </span>+91 72599 21508</a>');
  });

  it('summarizes titles and branches, each number big and then its words', () => {
    expect(statsLine(snapshot({ branches: [{} as never, {} as never] }))).toBe('<span class="stat"><b>2,400</b> titles to choose from</span><span class="stat"><b>2</b> branches</span>');
    expect(statsLine(snapshot({ titles: 1, branches: [{} as never] }))).toBe('<span class="stat"><b>1</b> title to choose from</span><span class="stat"><b>1</b> branch</span>');
    expect(statsLine(snapshot({ titles: 0 }))).toBe('');
  });

  it('marks delivery and draws a different band on cards side by side', () => {
    expect(branchCard(branch, null, 4)).toContain('<span class="branch-band bb-1" aria-hidden="true">');
    expect(branchCard(branch)).toContain('class="btn btn-soft btn-call"');
    expect(branchCard(branch)).toContain('<p class="tag">Pick up at the branch</p>');
    expect(branchCard({ ...branch, delivery: { offered: true, feeMinor: 0 } })).toContain('<p class="tag tag-brand">Home delivery: free</p>');
  });

  it('puts the email line above the buttons, so button rows line up across cards', () => {
    const html = branchCard({ ...branch, email: 'central@example.in' });
    expect(html.indexOf('class="branch-email"')).toBeGreaterThan(-1);
    expect(html.indexOf('class="branch-email"')).toBeLessThan(html.indexOf('class="actions branch-actions"'));
    expect(branchCard(branch)).not.toContain('branch-email');
  });
});

describe('book shelves', () => {
  const book = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    title: `Title ${id}`,
    authors: ['Ruskin Bond'],
    coverUrl: null,
    ageGroup: 'CHILDREN',
    genres: ['FICTION'],
    count: 3,
    ...over,
  });
  const withShowcase = (over: Record<string, unknown> = {}) =>
    snapshot({ showcase: { generatedAt: '', trending: [], popular: [], newArrivals: [], mostWanted: [], byAge: { CHILDREN: [], TEENS: [], ADULTS: [] }, genres: [], ...over } as never });

  it('draws a cover when there is no image, with a ribbon and the reason it is on the shelf', () => {
    const html = bookCard(book('b1', { title: '<Matilda>' }), 'trending', 0, 'https://app.example');
    expect(html).toContain('class="drawn-cover c-');
    expect(html).toContain('&lt;Matilda&gt;');
    expect(html).not.toContain('<Matilda>');
    expect(html).toContain('<span class="ribbon">#1</span>');
    expect(html).toContain('Borrowed 3 times this month');
    expect(html).toContain('class="book-open" data-book="b1" data-kind="trending" data-index="0"');
    expect(bookCard(book('b2', { coverUrl: 'https://img/x.jpg' }), 'popular', 1, 'x')).toContain('<img src="https://img/x.jpg"');
    expect(coverColour('same')).toBe(coverColour('same'));
    expect(html).toMatch(/<span class="motif m-[a-z]+"><\/span>/);
    expect(bookCard(book('b3'), 'newArrivals', 0, 'x')).toContain('<span class="ribbon ribbon-new">New</span>');
  });

  it('names the top trending book for the home page, and nothing without one', () => {
    expect(topBook(withShowcase({ trending: [book('a', { title: '<Matilda>' }), book('b')] }))).toBe('<b>#1 this month</b> &lt;Matilda&gt;');
    expect(topBook(withShowcase())).toBe('');
    expect(topBook(snapshot())).toBe('');
  });

  it('opens a quick view that says how to borrow the book', () => {
    const html = bookDialog(book('b1', { genres: ['FANTASY'] }), 'trending', 'https://app.example');
    expect(html).toContain('id="book-dialog-title">Title b1');
    expect(html).toContain('Fantasy');
    expect(html).toContain('href="https://app.example/explore?q=Title%20b1"');
    expect(html).toContain('href="https://app.example/sign-in?create=1&amp;next=%2Fexplore%3Fq%3DTitle%20b1"');
    const s = withShowcase({ trending: [book('a', { count: 9 })], popular: [book('a', { count: 90 })] });
    expect(findBook(s, 'popular', 'a')?.count).toBe(90);
    expect(findBook(s, 'trending', 'zzz')).toBeUndefined();
  });

  it('says why a book is on each shelf', () => {
    expect(reason('byAge', book('a', { ageGroup: 'TEENS' }))).toBe('Popular with teens');
    expect(ribbon('newArrivals', book('a'), 4)).toBe('New');
    expect(ribbon('mostWanted', book('a', { count: 5 }), 0)).toBe('5 waiting');
    expect(reason('mostWanted', book('a', { count: 1 }))).toBe('1 reader in the queue');
    expect(reason('popular', book('a', { count: 1200 }))).toBe('Borrowed 1,200 times');
    const now = Date.parse('2026-11-10T12:00:00Z');
    expect(reason('newArrivals', book('a', { addedAt: '2026-11-10T08:00:00Z' }), now)).toBe('Added today');
    expect(reason('newArrivals', book('a', { addedAt: '2026-11-07T08:00:00Z' }), now)).toBe('Added 3 days ago');
  });

  it('renders nothing for empty shelves so their section can hide', () => {
    expect(shelf([], 'trending', 'Trending', 'x')).toBe('');
    expect(shelf(undefined, 'trending', 'Trending', 'x')).toBe('');
    expect(ageShelves(withShowcase(), 'x')).toBe('');
    expect(genreChips(withShowcase(), 'x')).toBe('');
    expect(shelf([book('a'), book('b'), book('c')], 'trending', 'Trending', 'x', 2).match(/class="book"/g)).toHaveLength(2);
  });

  it('shows age groups that have books as tabs, and genres with counts', () => {
    const html = ageShelves(withShowcase({ byAge: { CHILDREN: [book('a')], TEENS: [], ADULTS: [book('b', { ageGroup: 'ADULTS' })] } }), 'x');
    expect(html.match(/role="tab"/g)).toHaveLength(2);
    expect(html).toContain('aria-selected="true"');
    expect(html).toMatch(/id="panel-ADULTS"[^>]*hidden/);
    expect(genreChips(withShowcase({ genres: [{ key: 'SELF_HELP', count: 1200 }] }), 'x')).toContain('Self-help <span class="chip-count">1,200<span class="visually-hidden"> titles</span></span>');
    expect(genreChips(withShowcase({ genres: [{ key: 'SELF_HELP', count: 1 }] }), 'x')).not.toContain('<a ');
  });
});

describe('what the Website section published', () => {
  const promo = (over: Record<string, unknown> = {}) => ({
    id: 'p1',
    title: 'Diwali <offer>',
    message: 'One month free',
    placement: 'BAR',
    image: null,
    cta: { label: 'Join', url: 'javascript:alert(1)' },
    code: 'DIWALI25',
    branchIds: [],
    tone: 'SUN',
    startOn: '2026-11-01',
    endOn: '2026-11-20',
    ...over,
  });
  const site = (over: Record<string, unknown> = {}) =>
    ({ social: { instagram: '', facebook: '', youtube: '', x: '' }, faqs: [], greetings: null, promotions: [], branchPages: {}, posts: [], ...over }) as never;

  it('shows site-wide offers everywhere and branch offers only on that branch’s page', () => {
    const s = site({ promotions: [promo(), promo({ id: 'p2', branchIds: ['b1'] }), promo({ id: 'p3', placement: 'HOME' })] });
    expect(promotionsFor(s, 'BAR', null).map((p) => p.id)).toEqual(['p1']);
    expect(promotionsFor(s, 'BAR', 'b1').map((p) => p.id)).toEqual(['p1', 'p2']);
    const bar = promoBar(promo() as never);
    expect(bar).toContain('Diwali &lt;offer&gt;');
    expect(bar).toContain('<strong>DIWALI25</strong>');
    expect(bar).not.toContain('javascript:');
  });

  it('links branch cards to their pages, and lists posts, questions and social links', () => {
    const b = {
      id: 'b1',
      orgId: 'corp',
      name: 'Central',
      phone: null,
      email: null,
      address: { line1: '1 Road', line2: '', city: 'Bengaluru', state: 'KA', postalCode: '560001' },
      hours: [],
      weeklyOffs: [],
      delivery: { offered: false, feeMinor: 0 },
    };
    expect(branchCard(b, { slug: 'central', tagline: 'Our first library' })).toContain('<a href="/branches/central">Central</a>');
    const s = snapshot({
      site: site({
        posts: [{ slug: 'rainy-days', title: 'Rainy days', summary: '', design: 'BOOKLIST', cover: null, date: '2026-11-10', author: '', tags: [] }],
        faqs: [{ q: 'Can I pause?', a: 'Yes.' }],
        social: { instagram: 'https://instagram.com/stories', facebook: 'javascript:x', youtube: '', x: '' },
      }),
    });
    expect(postsStrip(s)).toContain('href="/blog/rainy-days"');
    expect(postsStrip(s)).toContain('Book list · 10 Nov');
    expect(postsStrip(snapshot())).toBe('');
    expect(faqsHtml(s)).toBe('<details><summary>Can I pause?</summary><p>Yes.</p></details>');
    expect(socialLinks(s)).toBe('<a href="https://instagram.com/stories" target="_blank" rel="noopener me">Instagram</a>');
  });
});

describe('what readers say', () => {
  it('shows each quote with the first letter of the name as its picture, escaped', () => {
    const s = snapshot({ site: { testimonials: [{ quote: 'We <love> it', name: ' Ananya', detail: 'Mother of two' }] } as never });
    const html = testimonialsHtml(s);
    expect(html).toContain('<p>We &lt;love&gt; it</p>');
    expect(html).toContain('<span class="avatar" aria-hidden="true">A</span>');
    expect(html).toContain('<strong> Ananya</strong><span>Mother of two</span>');
    expect(testimonialsHtml(snapshot())).toBe('');
  });
});
