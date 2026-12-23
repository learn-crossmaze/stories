// Seeds the local Emulator Suite with demo data (docs/IMPLEMENTATION_PLAN.md M0.4).
//
//   npm run emulators   # terminal 1
//   npm run seed        # terminal 2
//
// Safety: this script *forces* the emulator hosts and the `demo-storymaze`
// project before Firebase is initialized, so it cannot reach a real project.
// Everything it writes is marked `seed: true`. Re-running is safe (idempotent).

process.env.GCLOUD_PROJECT = 'demo-storymaze';
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099';
process.env.FIREBASE_STORAGE_EMULATOR_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST ?? '127.0.0.1:9199';
if (![process.env.FIRESTORE_EMULATOR_HOST, process.env.FIREBASE_AUTH_EMULATOR_HOST, process.env.FIREBASE_STORAGE_EMULATOR_HOST].every((h) => /^(?:localhost|127\.0\.0\.1)(?:$|:\d+$)/.test(h ?? ''))) {
  throw new Error('Refusing to seed: emulator hosts must be local.');
}
// The commands below seal secrets and key their records with the emulators' own sealing key, which `npm run
// emulators` keeps in functions/.secret.local (tools/emulator-key.mjs): the emulated functions must open what is seeded.
{
  const { readFileSync } = await import('node:fs');
  let local = '';
  try {
    local = readFileSync(new URL('../../.secret.local', import.meta.url), 'utf8');
  } catch {
    // No file yet: reported below.
  }
  const key = /^STORIES_SEALING_KEY=(.+)$/m.exec(local)?.[1]?.trim();
  if (!key) throw new Error('No emulator sealing key in functions/.secret.local: start the emulators with `npm run emulators`, then seed.');
  process.env.STORIES_SEALING_KEY = key;
}

const { FieldValue } = await import('firebase-admin/firestore');
const { auth, db } = await import('../core/firebase.js');
const { syncClaims } = await import('../core/claims.js');
type Role = import('../generated/rbac.js').Role;

const PASSWORD = 'stories-demo';
const CORP = 'seed-corporate';
const FRAN = 'seed-franchise';
const CENTRAL = 'seed-central';
const DEMO_FRANCHISE = 'seed-demo-franchise';
const now = FieldValue.serverTimestamp();
/**
 * The sign-in (an ID token's auth_time, in seconds) the seed's own calls are made from. Every seeded person has passed
 * the second sign-in step for it (docs/RBAC.md §4.2), as the emulator tests' people have, so the Super Admin's calls
 * below are not refused with SECOND_STEP_REQUIRED. Nobody signs in at this time: a real sign-in asks for the step as
 * usual.
 */
const SEED_SIGN_IN = 1;

