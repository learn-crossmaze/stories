// StoryMaze Cloud Functions. Every action goes through core/callable.ts
// (auth → validation → permission → transaction + audit → idempotency).
//
// Code is organized by domain, one folder each: platform, organization,
// catalogue, inventory, members, billing, circulation, delivery, hr, insights,
// training, feedback, reviews, records, enquiries, cashbook, expenses, purchasing, invoices, hiring, upkeep, checklists,
// circulars, assets, imports (and messaging, site).
// Each domain's index.ts lists its actions, and routes.ts says where each action is, for the
// one deployed function `api` (core/router.ts): one Cloud Run service that any
// call from any screen keeps warm, instead of several that each go cold on their own.
// The app calls it with `{ action: 'books-create', ... }`.
//
// Loading on first use (docs/ARCHITECTURE.md): the deploy's discovery step loads this file to learn which functions
// exist, and gives up after 10 seconds. So this file imports only firebase-functions, core/options.ts, core/router.ts
// and routes.ts, which load nothing more when read (`npm run functions:package`, in CI, loads this file as discovery
// does and refuses anything else): each function loads its own code on its first call. firebase-functions/v2/firestore
// still loads the Firestore SDK for the two senders' triggers, most of what discovery reads, so tools/publish.mjs
// keeps discovery's limit at 60 seconds. `api` loads the domain of the action
// called; a webhook, job or sender its own domain; all of them the notification channels (routes.ts `channels`).
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { onRequest, type Request } from 'firebase-functions/v2/https';
import { setGlobalOptions } from 'firebase-functions/v2/options';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { JOB_OPTIONS, REGION, SEALING_KEY } from './core/options.js';
import { router } from './core/router.js';
import { channels, lookupAction, lookupLegacy } from './routes.js';

setGlobalOptions({ region: REGION, maxInstances: 5 });

/**
 * A function's code, loaded on its first call (with the notification channels), each call measured as `name` for
 * Master control → Speed (core/perf.ts; a job writes its figures at once, its instance may stop before another run).
 * Code that fails to load fails the call: a trigger's or job's run fails (and is logged), an HTTP function answers 500.
 */
function lazily<A extends unknown[]>(name: string, run: (...args: A) => Promise<unknown>, flush: 'due' | 'now' = 'due') {
  return async (...args: A): Promise<void> => {
    const [{ timed }] = await Promise.all([import('./core/perf.js'), channels()]);
    await timed(name, () => run(...args), { flush });
  };
}

/** The HTTP response, as an HTTP function's handler gets it. */
type HttpResponse = Parameters<Parameters<typeof onRequest>[0]>[1];

/** `lazily` for an HTTP function: its answer waits until the call's figures are written, when a write is due (core/perf.ts timedAnswer). */
function answering(name: string, run: (req: Request, res: HttpResponse) => Promise<unknown>) {
  return async (req: Request, res: HttpResponse): Promise<void> => {
    const [{ timedAnswer }] = await Promise.all([import('./core/perf.js'), channels()]);
    await timedAnswer(name, res, () => run(req, res));
  };
}

// Each function scales on its own, up to its own cap, and they all draw on one regional Cloud Run CPU quota.
// The public website and the webhooks take traffic nobody here controls (crawlers, a campaign, a burst of
// retries), so their caps keep a spike's cost and share of that quota small and leave room for `api`, which
// staff need. Webhooks are light and retried by their senders when refused; the site functions sit behind
// the CDN and serve a cached snapshot, so a few instances absorb a lot. Each webhook checks the call with the
// branch's sealed secret, so it is bound to the sealing key (core/secrets.ts); the site functions read no secret.
const WEBHOOK = { region: REGION, maxInstances: 3, secrets: [SEALING_KEY] };
const SITE = { region: REGION, maxInstances: 5 };
/** Every job runs in India time with room for a full sweep (core/options.ts). */
const JOB = { region: REGION, timeZone: 'Asia/Kolkata', ...JOB_OPTIONS };

/** Every action of every domain. 512MiB because one instance may hold all of them (the default 256MiB is tight). */
export const api = router(lookupAction, { memory: '512MiB', maxInstances: 10 });

// The seven routers the app called before `api`. Kept for one release, serving the same actions as `api` (routes.ts),
// so browser tabs still open on the older app and a web build that is ahead of or behind the backend keep working
// (apps/web/src/data/api.ts ROUTERS names them; test/unit/routers.test.ts checks it). Remove them in a later release.
/** Platform and organization administration. */
export const admin = router(lookupLegacy('admin'));
/** Shared catalogue (head office). */
export const catalogue = router(lookupLegacy('catalogue'));
/** Physical copies and shelf locations. */
export const inventory = router(lookupLegacy('inventory'));
/** Members, guardians and member self-service. */
export const members = router(lookupLegacy('members'));
/** Plans, subscriptions, counter and online payments, the deposit ledger. */
export const billing = router(lookupLegacy('billing'));
/** Issue, return, exchange, reservations, transfers and home delivery. */
export const circulation = router(lookupLegacy('circulation'));
/** Staff HRMS (docs/HRMS.md). */
export const hr = router(lookupLegacy('hr'));

