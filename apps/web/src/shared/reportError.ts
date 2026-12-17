import { matchRoutes, type RouteObject } from 'react-router';

import { ApiError, type ApiReason } from '../data/api';
import { readBuild } from './buildInfo';

// Client error reporting. Every unexpected failure the app sees goes through
// reportError(): the route error screen, failed reads (useAsync), failed
// actions that aren't a server's user-facing answer (useSubmit, useAction),
// and uncaught errors and promise rejections.
//
// A report is logged to the console as one structured object and kept in a
// small in-memory buffer (recentErrors()). In production builds the staff
// console and the member app also send it to the server (`sendErrorsToServer`,
// called at startup): POST /api/client-error, which logs it to Cloud Error
// Reporting (functions/src/platform/clientErrors.ts). Only faults go there, not
// the answers the app expects (`isFault`: the server's refusals, a lost
// connection). What leaves the browser is masked: no addresses with their query,
// emails, ids or long numbers, the route's pattern rather than its address, and
// the stack's first lines only.

export interface ErrorReport {
  at: string;
  /** Where it was caught: 'route', 'load', 'action', 'window', 'promise'… */
  source: string;
  name: string;
  message: string;
  /** Firebase / server code, when there is one. */
  code?: string;
  stack?: string;
  url: string;
  context?: Record<string, unknown>;
}

type Sink = (report: ErrorReport, error: unknown) => void;

const consoleSink: Sink = (report) => console.error('[stories] error', report);

let sink: Sink = consoleSink;

/** Replaces where reports go (tests; or a real sink at startup). Returns the previous one. */
export function setErrorSink(next: Sink): Sink {
  const previous = sink;
  sink = next;
  return previous;
}

const LIMIT = 50;
const buffer: ErrorReport[] = [];

/** The latest reports, oldest first (at most 50). */
export const recentErrors = (): readonly ErrorReport[] => buffer;

function describe(error: unknown): Pick<ErrorReport, 'name' | 'message' | 'code' | 'stack'> {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return { name: error.name, message: error.message, code: typeof code === 'string' ? code : undefined, stack: error.stack };
  }
  if (error && typeof error === 'object') {
    const { status, statusText, data } = error as { status?: unknown; statusText?: unknown; data?: unknown };
    // A route error response (404 etc.).
    if (typeof status === 'number') return { name: 'Response', message: `${status} ${String(statusText ?? '')}`.trim(), code: String(status), stack: typeof data === 'string' ? data : undefined };
  }
  return { name: typeof error, message: String(error) };
}

let last: { key: string; at: number } | null = null;
/** Sends a report to the server, once `sendErrorsToServer` was called. */
let server: ((report: ErrorReport, error: unknown) => void) | null = null;

/** Records an unexpected failure. Never throws. */
export function reportError(error: unknown, source: string, context?: Record<string, unknown>): ErrorReport | null {
  try {
    const report: ErrorReport = {
      at: new Date().toISOString(),
      source,
      ...describe(error),
      url: typeof location === 'undefined' ? '' : location.pathname,
      ...(context && { context }),
    };
    // The same failure reported twice in a row (StrictMode effects, a retry loop) counts once.
    const key = `${source}|${report.name}|${report.message}`;
    const now = Date.now();
    if (last && last.key === key && now - last.at < 2000) return null;
    last = { key, at: now };
    buffer.push(report);
    if (buffer.length > LIMIT) buffer.shift();
    sink(report, error);
    server?.(report, error);
    return report;
  } catch {
    return null;
  }
}

let installed = false;

/** Reports uncaught errors and unhandled promise rejections (once per page). */
export function installGlobalErrorReporting(target: Window = window) {
  if (installed) return;
  installed = true;
  target.addEventListener('error', (e) => {
    // Failed <script>/<img> loads arrive here too, without an error object.
    reportError(e.error ?? e.message, 'window', e.filename ? { file: e.filename, line: e.lineno, column: e.colno } : undefined);
  });
  target.addEventListener('unhandledrejection', (e) => reportError(e.reason, 'promise'));
}

// ------------------------------------------------------------------ to the server

/** What the server is sent (functions/src/platform/clientErrors.ts checks and masks it again). */
export interface ClientErrorBody {
  app: 'staff' | 'member';
  message: string;
  stack: string;
  route: string;
  build: string;
  where: string;
}

/** The endpoint, on the same site as each app (a Hosting rewrite to the sitePublic function). */
export const CLIENT_ERROR_URL = '/api/client-error';
/** Reports one page load sends at most: an error in a loop must not flood the server, or use the visitor's limit. */
export const MAX_SENT_PER_PAGE = 5;
const STACK_LINES = 10;

/**
 * Text with what could identify a person or open something taken out, before it leaves the browser: the query and
 * fragment of any address, email addresses, ids and tokens (long runs of letters and digits), long numbers (phones,
 * Aadhaar). A stack's line and column numbers (after a colon) stay. The server masks the same again.
 */