const address = (line1: string, city: string, postalCode: string) => ({ line1, line2: '', city, state: 'Karnataka', postalCode });
const hours = ['TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].map((day) => ({ day, open: '10:00', close: '20:00' }));

async function user(email: string, displayName: string, platformRoles: string[] = []) {
  let uid: string;
  try {
    uid = (await auth.getUserByEmail(email)).uid;
  } catch {
    uid = (await auth.createUser({ email, password: PASSWORD, displayName, emailVerified: true })).uid;
  }
  await db
    .doc(`users/${uid}`)
    .set({ uid, email, displayName, status: 'ACTIVE', platformRoles, seed: true, createdAt: now, updatedAt: now, secondStep: { done: FieldValue.arrayUnion(SEED_SIGN_IN) } }, { merge: true });
  return uid;
}

async function org(id: string, name: string, type: 'CORPORATE' | 'FRANCHISE') {
  await db.doc(`orgs/${id}`).set({ name, type, status: 'ACTIVE', seed: true, createdAt: now, updatedAt: now }, { merge: true });
}

async function branch(orgId: string, id: string, code: string, name: string, type: string, addr: ReturnType<typeof address>) {
  await db.doc(`orgs/${orgId}/branchCodes/${code}`).set({ branchId: id });
  await db.doc(`orgs/${orgId}/branches/${id}`).set(
    {
      orgId,
      code,
      name,
      type,
      address: addr,
      contact: { phone: '+91 80 4000 0000', email: '' },
      operatingHours: hours,
      weeklyOffs: ['MON'],
      timeZone: 'Asia/Kolkata',
      status: 'ACTIVE',
      seed: true,
      createdAt: now,
      updatedAt: now,
    },
    { merge: true },
  );
}

async function grant(
  uid: string,
  email: string,
  displayName: string,
  orgId: string,
  orgName: string,
  orgType: string,
  roles: Role[],
  branchIds: string[],
  custom?: { id: string; name: string; permissions: string[] },
) {
  await db.doc(`users/${uid}/memberships/${orgId}`).set({
    orgId,
    orgName,
    orgType,
    uid,
    email,
    displayName,
    roles,
    branchIds,
    status: 'ACTIVE',
    grantedBy: 'seed',
    seed: true,
    updatedAt: now,
    customRoles: custom ? [custom.id] : [],
    customPerms: custom ? [...custom.permissions].sort() : [],
    customRoleNames: custom ? [custom.name] : [],
  });
}

// A role of the organization's own (Master control → Roles), as a Super Admin would make it.
const CATALOGUE_EDITOR = { id: 'seed-role-catalogue', name: 'Catalogue Editor', permissions: ['books.view', 'books.create', 'books.edit', 'books.delete'] };

await org(CORP, 'StoryMaze Corporate', 'CORPORATE');
await org(FRAN, 'StoryMaze Franchise Demo', 'FRANCHISE');
await branch(CORP, CENTRAL, 'CEN', 'StoryMaze Central', 'COMPANY_OWNED', address('12 MG Road', 'Bengaluru', '560001'));
await branch(FRAN, DEMO_FRANCHISE, 'DFR', 'StoryMaze Demo Franchise', 'FRANCHISE', address('44 Indiranagar 100 Ft Road', 'Bengaluru', '560038'));
for (const [id, name] of [
  ['seed-dept-circulation', 'Circulation'],
  ['seed-dept-delivery', 'Delivery'],
  ['seed-dept-admin', 'Administration'],
]) {
  await db.doc(`orgs/${CORP}/departments/${id}`).set({ orgId: CORP, name, branchId: null, status: 'ACTIVE', seed: true, createdAt: now, updatedAt: now });
}
await db.doc(`roles/${CATALOGUE_EDITOR.id}`).set({
  name: CATALOGUE_EDITOR.name,
  description: 'Keeps the shared catalogue: adds, changes and archives titles.',
  permissions: CATALOGUE_EDITOR.permissions,
  orgId: CORP,
  branchIds: ['*'],
  wholeOrg: true,
  status: 'ACTIVE',
  version: 1,
  createdBy: 'seed',
  seed: true,
  createdAt: now,
  updatedAt: now,
});
await db.doc('platform/state').set({ superAdminBootstrapped: true, bootstrappedBy: 'seed' }, { merge: true });

// One persona per role (docs/RBAC.md §2), and one with a role of the organization's own. Member has no staff role.
const personas: [string, string, string | null, Role[], string[], string[]?][] = [
  ['super@stories.test', 'Sara Super', null, [], [], ['SUPER_ADMIN']],
  ['owner@stories.test', 'Omkar Owner', CORP, ['BRANCH_OWNER'], [CENTRAL]],
  ['finance@stories.test', 'Farah Finance', CORP, ['FINANCE_ADMIN'], ['*']],
  ['hr@stories.test', 'Hema HR', CORP, ['HR_ADMIN'], ['*']],
  ['catalogue@stories.test', 'Chitra Catalogue', CORP, [], ['*']],
  ['website@stories.test', 'Wendy Website', CORP, ['WEBSITE_EDITOR'], ['*']],
  ['senior@stories.test', 'Sunita Senior', CORP, ['SENIOR_LIBRARIAN', 'EMPLOYEE'], [CENTRAL]],
  ['librarian@stories.test', 'Lata Librarian', CORP, ['LIBRARIAN', 'EMPLOYEE'], [CENTRAL]],
  ['delivery@stories.test', 'Dev Delivery', CORP, ['DELIVERY_PERSON', 'EMPLOYEE'], [CENTRAL]],
  ['employee@stories.test', 'Esha Employee', CORP, ['EMPLOYEE'], [CENTRAL]],
  ['franchise@stories.test', 'Farhan Franchise Owner', FRAN, ['BRANCH_OWNER'], ['*']],
  ['member@stories.test', 'Meera Member', null, [], []],
];

for (const [email, name, orgId, roles, branchIds, platformRoles] of personas) {
  const uid = await user(email, name, platformRoles ?? []);
  if (orgId) {
    const orgName = orgId === CORP ? 'StoryMaze Corporate' : 'StoryMaze Franchise Demo';
    const custom = email === 'catalogue@stories.test' ? CATALOGUE_EDITOR : undefined;
    await grant(uid, email, name, orgId, orgName, orgId === CORP ? 'CORPORATE' : 'FRANCHISE', roles, branchIds, custom);
  }
  await syncClaims(uid);
  console.log(`  ${email.padEnd(26)} ${[...(platformRoles ?? []), ...roles, ...(email === 'catalogue@stories.test' ? [CATALOGUE_EDITOR.name] : [])].join(', ') || 'member'}`);
}

console.log(`\nSeeded 2 organizations, 2 branches, 3 departments, ${personas.length} users. Password for all: ${PASSWORD}`);

await seedLibrary();
await seedHr();
await seedLeave();
await seedPayroll();
await seedDelivery();
process.exit(0);

// ---------------------------------------------------------------------------
// Phase 1 library demo data. Created through the real commands (in-process,
// as the Super Admin) so it obeys every validation and business rule.
// Runs once: guarded by seed/phase1.

async function seedLibrary() {
  if ((await db.doc('seed/phase1').get()).exists) {
    console.log('Library demo data already present (seed/phase1).');
    return;
  }
  const { randomUUID } = await import('node:crypto');
  const catalog = await import('../catalogue/books.js');
  const copies = await import('../inventory/copies.js');
  const locations = await import('../inventory/locations.js');
  const members = await import('../members/members.js');
  const plans = await import('../billing/plans.js');
  const subs = await import('../billing/subscriptions.js');
  const circ = await import('../circulation/circulation.js');
  const res = await import('../circulation/reservations.js');
  const sweep = await import('../billing/sweep.js');

  const saUid = (await auth.getUserByEmail('super@stories.test')).uid;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Callable = { run: (req: any) => unknown };
  const call = async <R>(fn: Callable, data: Record<string, unknown>, withRequestId = true): Promise<R> =>
    (await fn.run({
      data: withRequestId ? { ...data, requestId: randomUUID() } : data,
      auth: { uid: saUid, token: { email: 'super@stories.test', email_verified: true, auth_time: SEED_SIGN_IN } },
      rawRequest: {},
      acceptsStreaming: false,
    })) as R;

  // Catalogue: public-domain classics (demo data; synopses written for StoryMaze).
  type G = 'FICTION' | 'FANTASY' | 'MYSTERY' | 'ADVENTURE' | 'SCIENCE' | 'BIOGRAPHY' | 'SELF_HELP' | 'CLASSICS' | 'COMICS' | 'EDUCATIONAL';
  const books: [string, string, number, G[], 'CHILDREN' | 'TEENS' | 'ADULTS', string, number | null, string][] = [
    ['The Panchatantra', 'Vishnu Sharma', 300, ['FICTION', 'CLASSICS'], 'CHILDREN', 'BEGINNER', 5, 'Animal fables that teach young princes how to live wisely.'],
    ["Alice's Adventures in Wonderland", 'Lewis Carroll', 1865, ['FANTASY', 'CLASSICS'], 'CHILDREN', 'INTERMEDIATE', 8, 'A curious girl follows a rabbit into a world of nonsense and riddles.'],
    ['The Jungle Book', 'Rudyard Kipling', 1894, ['ADVENTURE', 'CLASSICS'], 'CHILDREN', 'INTERMEDIATE', 8, 'Mowgli grows up among wolves, a bear and a panther in the Indian jungle.'],
    ['Peter Pan', 'J. M. Barrie', 1911, ['FANTASY'], 'CHILDREN', 'INTERMEDIATE', 7, 'The boy who never grows up takes the Darling children to Neverland.'],
    ['The Wonderful Wizard of Oz', 'L. Frank Baum', 1900, ['FANTASY'], 'CHILDREN', 'INTERMEDIATE', 7, 'Dorothy and three unlikely friends travel the yellow brick road.'],
    ['Just So Stories', 'Rudyard Kipling', 1902, ['FICTION'], 'CHILDREN', 'BEGINNER', 5, 'Playful tales of how the leopard got its spots and more.'],
    ['The Tale of Peter Rabbit', 'Beatrix Potter', 1902, ['FICTION'], 'CHILDREN', 'EARLY_READER', 3, 'A mischievous rabbit sneaks into Mr. McGregor’s garden.'],
    ['Little Nemo in Slumberland', 'Winsor McCay', 1905, ['COMICS', 'FANTASY'], 'CHILDREN', 'BEGINNER', 6, 'Dream adventures drawn in glorious early newspaper comics.'],
    ["McGuffey's First Eclectic Reader", 'William Holmes McGuffey', 1836, ['EDUCATIONAL'], 'CHILDREN', 'EARLY_READER', 4, 'Short lessons for children learning to read.'],
    ['Heidi', 'Johanna Spyri', 1881, ['FICTION', 'CLASSICS'], 'CHILDREN', 'INTERMEDIATE', 8, 'An orphan brings warmth to her grandfather’s Alpine hut.'],
    ['Black Beauty', 'Anna Sewell', 1877, ['CLASSICS'], 'CHILDREN', 'INTERMEDIATE', 9, 'A horse tells the story of his life, kind owners and cruel ones.'],
    ['The Chemical History of a Candle', 'Michael Faraday', 1861, ['SCIENCE', 'EDUCATIONAL'], 'TEENS', 'ADVANCED', 11, 'Famous lectures that explain chemistry through a single flame.'],
    ['Treasure Island', 'Robert Louis Stevenson', 1883, ['ADVENTURE', 'CLASSICS'], 'TEENS', 'INTERMEDIATE', 11, 'Young Jim Hawkins, a treasure map and Long John Silver.'],
    ['The Adventures of Tom Sawyer', 'Mark Twain', 1876, ['ADVENTURE'], 'TEENS', 'INTERMEDIATE', 11, 'Mischief, friendship and a hidden treasure on the Mississippi.'],
    ['Little Women', 'Louisa May Alcott', 1868, ['CLASSICS', 'FICTION'], 'TEENS', 'INTERMEDIATE', 12, 'Four sisters grow up through hardship, ambition and love.'],
    ['Anne of Green Gables', 'L. M. Montgomery', 1908, ['FICTION'], 'TEENS', 'INTERMEDIATE', 11, 'An imaginative orphan wins over a quiet island town.'],
    ['The Secret Garden', 'Frances Hodgson Burnett', 1911, ['FICTION', 'CLASSICS'], 'TEENS', 'INTERMEDIATE', 10, 'A lonely girl brings a hidden garden — and a household — back to life.'],
    ['Around the World in Eighty Days', 'Jules Verne', 1872, ['ADVENTURE'], 'TEENS', 'INTERMEDIATE', 12, 'Phileas Fogg bets his fortune on a race around the globe.'],
    ['The Call of the Wild', 'Jack London', 1903, ['ADVENTURE'], 'TEENS', 'INTERMEDIATE', 12, 'A stolen dog learns to survive in the Yukon gold rush.'],
    ['Kim', 'Rudyard Kipling', 1901, ['ADVENTURE', 'CLASSICS'], 'TEENS', 'ADVANCED', 13, 'An orphan on the streets of Lahore joins a lama on a great journey.'],
    ['The Story of My Life', 'Helen Keller', 1903, ['BIOGRAPHY'], 'TEENS', 'INTERMEDIATE', 12, 'Helen Keller’s own account of learning to speak, read and write.'],
    ['Twenty Thousand Leagues Under the Seas', 'Jules Verne', 1870, ['ADVENTURE', 'SCIENCE'], 'TEENS', 'ADVANCED', 12, 'Aboard Captain Nemo’s submarine, the Nautilus.'],
    ['Pride and Prejudice', 'Jane Austen', 1813, ['CLASSICS', 'FICTION'], 'ADULTS', 'ADVANCED', null, 'Elizabeth Bennet and Mr. Darcy misjudge each other, wittily.'],
    ['The Adventures of Sherlock Holmes', 'Arthur Conan Doyle', 1892, ['MYSTERY'], 'ADULTS', 'INTERMEDIATE', null, 'Twelve cases for the world’s most famous consulting detective.'],
    ['The Hound of the Baskervilles', 'Arthur Conan Doyle', 1902, ['MYSTERY'], 'ADULTS', 'INTERMEDIATE', null, 'A spectral hound haunts a family on the moors.'],
    ['The Moonstone', 'Wilkie Collins', 1868, ['MYSTERY', 'CLASSICS'], 'ADULTS', 'ADVANCED', null, 'A cursed Indian diamond vanishes from an English country house.'],
    ['The Mysterious Affair at Styles', 'Agatha Christie', 1920, ['MYSTERY'], 'ADULTS', 'INTERMEDIATE', null, 'Hercule Poirot’s first case: a poisoning at a country manor.'],
    ['Self-Help', 'Samuel Smiles', 1859, ['SELF_HELP'], 'ADULTS', 'INTERMEDIATE', null, 'Stories of perseverance from inventors, artists and workers.'],
    ['The Autobiography of Benjamin Franklin', 'Benjamin Franklin', 1791, ['BIOGRAPHY'], 'ADULTS', 'ADVANCED', null, 'A printer’s path to science, statecraft and self-improvement.'],
    ['On the Origin of Species', 'Charles Darwin', 1859, ['SCIENCE'], 'ADULTS', 'ADVANCED', null, 'The book that set out evolution by natural selection.'],
    ['Gitanjali', 'Rabindranath Tagore', 1910, ['CLASSICS'], 'ADULTS', 'INTERMEDIATE', null, 'Song offerings from the Nobel-winning poet.'],
    ['Frankenstein', 'Mary Shelley', 1818, ['FICTION', 'CLASSICS'], 'ADULTS', 'ADVANCED', null, 'A scientist creates life and cannot escape what he has made.'],
    ['The Time Machine', 'H. G. Wells', 1895, ['FICTION', 'CLASSICS'], 'ADULTS', 'INTERMEDIATE', null, 'A Victorian inventor travels to the far future.'],
    ['Meditations', 'Marcus Aurelius', 180, ['SELF_HELP', 'CLASSICS'], 'ADULTS', 'ADVANCED', null, 'Private notes on calm, duty and a well-lived life.'],
    ['As a Man Thinketh', 'James Allen', 1903, ['SELF_HELP'], 'ADULTS', 'BEGINNER', null, 'A short essay on how thought shapes character.'],
    ['Relativity: The Special and General Theory', 'Albert Einstein', 1916, ['SCIENCE', 'EDUCATIONAL'], 'ADULTS', 'ADVANCED', null, 'Einstein explains relativity for the general reader.'],
  ];
  const authorIds = new Map<string, string>();
  for (const [, author] of books) {
    if (!authorIds.has(author)) authorIds.set(author, (await call<{ id: string }>(catalog.authors.create, { name: author })).id);
  }
  const publisherId = (await call<{ id: string }>(catalog.publishers.create, { name: 'Public domain edition (demo)' })).id;
  const indian = (await call<{ id: string }>(catalog.categories.create, { name: 'Indian authors' })).id;
  const picks = (await call<{ id: string }>(catalog.categories.create, { name: 'StoryMaze picks' })).id;
  const bookIds: { id: string; age: string }[] = [];
  for (const [i, [title, author, year, genres, ageGroup, readingLevel, minAge, synopsis]] of books.entries()) {
    const categoryIds = [...(['Vishnu Sharma', 'Rabindranath Tagore'].includes(author) ? [indian] : []), ...(i % 4 === 0 ? [picks] : [])];
    const { bookId } = await call<{ bookId: string }>(catalog.create, {
      title,
      authorIds: [authorIds.get(author)!],
      publisherId,
      categoryIds,
      language: 'en',
      genres,
      ageGroup,
      readingLevel,
      minAge,
      synopsis,
      publicationYear: year >= 1450 ? year : null,
      keywords: ['classic', 'demo'],
      replacementPriceMinor: 35000,
    });
    bookIds.push({ id: bookId, age: ageGroup });
  }

  // Shelves and copies: 2 of every title at Central, 1 of the first 12 at the franchise branch.
  const shelf: Record<string, string> = {};
  for (const [code, label, age] of [
    ['A-01', 'Children · bay 1', 'CHILDREN'],
    ['B-01', 'Teens · bay 1', 'TEENS'],
    ['C-01', 'Adults · bay 1', 'ADULTS'],
  ]) {
    shelf[age] = (await call<{ locationId: string }>(locations.create, { orgId: CORP, branchId: CENTRAL, code, label, kind: 'SHELF' })).locationId;
  }
  const codes: Record<string, string[]> = {};
  for (const b of bookIds) {
    codes[b.id] = (
      await call<{ codes: string[] }>(copies.acquire, { orgId: CORP, branchId: CENTRAL, bookId: b.id, quantity: 2, acquisitionCostMinor: 29900, condition: 'GOOD', locationId: shelf[b.age] })
    ).codes;
  }
  // A fresh delivery at Central still waiting to go on a shelf (Collection → Shelve books).
  for (const b of bookIds.slice(0, 3)) {
    await call(copies.acquire, { orgId: CORP, branchId: CENTRAL, bookId: b.id, quantity: 1, acquisitionCostMinor: 29900, condition: 'NEW' });
  }
  for (const b of bookIds.slice(0, 12)) {
    await call(copies.acquire, { orgId: FRAN, branchId: DEMO_FRANCHISE, bookId: b.id, quantity: 1, acquisitionCostMinor: 29900, condition: 'NEW' });
  }

  // Plans (versioned; prices in paise). Each plan offers billing options, and may run a discount.
  const inDays = (n: number) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
  const plan = async (orgId: string, name: string, prices: Record<string, number>, deposit: number, max: number, audiences: string[], discount: Record<string, unknown> | null = null) =>
    (
      await call<{ planId: string }>(plans.create, {
        orgId,
        name,
        options: Object.entries(prices).map(([duration, price]) => ({ duration, priceMinor: price * 100 })),
        depositMinor: deposit * 100,
        maxSimultaneousBooks: max,
        audiences,
        deliveryEligible: max >= 4,
        discount,
      })
    ).planId;
  const all = ['CHILDREN', 'TEENS', 'ADULTS'];
  const starter = await plan(CORP, 'Starter · 2 books', { MONTHLY: 299, QUARTERLY: 849, HALF_YEARLY: 1599, ANNUAL: 2999 }, 1000, 2, all);
  const learner = await plan(CORP, 'Learner · 4 books', { MONTHLY: 499, QUARTERLY: 1399, HALF_YEARLY: 2599, ANNUAL: 4799 }, 1500, 4, all, {
    type: 'PERCENT',
    value: 10,
    from: inDays(-3),
    to: inDays(45),
    durations: ['HALF_YEARLY', 'ANNUAL'],
    label: 'Festive 10% off',
  });
  await plan(CORP, 'Reader · 6 books', { QUARTERLY: 1899, ANNUAL: 6499 }, 2000, 6, all, { type: 'AMOUNT', value: 20000, from: inDays(-3), to: inDays(45), durations: [] });
  const little = await plan(CORP, 'Little Readers · 2 books', { MONTHLY: 199, QUARTERLY: 549 }, 500, 2, ['CHILDREN']);
  const franMonthly = await plan(FRAN, 'Starter · 2 books', { MONTHLY: 299, ANNUAL: 2999 }, 1000, 2, all);

  // Members, subscriptions (paid at the counter), loans and a reservation.
  const member = async (orgId: string, branchId: string, fullName: string, dob: string, phone: string, extra: Record<string, unknown> = {}) =>
    (await call<{ memberId: string }>(members.register, { orgId, homeBranchId: branchId, fullName, dob, phone, ...extra })).memberId;
  const subscribe = async (orgId: string, memberId: string, planId: string, duration = 'MONTHLY') => {
    const { subscriptionId, amountDue } = await call<{ subscriptionId: string; amountDue: { totalMinor: number } }>(subs.create, { orgId, memberId, planId, duration });
    await call(subs.recordOfflinePayment, { orgId, subscriptionId, method: 'OFFLINE_UPI', amountMinor: amountDue.totalMinor, reference: 'UPI-DEMO-0001' });
    return subscriptionId;
  };
  const issue = (memberId: string, barcodes: string[]) => call(circ.issue, { orgId: CORP, branchId: CENTRAL, memberId, barcodes });

  // Asha signs in to the member app as member@stories.test (linked by email on first visit; Kiran is her ward).
  const asha = await member(CORP, CENTRAL, 'Asha Rao', '1988-04-12', '9876500001', { email: 'member@stories.test' });
  await subscribe(CORP, asha, learner, 'QUARTERLY');
  await issue(asha, [codes[bookIds[23].id][0], codes[bookIds[12].id][0]]);
  const kiran = await member(CORP, CENTRAL, 'Kiran Rao', '2016-08-20', '', { guardianMemberId: asha, guardianRelationship: 'Mother' });
  await subscribe(CORP, kiran, little);
  await issue(kiran, [codes[bookIds[1].id][0]]);
  const ravi = await member(CORP, CENTRAL, 'Ravi Kumar', '1992-11-03', '9876500002');
  await subscribe(CORP, ravi, starter);
  await issue(ravi, [codes[bookIds[24].id][0]]);
  await call(res.place, { orgId: CORP, memberId: ravi, bookId: bookIds[23].id, branchId: CENTRAL }); // other copy → held
  const farah = await member(CORP, CENTRAL, 'Farah Khan', '1985-01-30', '9876500003');
  const farahSub = await subscribe(CORP, farah, starter);
  await issue(farah, [codes[bookIds[26].id][0]]);
  await db.doc(`orgs/${CORP}/subscriptions/${farahSub}`).update({ endAt: (await import('firebase-admin/firestore')).Timestamp.fromMillis(Date.now() - 86_400_000) });
  await sweep.expireDueSubscriptions();
  const neel = await member(CORP, CENTRAL, 'Neel Shah', '1999-06-15', '9876500004');
  await call(subs.create, { orgId: CORP, memberId: neel, planId: starter, duration: 'MONTHLY' }); // waiting for payment
  const fatima = await member(FRAN, DEMO_FRANCHISE, 'Fatima Sheikh', '1990-09-09', '9876500005');
  await subscribe(FRAN, fatima, franMonthly);

  await db.doc('seed/phase1').set({ at: FieldValue.serverTimestamp() });
  console.log(`Seeded ${books.length} books, ${books.length * 2 + 12} copies, 6 plans, 6 members with subscriptions, loans and a reservation.`);
}

// ---------------------------------------------------------------------------
// HRMS demo data (docs/HRMS.md): employee records for the seeded staff (the
// same backfill real organizations run once), designations, and one hire in
// onboarding. Runs once: guarded by seed/hr.

async function seedHr() {
  if ((await db.doc('seed/hr').get()).exists) {
    console.log('HR demo data already present (seed/hr).');
    return;
  }
  const { randomUUID } = await import('node:crypto');
  const emp = await import('../hr/employees.js');
  const settings = await import('../hr/settings.js');
  const saUid = (await auth.getUserByEmail('super@stories.test')).uid;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Callable = { run: (req: any) => unknown };
  const call = async <R>(fn: Callable, data: Record<string, unknown>): Promise<R> =>
    (await fn.run({
      data: { ...data, requestId: randomUUID() },
      auth: { uid: saUid, token: { email: 'super@stories.test', email_verified: true, auth_time: SEED_SIGN_IN } },
      rawRequest: {},
      acceptsStreaming: false,
    })) as R;

  const { created } = await call<{ created: number }>((await import('../hr/employeesBackfill.js')).backfill, { orgId: CORP });
  const titles: Record<string, string> = {};
  for (const name of ['Head of Operations', 'Finance Manager', 'HR Manager', 'Catalogue Manager', 'Branch Manager', 'Librarian', 'Delivery Executive', 'Library Assistant']) {
    titles[name] = (await call<{ designationId: string }>(settings.createDesignation, { orgId: CORP, name })).designationId;
  }
  const byEmail = async (email: string) => (await db.collection(`orgs/${CORP}/employees`).where('emailLower', '==', email).limit(1).get()).docs[0];
  const place: [string, string, string | null, string][] = [
    ['owner@stories.test', 'Branch Owner', CENTRAL, 'seed-dept-admin'],
    ['finance@stories.test', 'Finance Manager', null, 'seed-dept-admin'],
    ['hr@stories.test', 'HR Manager', null, 'seed-dept-admin'],
    ['catalogue@stories.test', 'Catalogue Manager', null, 'seed-dept-admin'],
    ['senior@stories.test', 'Senior Librarian', CENTRAL, 'seed-dept-circulation'],
    ['librarian@stories.test', 'Librarian', CENTRAL, 'seed-dept-circulation'],
    ['delivery@stories.test', 'Delivery Executive', CENTRAL, 'seed-dept-delivery'],
    ['employee@stories.test', 'Library Assistant', CENTRAL, 'seed-dept-circulation'],
  ];
  const managerId = (await byEmail('senior@stories.test'))?.id ?? null;
  for (const [email, title, branchId, departmentId] of place) {
    const rec = await byEmail(email);
    if (!rec) continue;
    await call(emp.update, {
      orgId: CORP,
      employeeId: rec.id,
      fullName: rec.get('fullName'),
      phone: '',
      branchId,
      departmentId,
      designationId: titles[title],
      managerId: branchId && rec.id !== managerId ? managerId : null,
      employmentType: 'FULL_TIME',
      joiningDate: '2025-04-01',
      effectiveDate: '2025-04-01',
    });
  }
  const { employeeId } = await call<{ employeeId: string }>(emp.create, {
    orgId: CORP,
    fullName: 'Nikhil Joshi',
    email: 'nikhil@stories.test',
    phone: '9876500010',
    branchId: CENTRAL,
    departmentId: 'seed-dept-circulation',
    designationId: titles['Library Assistant'],
    managerId,
    employmentType: 'FULL_TIME',
    // Joined this month: onboarding still open, and not in last month's payroll (which the demo prepares).
    joiningDate: `${new Date().toISOString().slice(0, 8)}01`,
  });
  await call(emp.transition, { orgId: CORP, employeeId, transition: 'START_ONBOARDING' });
  await call(emp.checkItem, { orgId: CORP, employeeId, list: 'onboarding', key: 'offer-letter', done: true });

  // Documents: verified ones for the branch manager (one driving licence expiring soon), one awaiting verification.
  const docs = await import('../hr/documents.js');
  const pdf = Buffer.from('%PDF-1.4\n% StoryMaze demo document\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n').toString('base64');
  const inDays = (n: number) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
  const manager = await byEmail('senior@stories.test');
  if (manager) {
    for (const [typeId, extra] of [
      ['pan-card', { number: 'ABCPM1234K' }],
      ['aadhaar', {}],
      ['driving-licence', { expiresOn: inDays(12), number: 'KA01 20200012345' }],
    ] as const) {
      await call(docs.upload, { orgId: CORP, employeeId: manager.id, typeId, fileName: `${typeId}.pdf`, content: pdf, ...extra });
    }
  }
  await call(docs.upload, { orgId: CORP, employeeId, typeId: 'pan-card', fileName: 'pan.pdf', content: pdf, number: 'ABCNJ5678L' });
  const delivery = await byEmail('delivery@stories.test');
  const deliveryUid = delivery?.get('uid') as string | undefined;
  if (delivery && deliveryUid) {
    // Uploaded by the employee themselves, so it waits for HR.
    await (docs.upload as unknown as Callable).run({
      data: { orgId: CORP, employeeId: delivery.id, typeId: 'driving-licence', fileName: 'licence.pdf', content: pdf, expiresOn: inDays(400), requestId: randomUUID() },
      auth: { uid: deliveryUid, token: { email: 'delivery@stories.test', email_verified: true, auth_time: SEED_SIGN_IN } },
      rawRequest: {},
      acceptsStreaming: false,
    });
  }

  // Attendance: two shifts, holidays, last month's register for Central (not yet finalized) and a correction to decide.
  const schedule = await import('../hr/schedule.js');
  const att = await import('../hr/attendance.js');
  const rules = await import('../hr/attendanceRules.js');
  const morning = (await call<{ shiftId: string }>(schedule.saveShift, { orgId: CORP, name: 'Morning', start: '09:30', end: '18:00', breakMinutes: 30, graceMinutes: 10 })).shiftId;
  await call(schedule.saveShift, { orgId: CORP, name: 'Evening', start: '13:00', end: '21:30', breakMinutes: 30, graceMinutes: 10 });
  const year = new Date().getFullYear();
  for (const [date, name] of [
    [`${year}-01-26`, 'Republic Day'],
    [`${year}-08-15`, 'Independence Day'],
    [`${year}-10-02`, 'Gandhi Jayanti'],
    [`${year}-11-08`, 'Diwali'],
  ]) {
    await call(schedule.saveHoliday, { orgId: CORP, date, name });
  }
  const today = rules.businessDate(Date.now());
  const [ty, tm] = today.slice(0, 7).split('-').map(Number);
  const lastMonth = `${tm === 1 ? ty - 1 : ty}-${String(tm === 1 ? 12 : tm - 1).padStart(2, '0')}`;
  const workdays = rules.datesOfMonth(lastMonth).filter((d) => rules.weekdayOf(d) !== 'MON');
  for (const email of ['senior@stories.test', 'librarian@stories.test', 'delivery@stories.test', 'employee@stories.test']) {
    const e = await byEmail(email);
    if (!e) continue;
    await call(schedule.assignShift, { orgId: CORP, employeeId: e.id, shiftId: morning, weeklyOffs: null });
    for (const [i, day] of workdays.slice(0, 12).entries()) {
      // Mostly on time, a late start every fifth day, one short day.
      const checkIn = i % 5 === 4 ? '09:52' : '09:2' + (i % 10);
      const checkOut = i === 7 ? '14:10' : '18:0' + (i % 10);
      await call(att.adjust, { orgId: CORP, employeeId: e.id, date: day, checkIn, checkOut, reason: 'Opening register (demo data)' });
    }
  }
  const lata = await byEmail('librarian@stories.test');
  const lataUid = lata?.get('uid') as string | undefined;
  if (lataUid) {
    await (att.requestCorrection as unknown as Callable).run({
      data: { orgId: CORP, date: workdays[13], checkIn: '09:30', checkOut: '18:00', reason: 'Forgot to check in', requestId: randomUUID() },
      auth: { uid: lataUid, token: { email: 'librarian@stories.test', email_verified: true, auth_time: SEED_SIGN_IN } },
      rawRequest: {},
      acceptsStreaming: false,
    });
  }

  await db.doc('seed/hr').set({ at: FieldValue.serverTimestamp() });
  console.log(`Seeded ${created} employee records, ${Object.keys(titles).length} designations, one hire in onboarding, employee documents, shifts, holidays and last month's attendance.`);
}

// ---------------------------------------------------------------------------
// Leave demo data (docs/HRMS.md §9): this year's credits so far, an opening
// earned-leave balance, a request waiting for the branch manager and someone
// on approved leave. Runs once: guarded by seed/leave.

async function seedLeave() {
  if ((await db.doc('seed/leave').get()).exists) {
    console.log('Leave demo data already present (seed/leave).');
    return;
  }
  const { randomUUID } = await import('node:crypto');
  const leave = await import('../hr/leave.js');
  const rules = await import('../hr/attendanceRules.js');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Callable = { run: (req: any) => unknown };
  const as = async <R>(email: string, fn: Callable, data: Record<string, unknown>): Promise<R> => {
    const uid = (await auth.getUserByEmail(email)).uid;
    return (await fn.run({
      data: { ...data, requestId: randomUUID() },
      auth: { uid, token: { email, email_verified: true, auth_time: SEED_SIGN_IN } },
      rawRequest: {},
      acceptsStreaming: false,
    })) as R;
  };
  const byEmail = async (email: string) => (await db.collection(`orgs/${CORP}/employees`).where('emailLower', '==', email).limit(1).get()).docs[0];

  const today = rules.businessDate(Date.now());
  const year = today.slice(0, 4);
  for (let m = 1; m <= Number(today.slice(5, 7)); m++) await leave.accrueMonth(CORP, `${year}-${String(m).padStart(2, '0')}`);
  const assistant = await byEmail('employee@stories.test');
  if (assistant) await as('super@stories.test', leave.adjust, { orgId: CORP, employeeId: assistant.id, typeId: 'earned', year, days: 6, reason: 'Opening balance carried from the old register' });

  // The first working days from `start` (skipping Central's weekly off and holidays): tries a few starts.
  const tryApply = async (email: string, data: Record<string, unknown>, from: number, span: number) => {
    for (let k = from; k < from + 7; k++) {
      const d = (n: number) => rules.businessDate(Date.now() + n * 86_400_000);
      if (d(k).slice(0, 4) !== year || d(k + span - 1).slice(0, 4) !== year) continue;
      try {
        return await as<{ leaveId: string }>(email, leave.apply, { ...data, from: d(k), to: d(k + span - 1) });
      } catch {
        // A weekly off or holiday: try the next day.
      }
    }
    return null;
  };
  await tryApply('employee@stories.test', { orgId: CORP, typeId: 'casual', reason: 'Sister’s wedding' }, 7, 2);
  const away = await tryApply('delivery@stories.test', { orgId: CORP, typeId: 'sick', reason: 'Fever' }, 0, 1);
  if (away) await as('senior@stories.test', leave.decide, { orgId: CORP, leaveId: away.leaveId, decision: 'APPROVE' });

  await db.doc('seed/leave').set({ at: FieldValue.serverTimestamp() });
  console.log('Seeded leave credits for the year, an opening balance, a leave request to decide and approved sick leave.');
}

// ---------------------------------------------------------------------------
// Payroll demo data (docs/HRMS.md §10): salaries for the staff, TDS for the
// branch manager, and last month's Central payroll prepared and submitted by
// HR, waiting for Finance to approve. Finalizing the month first decides the
// attendance correction left by the HR seed. Runs once: guarded by seed/payroll.

async function seedPayroll() {
  if ((await db.doc('seed/payroll').get()).exists) {
    console.log('Payroll demo data already present (seed/payroll).');
    return;
  }
  const { randomUUID } = await import('node:crypto');
  const pay = await import('../hr/payroll.js');
  const att = await import('../hr/attendance.js');
  const rules = await import('../hr/attendanceRules.js');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Callable = { run: (req: any) => unknown };
  /** Commands need a requestId; queries take none. */
  const as = async <R>(email: string, fn: Callable, data: Record<string, unknown>, isCommand = true): Promise<R> => {
    const uid = (await auth.getUserByEmail(email)).uid;
    return (await fn.run({
      data: isCommand ? { ...data, requestId: randomUUID() } : data,
      auth: { uid, token: { email, email_verified: true, auth_time: SEED_SIGN_IN } },
      rawRequest: {},
      acceptsStreaming: false,
    })) as R;
  };
  const byEmail = async (email: string) => (await db.collection(`orgs/${CORP}/employees`).where('emailLower', '==', email).limit(1).get()).docs[0];
  const pay3 = (basic: number, hra: number, special: number) => [
    { code: 'BASIC', name: 'Basic', amount: basic },
    { code: 'HRA', name: 'House rent allowance', amount: hra },
    { code: 'SPECIAL', name: 'Special allowance', amount: special },
  ];
  const salaries: [string, number, number, number][] = [
    ['owner@stories.test', 60000, 24000, 16000],
    ['finance@stories.test', 45000, 18000, 12000],
    ['hr@stories.test', 40000, 16000, 9000],
    ['catalogue@stories.test', 30000, 12000, 8000],
    ['senior@stories.test', 22000, 8800, 6200],
    ['librarian@stories.test', 11000, 4400, 2600],
    ['delivery@stories.test', 9000, 3600, 2400],
    ['employee@stories.test', 10000, 4000, 2000],
  ];
  for (const [email, basic, hra, special] of salaries) {
    const e = await byEmail(email);
    if (e)
      await as('super@stories.test', pay.saveSalary, {
        orgId: CORP,
        employeeId: e.id,
        effectiveFrom: '2025-04',
        earnings: pay3(basic, hra, special),
        pf: true,
        esi: true,
        pt: true,
        reason: 'Salary on joining',
      });
  }

  const today = rules.businessDate(Date.now());
  const [ty, tm] = today.slice(0, 7).split('-').map(Number);
  const lastMonth = `${tm === 1 ? ty - 1 : ty}-${String(tm === 1 ? 12 : tm - 1).padStart(2, '0')}`;
  const manager = await byEmail('senior@stories.test');
  if (manager)
    await as('hr@stories.test', pay.setInputs, { orgId: CORP, employeeId: manager.id, month: lastMonth, tds: 1200, otherEarnings: [{ name: 'Festival bonus', amount: 3000 }], otherDeductions: [] });

  const waiting = await db.collection(`orgs/${CORP}/attendanceCorrections`).where('month', '==', lastMonth).where('status', '==', 'PENDING').get();
  for (const c of waiting.docs) await as('senior@stories.test', att.decideCorrection, { orgId: CORP, correctionId: c.id, decision: 'APPROVE', note: '' });
  await as('hr@stories.test', att.finalize, { orgId: CORP, month: lastMonth, branchId: CENTRAL }, false);
  await as('hr@stories.test', pay.prepare, { orgId: CORP, month: lastMonth, branchId: CENTRAL }, false);
  await as('hr@stories.test', pay.submit, { orgId: CORP, month: lastMonth, branchId: CENTRAL });

  await db.doc('seed/payroll').set({ at: FieldValue.serverTimestamp() });
  console.log(`Seeded salaries, TDS for the senior librarian, and ${lastMonth} payroll for Central waiting for Finance to approve.`);
}

// ---------------------------------------------------------------------------
// Home delivery demo (docs/DELIVERY.md): Central delivers (own rider and other
// couriers; no courier API key in the demo), and Asha has an exchange booked.
// Runs once: guarded by seed/delivery.

async function seedDelivery() {
  if ((await db.doc('seed/delivery').get()).exists) {
    console.log('Delivery demo data already present (seed/delivery).');
    return;
  }
  const { randomUUID } = await import('node:crypto');
  const settings = await import('../delivery/settings.js');
  const orders = await import('../delivery/orders.js');
  const { istDate } = await import('../delivery/model.js');
  const saUid = (await auth.getUserByEmail('super@stories.test')).uid;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Callable = { run: (req: any) => unknown };
  const call = async <R>(fn: Callable, data: Record<string, unknown>): Promise<R> =>
    (await fn.run({
      data: { ...data, requestId: randomUUID() },
      auth: { uid: saUid, token: { email: 'super@stories.test', email_verified: true, auth_time: SEED_SIGN_IN } },
      rawRequest: {},
      acceptsStreaming: false,
    })) as R;

  await call(settings.saveSettings, {
    orgId: CORP,
    branchId: CENTRAL,
    enabled: true,
    feeMinor: 4000,
    pincodes: [],
    slots: ['10:00–13:00', '16:00–19:00'],
    location: { lat: 12.9716, lng: 77.5946 },
    methods: { OWN: true, MANUAL: true },
    couriers: {},
  });
  const asha = (await db.collection(`orgs/${CORP}/members`).where('email', '==', 'member@stories.test').limit(1).get()).docs[0];
  const loan = asha && (await db.collection(`orgs/${CORP}/loans`).where('memberId', '==', asha.id).where('status', '==', 'ACTIVE').limit(1).get()).docs[0];
  if (asha && loan) {
    await call(orders.create, {
      orgId: CORP,
      branchId: CENTRAL,
      memberId: asha.id,
      kind: 'EXCHANGE',
      date: istDate(1),
      slot: '16:00–19:00',
      address: { line1: '21 Lavelle Road', line2: 'Ashok Nagar', landmark: 'Near the post office', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001', geo: { lat: 12.9719, lng: 77.5965 } },
      note: 'Two picture books for Kiran, please',
      holdIds: [],
      collectLoanIds: [loan.id],
    });
  }
  await db.doc('seed/delivery').set({ at: FieldValue.serverTimestamp() });
  console.log('Seeded home delivery for Central (fee Rs. 40, two slots) and an exchange booked for Asha.');
}