/** Razorpay webhook (payment_link.paid, qr_code.credited); URL per branch: …/razorpayWebhook?o=<orgId>&b=<branchId>. */
export const razorpayWebhook = onRequest(
  WEBHOOK,
  // The shop's payments come through the same webhook (core/gateways.ts): its module is loaded to apply them.
  answering('webhook:razorpay', async (req, res) => {
    const [billing] = await Promise.all([import('./billing/index.js'), import('./shop/index.js')]);
    return billing.handleRazorpayWebhook(req, res);
  }),
);

/** WhatsApp (Meta) webhook: delivery updates and STOP replies; URL per branch: …/whatsappWebhook?o=<orgId>&b=<branchId>. */
export const whatsappWebhook = onRequest(
  WEBHOOK,
  answering('webhook:whatsapp', async (req, res) => (await import('./messaging/index.js')).handleWhatsAppWebhook(req, res)),
);

/** Facebook and Instagram lead ads (docs/ENQUIRIES.md §7); URL per organization: …/metaLeadsWebhook?o=<orgId>. */
export const metaLeadsWebhook = onRequest(
  WEBHOOK,
  answering('webhook:metaLeads', async (req, res) => (await import('./enquiries/index.js')).handleMetaLeadsWebhook(req, res)),
);

/** Courier status updates for home delivery (Porter…); URL per branch: …/deliveryWebhook?o=<orgId>&b=<branchId>&t=<token>. */
export const deliveryWebhook = onRequest(
  WEBHOOK,
  answering('webhook:delivery', async (req, res) => (await import('./delivery/index.js')).handleDeliveryWebhook(req, res)),
);

// The website's own data and forms, and the feedback page's (measured apart for Master control → Speed).
const siteData = answering('site:public', async (req, res) => (await import('./site/public.js')).handleSitePublic(req, res));
const feedbackPage = answering('site:feedback', async (req, res) => (await import('./feedback/public.js')).handleFeedbackPublic(req, res));
const offerPage = answering('site:offer', async (req, res) => (await import('./hr/offerPublic.js')).handleOfferPublic(req, res));
const joinPage = answering('site:join', async (req, res) => (await import('./hr/joiningPublic.js')).handleJoinPublic(req, res));
const referPage = answering('site:refer', async (req, res) => (await import('./enquiries/index.js')).handleReferPublic(req, res));
const verifyPage = answering('site:verify', async (req, res) => (await import('./memberLetters/index.js')).handleVerifyPublic(req, res));

/**
 * Public website data (apps/site): branches, plans and prices; served as /api/public on the website through a Hosting
 * rewrite. Also the website's forms and taps, both apps' browser error reports (/api/client-error, on both sites), the
 * feedback page's forms and answers (/api/feedback), the offer page's letter and answer (/api/offer), the joining page's form and uploads (/api/join), the referral
 * page's (/api/refer) and the check of a member letter or certificate (/api/verify), joined here so the site module
 * needn't import feedback, HR, enquiries or member letters.
 */
export const sitePublic = onRequest(SITE, (req, res) => {
  const path = (req.path || req.url || '').split('?')[0];
  if (path.endsWith('/api/feedback')) return feedbackPage(req, res);
  if (path.endsWith('/api/offer')) return offerPage(req, res);
  if (path.endsWith('/api/join')) return joinPage(req, res);
  if (path.endsWith('/api/refer')) return referPage(req, res);
  if (path.endsWith('/api/verify')) return verifyPage(req, res);
  return siteData(req, res);
});

/**
 * The check-in kiosk page's calls (/api/kiosk on the console's site, app.storymaze.in, through a Hosting rewrite):
 * what a kiosk shows and the check-ins at it (hr/kioskPublic.ts; docs/HRMS.md §8). Bound to the sealing key: the
 * kiosk's key is kept sealed and PINs as keyed digests. Capped like a webhook: it answers devices, not staff browsers.
 */
export const kiosk = onRequest(
  WEBHOOK,
  answering('kiosk:public', async (req, res) => (await import('./hr/kioskPublic.js')).handleKioskPublic(req, res)),
);

