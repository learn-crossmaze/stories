// Stories Cloud Functions. Every action goes through core/callable.ts
// (auth → validation → permission → transaction + audit → idempotency).
//
// Code is organized by domain, one folder each: platform, organization,
// catalogue, inventory, members, billing, circulation, hr. Each domain's
// index.ts lists its actions, and routes.ts joins them into the one deployed
// function `api` (core/router.ts): one Cloud Run service that any call from any
// screen keeps warm, instead of several that each go cold on their own.
// The app calls it with `{ action: 'books-create', ... }`.
import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';

import { expireSubscriptions, handleRazorpayWebhook, paymentsNightly } from './billing/index.js';
import { expireHolds } from './circulation/index.js';
import { REGION } from './core/firebase.js';
import { SEALING_KEY } from './core/secrets.js';
import { handleDeliveryWebhook } from './delivery/index.js';
import { handleFeedbackPublic } from './feedback/index.js';
import { router } from './core/router.js';
import { accrueLeave, expireDocuments } from './hr/index.js';
import { dailySummaries } from './insights/index.js';
import { handleWhatsAppWebhook, sendWhatsApp } from './messaging/index.js';
import { maintenance } from './platform/maintenance.js';
import { API_ROUTES, ROUTES } from './routes.js';
import { handleSitePages } from './site/pages.js';
import { handleSitePublic } from './site/public.js';

setGlobalOptions({ region: REGION, maxInstances: 5 });

// Each function scales on its own, up to its own cap, and they all draw on one regional Cloud Run CPU quota.
// The public website and the webhooks take traffic nobody here controls (crawlers, a campaign, a burst of
// retries), so their caps keep a spike's cost and share of that quota small and leave room for `api`, which
// staff need. Webhooks are light and retried by their senders when refused; the site functions sit behind
// the CDN and serve a cached snapshot, so a few instances absorb a lot. Each webhook checks the call with the
// branch's sealed secret, so it is bound to the sealing key (core/secrets.ts); the site functions read no secret.
const WEBHOOK = { region: REGION, maxInstances: 3, secrets: [SEALING_KEY] };
const SITE = { region: REGION, maxInstances: 5 };

/** Every action of every domain. 512MiB because one instance now holds all of them (the default 256MiB is tight). */
export const api = router(API_ROUTES, { memory: '512MiB', maxInstances: 10 });

// The seven routers the app called before `api`. Kept for one release, serving the same actions as `api` (routes.ts),
// so browser tabs still open on the older app and a web build that is ahead of or behind the backend keep working
// (apps/web/src/data/api.ts ROUTERS names them; test/unit/routers.test.ts checks it). Remove them in a later release.
/** Platform and organization administration. */
export const admin = router(ROUTES.admin);
/** Shared catalogue (head office). */
export const catalogue = router(ROUTES.catalogue);
/** Physical copies and shelf locations. */
export const inventory = router(ROUTES.inventory);
/** Members, guardians and member self-service. */
export const members = router(ROUTES.members);
/** Plans, subscriptions, counter and online payments, the deposit ledger. */
export const billing = router(ROUTES.billing);
/** Issue, return, exchange, reservations, transfers and home delivery. */
export const circulation = router(ROUTES.circulation);
/** Staff HRMS (docs/HRMS.md). */
export const hr = router(ROUTES.hr);

/** Razorpay webhook (payment_link.paid, qr_code.credited); URL per branch: …/razorpayWebhook?o=<orgId>&b=<branchId>. */
export const razorpayWebhook = onRequest(WEBHOOK, (req, res) => handleRazorpayWebhook(req, res).then(() => undefined));

/** WhatsApp (Meta) webhook: delivery updates and STOP replies; URL per branch: …/whatsappWebhook?o=<orgId>&b=<branchId>. */
export const whatsappWebhook = onRequest(WEBHOOK, (req, res) => handleWhatsAppWebhook(req, res).then(() => undefined));

/** Courier status updates for home delivery (Porter…); URL per branch: …/deliveryWebhook?o=<orgId>&b=<branchId>&t=<token>. */
export const deliveryWebhook = onRequest(WEBHOOK, (req, res) => handleDeliveryWebhook(req, res).then(() => undefined));

/**
 * Public website data (apps/site): branches, plans and prices; served as /api/public on the website through a Hosting
 * rewrite. Also the website's forms and taps, both apps' browser error reports (/api/client-error, on both sites), and
 * the feedback page's forms and answers (/api/feedback, joined here so the site module needn't import feedback).
 */
export const sitePublic = onRequest(SITE, (req, res) =>
  (req.path || req.url || '').split('?')[0].endsWith('/api/feedback') ? handleFeedbackPublic(req, res) : handleSitePublic(req, res),
);

/** The website's server-rendered pages (blog, branch pages, About, previews): /blog/**, /branches/*, /about, /preview/** through Hosting rewrites. */
export const sitePages = onRequest(SITE, (req, res) => handleSitePages(req, res));

/** Sends each queued WhatsApp message (orgs/{o}/whatsappOutbox). */
export const whatsapp = { send: sendWhatsApp };

/**
 * Scheduled jobs (idempotent). `maintenance` finishes interrupted work: claims syncs, steps after a commit, WhatsApp
 * sends and their retries. `paymentsNightly` asks Razorpay about payments and refunds its webhooks may have missed.
 * `dailySummaries` writes each staff member's daily summary before 10 am (docs/INSIGHTS.md).
 */
export const scheduled = { expireSubscriptions, expireHolds, expireDocuments, accrueLeave, maintenance, paymentsNightly, dailySummaries };
