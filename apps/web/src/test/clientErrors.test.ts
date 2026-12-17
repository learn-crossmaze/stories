import type { RouteObject } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type ClientErrorBody, clientErrorBody, type ErrorReport, MAX_SENT_PER_PAGE, maskText, reportError, routePattern, sendErrorsToServer, setErrorSink, stopSendingErrors,
} from '../shared/reportError';

// What the browser apps send to the server's error reports (POST /api/client-error): masked, each failure once, a
// few per page load at most, with the route's pattern, the build and the app.
const routes: RouteObject[] = [
  {
    path: '/',
    children: [
      { index: true },
      { path: 'members', children: [{ index: true }, { path: ':memberId', children: [{ path: 'edit' }] }] },
      { path: '/settings/branches/:branchId' },
      { path: '*' },
    ],
  },
];

let sent: ClientErrorBody[];
let restore: ReturnType<typeof setErrorSink>;
const boom = (message: string) => {
  const e = new TypeError(message);
  e.stack = `TypeError: ${message}\n    at MemberCard (https://app.stories.test/assets/Members-Bx7kQ2aZ.js?v=1:1:5321)\n${Array.from({ length: 20 }, (_, i) => `    at f${i} (https://app.stories.test/assets/index.js:1:${i})`).join('\n')}`;
  return e;
};

beforeEach(() => {
  sent = [];
  restore = setErrorSink(() => undefined);
  document.head.querySelector('meta[name="stories-build"]')?.remove();
  document.head.insertAdjacentHTML('beforeend', '<meta name="stories-build" content="0123456789ab" data-commit="" data-built-at="">');
  history.replaceState(null, '', '/members/Xk3PqR8sT1uVw2Yz9aBc/edit?tab=loans');
  sendErrorsToServer({ app: 'staff', routes, send: (body) => sent.push(JSON.parse(body) as ClientErrorBody) });
});
afterEach(() => {
  stopSendingErrors();
  setErrorSink(restore);
});

describe('sending browser errors to the server', () => {
  it('sends the app, the route’s pattern, the build and a masked message and stack', () => {
    reportError(boom('No member 9876543210 (asha@example.com)'), 'boundary');
    expect(sent).toHaveLength(1);
    const [body] = sent;
    expect(body).toMatchObject({ app: 'staff', route: '/members/:memberId/edit', build: '0123456789ab', where: 'boundary', message: 'TypeError: No member <number> (<email>)' });
    expect(body.stack.split('\n')).toHaveLength(10);
    expect(body.stack).toContain('at MemberCard (https://app.stories.test/assets/Members-Bx7kQ2aZ.js:1:5321)');
    expect(JSON.stringify(body)).not.toMatch(/Xk3PqR8sT1uVw2Yz9aBc|tab=loans|9876543210|asha@/);
  });

  it('sends each failure once, and a few per page load at most', () => {
    reportError(boom('Same thing'), 'load');
    reportError(boom('Something else'), 'load');
    reportError(boom('Same thing'), 'load');
    expect(sent.map((b) => b.message)).toEqual(['TypeError: Same thing', 'TypeError: Something else']);
    for (let n = 0; n < 10; n++) reportError(boom(`Failure ${n}`), 'action');
    expect(sent).toHaveLength(MAX_SENT_PER_PAGE);
  });

  it('sends nothing while the device is offline', () => {
    const online = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    try {
      reportError(boom('Failed to fetch'), 'load');
    } finally {
      delete (navigator as { onLine?: boolean }).onLine;
      if (online) Object.defineProperty(Navigator.prototype, 'onLine', online);
    }
    expect(sent).toHaveLength(0);
  });

  it('names routes by their pattern, in the member app under its base', () => {
    expect(routePattern(routes, '/members/abc123def456ghi')).toBe('/members/:memberId');
    expect(routePattern(routes, '/settings/branches/b1')).toBe('/settings/branches/:branchId');
    expect(routePattern(routes, '/')).toBe('/');
    const member: RouteObject[] = [{ path: '/', children: [{ path: 'loans/:loanId' }] }];
    expect(routePattern(member, '/account/loans/L-0001', '/account')).toBe('/account/loans/:loanId');
    // A path no route matches keeps only its words.
    expect(routePattern([{ path: '/members' }], '/members/12345/x9y8z7')).toBe('/members/:id/:id');
  });

  it('masks what could identify a person, and keeps what finds the fault', () => {
    expect(maskText('GET https://x.test/a?phone=98765&t=1#y failed: +91 72599 21508')).toBe('GET https://x.test/a failed: <number>');
    expect(maskText('    at f (https://x.test/assets/index-Bx7kQ2aZ.js:1:123456)')).toBe('    at f (https://x.test/assets/index-Bx7kQ2aZ.js:1:123456)');
    const report: ErrorReport = { at: '', source: 'promise', name: 'Error', message: 'x'.repeat(900), url: '/' };
    expect(clientErrorBody(report, 'member', '/account', '').message).toHaveLength(500);
  });
});
