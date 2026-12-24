// The browser checks' own additions to the demo data (`npm run e2e`, `npm run a11y`, `npm run reads`; tools/browser.mjs,
// docs/TESTING.md). Run after `npm run seed`, inside the emulators that tools/browser.mjs starts.
//
// Every module is switched On for both organizations, so every page of the console is opened, new ones included
// (a new module is Off on the live project until a Super Admin switches it on, docs/MODULE_SWITCHES.md). Then one
// record of each kind the demo data has none of and the console has a page for (tools/lib/browser.mjs RECORD_KINDS),
// at Central, so `npm run a11y` opens each record page: an album published to the branch's members, a feedback form,
// an enquiry, an expense, a vendor and a purchase order, a partner, an upkeep task, a checklist run, an asset, an
// incident, a job opening with an application and an interview the Branch Owner takes, a circular, and the website's offer, job, blog post and testimonial.
// Through the real actions (the `api` function, as the console calls it), as the Super Admin, like the rest of the
// seed; each only while its collection is empty, so running it again changes nothing.
//
// Safety: as seed.ts, it refuses anything but local emulators and the `demo-storymaze` project.

process.env.GCLOUD_PROJECT = 'demo-storymaze';
for (const name of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
  if (!/^(?:localhost|127\.0\.0\.1):\d+$/.test(process.env[name] ?? '')) throw new Error(`Refusing to seed: ${name} must name a local emulator.`);
}

// The commands key their stored results with the emulators' sealing key (functions/.secret.local), as in seed.ts.
{
  const { readFileSync } = await import('node:fs');
  const key = /^STORIES_SEALING_KEY=(.+)$/m.exec(readFileSync(new URL('../../.secret.local', import.meta.url), 'utf8'))?.[1]?.trim();
  if (!key) throw new Error('No emulator sealing key in functions/.secret.local (tools/emulator-key.mjs makes one).');
  process.env.STORIES_SEALING_KEY = key;
}

const { randomUUID } = await import('node:crypto');
const { auth, db } = await import('../core/firebase.js');
const { api } = await import('../index.js');
const { MODULE_KEYS, moduleDef } = await import('../core/modules.js');
const modules = await import('../organization/modules.js');

const saUid = (await auth.getUserByEmail('super@stories.test')).uid;
type Callable = { run: (req: unknown) => unknown };
const call = async (fn: Callable, data: Record<string, unknown>) =>
  fn.run({
    data: { ...data, requestId: randomUUID() },
    // seed.ts's own sign-in (SEED_SIGN_IN), for which the seeded Super Admin passed the second step.
    auth: { uid: saUid, token: { email: 'super@stories.test', email_verified: true, auth_time: 1 } },
    rawRequest: {},
    acceptsStreaming: false,
  });

// Head office's own modules (the website, the print kit) are switched by head office alone (organization/modules.ts).
for (const [orgId, headOffice] of [
  ['seed-corporate', true],
  ['seed-franchise', false],
] as const) {
  const states = Object.fromEntries(MODULE_KEYS.filter((k) => headOffice || !moduleDef(k).headOffice).map((k) => [k, 'ON']));
  await call(modules.set as unknown as Callable, { orgId, branchId: null, states });
}
console.log(`Switched every module On (${MODULE_KEYS.length}) for both demo organizations.`);

const CORP = 'seed-corporate';
const CENTRAL = 'seed-central';
/** An action as the console calls it, as the Super Admin; `orgId` is head office's unless the action names none. */
const act = async <R = Record<string, string>>(action: string, data: Record<string, unknown>, orgId: string | null = CORP) =>
  (await call(api as unknown as Callable, { action, ...(orgId ? { orgId } : {}), ...data })) as R;
/** Makes a record with `make` while `collection` has none. */
async function once(label: string, collection: string, make: () => Promise<unknown>) {
  if (!(await db.collection(collection).limit(1).get()).empty) return;
  await make();
  console.log(`  made ${label}`);
}
const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const inDays = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
// Files small enough for a seed that the actions still accept: their first bytes say what they are.
const JPEG = (size: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, 7)]).toString('base64');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]).toString('base64');
const PDF = Buffer.from('%PDF-1.4\n% a demo bill\n').toString('base64');
const org = `orgs/${CORP}`;