/** The website's server-rendered pages (blog, branch pages, About, previews): /blog/**, /branches/*, /about, /preview/** through Hosting rewrites. */
export const sitePages = onRequest(
  SITE,
  answering('site:pages', async (req, res) => (await import('./site/pages.js')).handleSitePages(req, res)),
);

/** Sends each queued WhatsApp message (orgs/{o}/whatsappOutbox); opens the branch's sealed token. */
export const whatsapp = {
  send: onDocumentCreated(
    { document: 'orgs/{orgId}/whatsappOutbox/{id}', region: REGION, retry: false, secrets: [SEALING_KEY] },
    lazily('send:whatsapp', async (e) => (await import('./messaging/index.js')).sendWhatsApp(e.params.orgId, e.params.id)),
  ),
};

/**
 * Enquiries (docs/ENQUIRIES.md §4): each new website submission; a membership enquiry becomes an enquiry by itself where
 * the Enquiries module is On at its branch and the branch's setting says so (else staff make it from Submissions).
 */
export const enquiries = {
  fromWebsite: onDocumentCreated(
    { document: 'siteSubmissions/{id}', region: REGION, retry: false },
    lazily('trigger:enquiriesFromWebsite', async (e) => (await import('./enquiries/index.js')).takeInSubmission(e.params.id)),
  ),
};

/**
 * Imports from an old system (docs/IMPORT.md §6): each task document runs one slice of a batch's check, import or
 * rollback, and queues the next; the maintenance job queues a batch again whose slice stopped half way.
 */
export const imports = {
  work: onDocumentCreated(
    { document: 'orgs/{orgId}/importTasks/{id}', region: REGION, retry: false, timeoutSeconds: 120, memory: '512MiB' },
    lazily('trigger:imports', async (e) => (await import('./imports/index.js')).runImportTask(e.params.orgId, e.params.id), 'now'),
  ),
};

/** Sends each queued email (orgs/{o}/emailOutbox; docs/EMAIL.md); opens the sealed API key. */
export const email = {
  send: onDocumentCreated(
    { document: 'orgs/{orgId}/emailOutbox/{id}', region: REGION, retry: false, secrets: [SEALING_KEY] },
    lazily('send:email', async (e) => (await import('./messaging/index.js')).sendEmail(e.params.orgId, e.params.id)),
  ),
};

/**
 * Scheduled jobs (idempotent). `maintenance` finishes interrupted work: claims syncs, steps after a commit, WhatsApp
 * and email sends and their retries (platform/maintenance.ts). `paymentsNightly` asks Razorpay about payments and refunds its webhooks may have
 * missed; it opens each branch's sealed Razorpay key. `dailySummaries` writes each staff member's daily summary before
 * 10 am, and `summaryEmails` queues the email of each still unread at 11 am (docs/INSIGHTS.md §6; the email outbox's
 * sender opens the key, not the job).
 */
