// Errors people meet in the browser apps (the staff console and the member app), reported by
// apps/web/src/shared/reportError.ts as POST /api/client-error: a Hosting rewrite to the sitePublic function on both
// sites, so the request is same-origin and the CSP's connect-src 'self' covers it. Each report becomes one Cloud Error
// Reporting event, grouped by app and build, next to the server's own errors.
//
// Anyone can call it, so nothing in a report is trusted: it is checked, cut to size, masked again (the browser masks
// first) and counted against hourly limits per visitor and for everyone together (core/limits.ts). The answer is
// always 204, whatever happened, so a caller learns nothing from it; nothing is stored but the limit counters.
import { logger } from 'firebase-functions';
import type { Request } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { type Limit, take, visitorKey } from '../core/limits.js';

/** Reports kept per clock hour: from one visitor (their claimed address), and from everyone together. */
export const CLIENT_ERROR_LIMITS = { perVisitor: 30, all: 600 } as const;
/** The counter of the cap on everyone together. */
export const CLIENT_ERROR_KEYS = { all: 'client-error:all' } as const;

/** The service each app's errors are grouped under in Error Reporting. */
export const CLIENT_SERVICES = { staff: 'stories-staff', member: 'stories-member' } as const;

const STACK_LINES = 12;

/**
 * What the browser sends. Keys this version does not know are dropped rather than refused (z.object, not
 * strictObject): a newer app still gets its error reported by an older server.
 */
const report = z.object({
  app: z.enum(['staff', 'member']),
  /** "TypeError: x is undefined". */
  message: z.string().trim().min(1).max(1000),
  stack: z.string().max(8000).default(''),
  /** The route's pattern ("/members/:id"), never the address itself. */
  route: z.string().trim().max(300).default(''),
  /** The build the browser runs (the stories-build meta tag), so an error is tied to the code that threw it. */
  build: z.string().trim().max(80).default(''),
  /** Where the app caught it: "boundary", "unhandled", "load"… */
  where: z.string().trim().max(60).default(''),
});
export type ClientErrorReport = z.infer<typeof report>;

/**
 * Text with what could identify a person or open something taken out: the query and fragment of any address, email
 * addresses, ids and tokens (long runs of letters and digits), and long numbers (phones, Aadhaar). A stack's line and
 * column numbers (after a colon) stay.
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
 * A route as a pattern: no query or fragment, and any segment that looks like an id or a number becomes ":id". A
 * splat ("*", the rest of a path no page pattern names) stays, so "/ops/*" is not logged as "/ops/".
 */
export function maskRoute(route: string): string {
  const path = route.split(/[?#]/)[0] || '/';
  const looksLikeId = (s: string) => /\d/.test(s) && (/^\d+$/.test(s) || s.length >= 12 || /^[A-Z]{1,4}-?\d+/.test(s));
  const segment = (s: string) => {
    if (s === '*') return s;
    if (s.startsWith(':')) return s.replace(/[^\w:]/g, '').slice(0, 30);
    return looksLikeId(s) || s.includes('@') ? ':id' : s.replace(/[^\w.-]/g, '').slice(0, 40);
  };
  return (
    '/' +
    path
      .split('/')
      .filter(Boolean)
      .slice(0, 8)
      .map(segment)
      // A segment of nothing but other characters says nothing: dropped rather than logged as an empty one.
      .filter(Boolean)
      .join('/')
  );
}

/** The report as it is logged: masked, the stack cut to its first lines. */
export function cleanReport(r: ClientErrorReport) {
  const stack = maskText(r.stack).split('\n').slice(0, STACK_LINES).join('\n');
  const message = maskText(r.message).slice(0, 500);
  return {
    app: r.app,
    message,
    stack,
    route: maskRoute(r.route),
    build: r.build.replace(/[^\w.:-]/g, '').slice(0, 40) || 'unknown',
    where: r.where.replace(/[^\w.:-]/g, '').slice(0, 40),
  };
}

type Res = { status: (n: number) => Res; set: (k: string, v: string) => Res; send: (b?: unknown) => void };

const parseBody = (req: Request): unknown => {
  const b = req.body as unknown;
  // sendBeacon sends text/plain (a JSON content type would need a preflight in some browsers).
  if (typeof b === 'string') return JSON.parse(b) as unknown;
  if (Buffer.isBuffer(b)) return JSON.parse(b.toString('utf8')) as unknown;
  return b;
};

/** POST /api/client-error. */
export async function handleClientError(req: Request, res: Res) {
  if (req.method !== 'POST') return res.status(405).set('Allow', 'POST').send('method not allowed');
  const done = () => res.status(204).set('Cache-Control', 'no-store').send();
  let body: unknown;
  try {
    body = parseBody(req);
  } catch {
    return done();
  }
  const parsed = report.safeParse(body);
  if (!parsed.success) return done();
  const limits: Limit[] = [
    { key: `client-error:visitor:${visitorKey(req, 'client-error')}`, max: CLIENT_ERROR_LIMITS.perVisitor },
    { key: CLIENT_ERROR_KEYS.all, max: CLIENT_ERROR_LIMITS.all },
  ];
  try {
    if (await take(limits)) return done();
  } catch (e) {
    // Many reports at once contend for the shared counter; dropping a few is fine, an error is not.
    logger.warn('client error report not counted', { error: e instanceof Error ? e.message : String(e) });
    return done();
  }
  const r = cleanReport(parsed.data);
  const service = CLIENT_SERVICES[r.app];
  // logger.error would put this function's own stack in the message; Error Reporting is told about the browser's
  // instead: a ReportedErrorEvent, with the browser's stack (grouped by it) and where in the app it happened (needed
  // when the stack is empty or in a format Error Reporting does not read).
  logger.write({
    severity: 'ERROR',
    message: r.stack ? (r.stack.startsWith(r.message) ? r.stack : `${r.message}\n${r.stack}`) : r.message,
    '@type': 'type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent',
    serviceContext: { service, version: r.build },
    context: {
      httpRequest: { url: r.route, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 200) },
      reportLocation: { filePath: r.route, lineNumber: 0, functionName: r.where || 'browser' },
    },
    clientError: { app: r.app, route: r.route, build: r.build, where: r.where },
  });
  return done();
}