console.log('One record of each kind the console has a page for:');
await once('an event photo album, published', `${org}/albums`, async () => {
  const { albumId } = await act('albums-save', { branchId: CENTRAL, title: 'Storytime in the garden', eventDate: inDays(-7), description: 'Saturday storytime under the neem tree.' });
  await act('albums-addPhoto', { albumId, image: JPEG(4000), thumb: JPEG(500), width: 1600, height: 1200, caption: 'Listening to the story' });
  await act('albums-publish', { albumId, planIds: [] });
});
await once('a feedback form, published', `${org}/feedbackForms`, async () => {
  const { formId } = await act('feedback-saveForm', {
    title: 'How are we doing?',
    intro: 'Two minutes, please.',
    branchIds: [CENTRAL],
    audience: 'ANYONE',
    questions: [
      { kind: 'RATING', label: 'How was your visit?' },
      { kind: 'TEXT', label: 'Anything else?', required: false },
    ],
  });
  await act('feedback-publish', { formId });
});
await once('an enquiry', `${org}/enquiries`, () => act('enquiries-create', { branchId: CENTRAL, source: 'WALK_IN', name: 'Meera Pillai', phone: '98765 11111' }));
await once('an expense', `${org}/expenses`, () =>
  act('expenses-save', {
    branchId: CENTRAL,
    kind: 'EXPENSE',
    categoryId: 'stationery',
    vendor: 'Corner stationers',
    description: 'Printer paper',
    billDate: today,
    amountMinor: 120000,
    file: { fileName: 'bill.pdf', content: PDF },
    submit: true,
  }),
);
await once('a vendor and a purchase order', `${org}/purchaseOrders`, async () => {
  const { vendorId } = await act('vendors-save', { name: 'Lotus Book Distributors', contactName: 'Ravi', phone: '98765 43210', email: 'orders@lotus.test', pan: 'AAAPL1234C', paymentTermsDays: 30 });
  // Something other than a book: the demo titles have no ISBN, which a book line needs to be received by.
  await act('purchasing-save', { branchId: CENTRAL, vendorId, orderDate: today, submit: true, lines: [{ kind: 'OTHER', title: 'Book covering film, 10 rolls', quantity: 2, unitPriceMinor: 45000 }] });
});
await once('a partner', `${org}/partners`, () =>
  act('partners-save', {
    name: 'Greenwood High School',
    kind: 'SCHOOL',
    code: 'GREENWOOD',
    branchId: CENTRAL,
    terms: { discountBps: 1000 },
    startDate: inDays(-30),
    renewalDate: inDays(335),
    contact: { name: 'Mrs Lata Menon', phone: '+91 98450 12345', email: 'office@greenwood.test' },
  }),
);
await once('an upkeep task', `${org}/upkeepTasks`, () =>
  act('upkeep-report', { branchId: CENTRAL, title: 'Leaking tap in the washroom', where: 'Staff washroom', urgency: 'HIGH', photo: { fileName: 'leak.png', content: PNG } }),
);
await once('a checklist run', `${org}/checklistRuns`, async () => {
  const { checklistId } = await act('checklists-saveTemplate', {
    checklistId: null,
    branchId: CENTRAL,
    name: 'Opening',
    kind: 'OPENING',
    items: [
      { label: 'Lights and fans switched on', needsPhoto: false },
      { label: 'Reading area clean', needsPhoto: false },
    ],
  });
  const { scheduleId } = await act('checklists-saveSchedule', { branchId: CENTRAL, scheduleId: null, checklistId, frequency: 'DAILY', dueBy: '23:59' });
  await act('checklists-start', { scheduleId });
});
await once('an asset', `${org}/assets`, () =>
  act('assets-save', {
    assetId: null,
    branchId: CENTRAL,
    name: 'Counter PC',
    category: 'PC',
    serial: 'SN-001',
    purchase: { date: inDays(-200), priceMinor: 4500000, vendorId: null, vendorName: 'Probe Computers', invoiceNumber: 'PC-1001' },
  }),
);
await once('an incident', `${org}/incidents`, () =>
  act('incidents-record', {
    branchId: CENTRAL,
    occurredOn: inDays(-2),
    occurredAt: '16:30',
    place: 'Children’s reading room',
    kind: 'INJURY',
    severity: 'MEDIUM',
    people: [{ kind: 'VISITOR', name: 'A visiting parent' }],
    description: 'A child slipped near the low shelves and grazed a knee.',
    actionTaken: 'First aid given at the desk.',
  }),
);
await once('a job opening with an application and an interview', `${org}/jobApplications`, async () => {
  const { openingId } = await act('hiring-saveOpening', { branchId: CENTRAL, title: 'Children’s librarian', positions: 1 });
  const { applicationId } = await act('hiring-addApplication', { openingId, name: 'Meera Iyer', phone: '+91 98765 43210', email: 'meera@example.test' });
  // An interview with the Branch Owner on the panel: the menu offers "My interviews" only to people who interview,
  // and the Branch Owner is one of the two whose menus `npm run a11y` opens.
  await act('hiring-move', { applicationId, to: 'SHORTLISTED' });
  const ownerUid = (await auth.getUserByEmail('owner@stories.test')).uid;
  const at = new Date(Date.parse(`${inDays(2)}T05:30:00Z`)).toISOString();
  await act('hiring-bookInterview', { applicationId, at, place: 'StoryMaze Central, first floor', interviewerUids: [ownerUid] });
});
await once('a circular', `${org}/circulars`, () =>
  act('circulars-save', {
    circularId: null,
    title: 'Leave policy for next year',
    body: 'From January, casual leave is credited monthly.',
    audience: { branchIds: [], roles: [], departmentIds: [] },
    ackBy: null,
    publish: true,
  }),
);
// The website's own content belongs to no organization.
await once('a website offer', 'sitePromotions', () =>
  act('site-save', { kind: 'promotion', draft: { title: 'New year offer', message: 'One month free', startOn: today, endOn: inDays(10), placement: 'BAR' } }, null),
);
await once('a website job', 'siteJobs', () =>
  act('site-save', { kind: 'job', draft: { title: 'Librarian', location: 'StoryMaze Central', overview: 'Help readers find books.', responsibilities: ['Run storytime'] } }, null),
);
await once('a website blog post', 'sitePosts', () =>
  act('site-save', { kind: 'post', draft: { title: 'Ten books for rainy days', slug: 'ten-books-for-rainy-days', summary: 'Cosy reads.', design: 'BOOKLIST', intro: 'When it pours, read.' } }, null),
);
await once('a website testimonial', 'siteTestimonials', () =>
  act('site-save', { kind: 'testimonial', draft: { quote: 'My daughter reads a book a day now!', name: 'Meera S.', detail: 'Member since 2026' } }, null),
);
process.exit(0);