export const scheduled = {
  /** Hourly: ends terms, then queues renewal reminders for the scheduled hour. */
  expireSubscriptions: onSchedule(
    { schedule: 'every 60 minutes', ...JOB },
    lazily('job:expireSubscriptions', async (e) => (await import('./billing/index.js')).expireSubscriptions(e.scheduleTime), 'now'),
  ),
  expireHolds: onSchedule(
    { schedule: 'every 15 minutes', ...JOB },
    lazily('job:expireHolds', async () => (await import('./circulation/index.js')).expireHolds(), 'now'),
  ),
  expireDocuments: onSchedule(
    { schedule: 'every day 00:30', ...JOB },
    lazily('job:expireDocuments', async () => (await import('./hr/index.js')).expireDocuments(), 'now'),
  ),
  accrueLeave: onSchedule(
    { schedule: 'every day 00:45', ...JOB },
    lazily('job:accrueLeave', async () => (await import('./hr/index.js')).accrueLeave(), 'now'),
  ),
  // Reporting lines' reminders and escalations, and resignations whose last working day has passed (docs/HRMS.md §15–16).
  staffHourly: onSchedule(
    { schedule: 'every 60 minutes', ...JOB },
    lazily('job:staffHourly', async () => (await import('./hr/index.js')).staffHourly(), 'now'),
  ),
  maintenance: onSchedule(
    { schedule: 'every 15 minutes', ...JOB, secrets: [SEALING_KEY] },
    lazily('job:maintenance', async () => (await import('./platform/maintenance.js')).runMaintenance(), 'now'),
  ),
  paymentsNightly: onSchedule(
    { schedule: 'every day 02:10', ...JOB, secrets: [SEALING_KEY] },
    lazily('job:paymentsNightly', async () => (await import('./billing/index.js')).paymentsNightly(), 'now'),
  ),
  /** Every hour: follow-up reminders (from 9 am India time) and Facebook leads to fetch again (docs/ENQUIRIES.md). */
  enquiries: onSchedule(
    { schedule: 'every 60 minutes', ...JOB, secrets: [SEALING_KEY] },
    lazily('job:enquiries', async () => (await import('./enquiries/index.js')).runEnquiriesJob(), 'now'),
  ),
  /** 09:20 India time: bills due soon or overdue, to those who pay each branch's bills (docs/EXPENSES.md). */
  billsDue: onSchedule(
    { schedule: 'every day 09:20', ...JOB },
    lazily('job:billsDue', async () => (await import('./expenses/index.js')).runBillsDueJob(), 'now'),
  ),
  /**
   * 08:40 India time: the branches' morning (docs/BRANCH_OPS.md): upkeep tasks overdue, checklists missed the day
   * before, circulars still to acknowledge, warranties and AMCs about to end, and cash held too long or too much at a
   * branch (docs/CASHBOOK.md), and in the days before the 7th, TDS still to deposit (docs/TDS.md). Each part is gated by
   * its own module.
   */
  branchMorning: onSchedule(
    { schedule: 'every day 08:40', ...JOB },
    lazily(
      'job:branchMorning',
      async () => {
        const [upkeep, checklists, circulars, assets, cash, tds] = await Promise.all([
          import('./upkeep/index.js'),
          import('./checklists/index.js'),
          import('./circulars/index.js'),
          import('./assets/index.js'),
          import('./cashbook/index.js'),
          import('./tds/index.js'),
        ]);
        // One part failing leaves the others to finish; the run then fails with its error (and is logged).
        const parts = await Promise.allSettled([upkeep.runUpkeepJob(), checklists.runChecklistsJob(), circulars.runCircularsJob(), assets.runAssetsJob(), cash.runCashHeldJob(), tds.runTdsDueJob()]);
        const failed = parts.find((p): p is PromiseRejectedResult => p.status === 'rejected');
        if (failed) throw failed.reason;
      },
      'now',
    ),
  ),
  /** 09:45 India time: everyone's summary, ready for 10 am. */
  dailySummaries: onSchedule(
    { schedule: 'every day 09:45', ...JOB },
    lazily('job:dailySummaries', async () => (await import('./insights/index.js')).buildDailySummaries(), 'now'),
  ),
  /** 11:00 India time (insights/summary.ts EMAIL_HOUR): the email of each summary still unread, once. */
  summaryEmails: onSchedule(
    { schedule: 'every day 11:00', ...JOB },
    lazily('job:summaryEmails', async () => (await import('./insights/index.js')).emailDailySummaries(), 'now'),
  ),
  /** 09:25 India time: partner tie-ups due for renewal, and those whose date passed unrenewed (docs/PARTNERS.md §4). */
  partners: onSchedule(
    { schedule: 'every day 09:25', ...JOB },
    lazily('job:partners', async () => (await import('./partners/index.js')).runPartnersJob(), 'now'),
  ),
  /** 09:15 India time: the day's birthday wishes, where an organization switched them on (records/birthdays.ts). */
  birthdayWishes: onSchedule(
    { schedule: 'every day 09:15', ...JOB },
    lazily('job:birthdayWishes', async () => (await import('./records/index.js')).sendBirthdayWishes(), 'now'),
  ),
  /** 03:20 India time: event albums past the organization's keeping time archived, lapsed photo passes cleared (docs/ALBUMS.md §5). */
  albums: onSchedule(
    { schedule: 'every day 03:20', ...JOB },
    lazily('job:albums', async () => (await import('./albums/index.js')).runAlbumsJob(), 'now'),
  ),
  /** Every hour: items that fell to their low-stock level, to those who look after the branch's stock (docs/STOCK.md §5). */
  stock: onSchedule(
    { schedule: 'every 60 minutes', ...JOB },
    lazily('job:stock', async () => (await import('./stock/index.js')).runStockJob(), 'now'),
  ),
  /**
   * Every 15 minutes: check-in kiosks quiet during opening hours, to those who look after the branch's kiosks, and
   * kiosk scan photos past their 40 days deleted (docs/HRMS.md §8).
   */
  kiosks: onSchedule(
    { schedule: 'every 15 minutes', ...JOB },
    lazily('job:kiosks', async () => (await import('./hr/index.js')).kioskWatch(), 'now'),
  ),
  /** Every 15 minutes: shop payments the webhook missed, lapsed holds, orders on deliveries and refunds (docs/SHOP.md §5); asks Razorpay. */
  shop: onSchedule(
    { schedule: 'every 15 minutes', ...JOB, secrets: [SEALING_KEY] },
    lazily('job:shop', async () => (await import('./shop/index.js')).runShopJob(), 'now'),
  ),
};
