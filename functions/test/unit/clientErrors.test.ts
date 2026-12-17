import { describe, expect, it } from 'vitest';

import { visitorKey } from '../../src/core/limits.js';
import { cleanReport, maskRoute, maskText } from '../../src/platform/clientErrors.js';

// What a browser error report keeps once the server has masked it (platform/clientErrors.ts): enough to find the
// fault, nothing that identifies a person or opens anything.
describe('masking a browser error report', () => {
  it('takes out emails, phone and Aadhaar numbers, ids, tokens and the query of addresses', () => {
    expect(maskText('No member asha.rao@example.com with phone +91 72599 21508')).toBe('No member <email> with phone <number>');
    expect(maskText('Aadhaar 1234 5678 9012 is taken')).toBe('Aadhaar <number> is taken');
    expect(maskText('Missing doc members/Xk3PqR8sT1uVw2Yz9aBc')).toBe('Missing doc members/<id>');
    expect(maskText('Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOjEyMzR9.c2lnbmF0dXJlMTIzNDU2Nzg5')).toBe('Bearer <token>');
    expect(maskText('GET https://app.stories.test/members/find?phone=9876543210&t=abc#top failed')).toBe('GET https://app.stories.test/members/find failed');
  });

  it('keeps what finds the fault: names, short numbers, and a stack’s lines and columns', () => {
    const frame = '    at renderMember (https://app.stories.test/assets/Members-Bx7kQ2aZ.js:1:123456)';
    expect(maskText(frame)).toBe(frame);
    expect(maskText("TypeError: Cannot read properties of undefined (reading 'fullName')")).toBe("TypeError: Cannot read properties of undefined (reading 'fullName')");
    expect(maskText('Expected 3 items, got 12')).toBe('Expected 3 items, got 12');
  });

  it('keeps a route as its pattern, whatever the browser sent', () => {
    expect(maskRoute('/members/:memberId')).toBe('/members/:memberId');
    expect(maskRoute('/members/Xk3PqR8sT1uVw2Yz9aBc?tab=loans#x')).toBe('/members/:id');
    expect(maskRoute('/account/loans/123456')).toBe('/account/loans/:id');
    expect(maskRoute('/members/M-00012/edit')).toBe('/members/:id/edit');
    expect(maskRoute('/find/asha@example.com')).toBe('/find/:id');
    expect(maskRoute('')).toBe('/');
    // A splat route (a section of the console whose page pattern the browser did not know) keeps its "*".
    expect(maskRoute('/ops/*')).toBe('/ops/*');
    expect(maskRoute('/*')).toBe('/*');
    expect(maskRoute('/ops/%%/x')).toBe('/ops/x');
    expect(maskRoute('/a/b/c/d/e/f/g/h/i/j')).toBe('/a/b/c/d/e/f/g/h');
  });

  it('cuts a report to size: the message, the first lines of the stack, a build id of safe characters', () => {
    const stack = ['TypeError: x is undefined', ...Array.from({ length: 30 }, (_, i) => `    at f${i} (https://app.stories.test/assets/index-abc.js:1:${i})`)].join('\n');
    const r = cleanReport({ app: 'staff', message: `TypeError: ${'x'.repeat(900)}`, stack, route: '/members/:memberId', build: '0123456789ab<script>', where: 'boundary' });
    expect(r.message).toHaveLength(500);
    expect(r.stack.split('\n')).toHaveLength(12);
    expect(r.build).toBe('0123456789abscript');
    expect(cleanReport({ app: 'member', message: 'x', stack: '', route: '', build: '', where: '' })).toMatchObject({ build: 'unknown', route: '/', where: '' });
  });

  it('counts a visitor by a hash of their address, the scope and the day, never the address itself', () => {
    const req = (ip: string) => ({ headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` }, ip: '10.0.0.2' }) as never;
    const key = visitorKey(req('203.0.113.7'), 'client-error');
    expect(key).toMatch(/^[0-9a-f]{40}$/);
    expect(key).not.toContain('203');
    expect(visitorKey(req('203.0.113.7'), 'client-error')).toBe(key);
    expect(visitorKey(req('203.0.113.7'), 'tap')).not.toBe(key);
    expect(visitorKey(req('203.0.113.8'), 'client-error')).not.toBe(key);
  });
});