export function maskText(text: string): string {
  return text
    .replace(/(https?:\/\/[^\s?#()'"]+)[?#][^\s()'":]*/g, '$1')
    .replace(/[^\s@()<>'"]+@[^\s@()<>'"]+\.[A-Za-z]{2,}/g, '<email>')
    .replace(/[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, '<token>')
    .replace(/[A-Za-z0-9_-]{20,}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '<id>' : m))
    .replace(/(?<![\w:.])\+?\d[\d -]{4,}\d(?!\w)/g, (m) => (m.replace(/\D/g, '').length >= 6 ? '<number>' : m));
}

/**
 * The route a path is on, as its pattern ("/members/:memberId"): the app's own routes say which segments are ids.
 * A path they don't match keeps only segments that look like words.
 */
export function routePattern(routes: RouteObject[], pathname: string, basename = ''): string {
  const matches = matchRoutes(routes, pathname, basename || undefined);
  if (matches?.length) {
    const pattern = matches.reduce((at, m) => {
      const path = m.route.path;
      if (!path) return at;
      return path.startsWith('/') ? path : `${at.replace(/\/$/, '')}/${path}`;
    }, '');
    return `${basename}${pattern || '/'}`;
  }
  const words = pathname
    .split(/[?#]/)[0]
    .split('/')
    .filter(Boolean)
    .map((s) => (/^[a-z][a-z-]*$/i.test(s) && s.length < 30 ? s : ':id'));
  return `/${words.join('/')}`;
}

/**
 * Route patterns the app's route table does not hold: pages declared by a part of the app loaded later, in a <Routes>
 * of its own (the staff console's pages, admin/AdminApp.tsx, sit under the table's "/ops/*"). The most specific
 * pattern that matches a path names it.
 */
const laterRoutes: RouteObject[] = [];

/** Adds the patterns of pages that a lazily loaded part of the app declares (see `laterRoutes`). */
export function addRoutePatterns(patterns: readonly string[]) {
  const known = new Set(laterRoutes.map((r) => r.path));
  for (const path of patterns) if (!known.has(path)) laterRoutes.push({ path });
}

/**
 * Server answers that are a fault in Stories even so: an error on the server's side, an action that checked nothing,
 * an answer the app could not read, or an action the deployed server does not have (the app is newer).
 */
const FAULT_REASONS: ReadonlySet<ApiReason> = new Set<ApiReason>(['INTERNAL', 'NO_ACCESS_CHECK', 'UNKNOWN', 'SERVER_OUTDATED']);
/** Firebase codes for a connection that failed (Firestore, Functions, Auth, Storage), whatever navigator.onLine says. */
const CONNECTION_CODE = /(^|\/)(unavailable|deadline-exceeded|network-request-failed|retry-limit-exceeded)$/;

/**
 * Whether a failure is worth the server's error reports. The server's own answers (no permission, not found, too
 * many tries, a business rule; an ApiError) and a lost connection are what the app expects and tells the person
 * about: sent, they would hide real faults behind the per-page budget and the site-wide hourly cap. A plain "Failed to
 * fetch" is still sent: it is also what a request the page's CSP blocks looks like.
 */
export function isFault(error: unknown): boolean {
  if (error instanceof ApiError) return FAULT_REASONS.has(error.reason);
  const code = (error as { code?: unknown } | null)?.code;
  return !(typeof code === 'string' && CONNECTION_CODE.test(code));
}

/** The body sent for a report. */
export function clientErrorBody(report: ErrorReport, app: ClientErrorBody['app'], route: string, build: string): ClientErrorBody {
  const message = maskText(`${report.name}: ${report.message}`).slice(0, 500);
  const stack = maskText(report.stack ?? '')
    .split('\n')
    .slice(0, STACK_LINES)
    .join('\n')
    .slice(0, 4000);
  return { app, message, stack, route, build, where: report.source.slice(0, 60) };
}

/** Posts a body; sendBeacon outlives a page that is closing (its text/plain needs no preflight), else fetch. */
function post(body: string) {
  if (typeof navigator !== 'undefined' && navigator.sendBeacon?.(CLIENT_ERROR_URL, body)) return;
  void fetch(CLIENT_ERROR_URL, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => undefined);
}

/**
 * From now on, reports also go to the server: faults only (`isFault`), each different failure once, at most
 * MAX_SENT_PER_PAGE per page load, and none while the device is offline (the failure is likely the connection).
 * `routes` (and `basename`) give the route patterns, with those added later by `addRoutePatterns`; `send` is for tests.
 */
export function sendErrorsToServer({ app, routes, basename = '', send = post }: { app: ClientErrorBody['app']; routes: RouteObject[]; basename?: string; send?: (body: string) => void }) {
  const sent = new Set<string>();
  server = (report, error) => {
    if (sent.size >= MAX_SENT_PER_PAGE) return;
    if (!isFault(error)) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const route = routePattern([...routes, ...laterRoutes], typeof location === 'undefined' ? '/' : location.pathname, basename);
    const body = clientErrorBody(report, app, route, readBuild().id);
    const key = `${body.where}|${body.message}|${body.stack.split('\n')[1] ?? ''}`;
    if (sent.has(key)) return;
    sent.add(key);
    send(JSON.stringify(body));
  };
}

/** Stops sending (tests). */
export function stopSendingErrors() {
  server = null;
}
