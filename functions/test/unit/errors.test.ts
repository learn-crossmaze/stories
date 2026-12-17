import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { AppError, errors, isReason, REASONS, type Reason } from '../../src/core/errors.js';
import { renderWebErrors, WEB_ERRORS_FILE } from '../../src/tools/errorReasons.js';

const KINDS = ['unauthenticated', 'permission-denied', 'invalid-argument', 'not-found', 'resource-exhausted', 'aborted', 'internal', 'failed-precondition'];
const SRC = resolve(import.meta.dirname, '../../src');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

describe('the closed list of error reasons', () => {
  it('gives every reason a callable code and a plain sentence to show', () => {
    for (const [reason, { kind, message }] of Object.entries(REASONS)) {
      expect(reason, reason).toMatch(/^[A-Z][A-Z0-9_]+$/);
      expect(KINDS, reason).toContain(kind);
      expect(message, reason).toMatch(/^[A-Z].*[.]$/);
    }
  });

  it('every reason is one something refuses with: no reason is listed that nothing uses', () => {
    // errors.ts itself, without the list: what its helpers (errors.unauthenticated() …) throw.
    const own = readFileSync(join(SRC, 'core/errors.ts'), 'utf8').replace(/export const REASONS = \{[\s\S]*?\n\} as const/, '');
    const elsewhere = sources(SRC)
      .filter((f) => !f.endsWith(join('core', 'errors.ts')))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    const unused = Object.keys(REASONS).filter((r) => !elsewhere.includes(`'${r}'`) && !own.includes(`'${r}'`));
    expect(unused).toEqual([]);
  });

  it('an error travels as its reason’s code, with the reason, and the reason’s message unless it has its own', () => {
    const plain = new AppError('NOT_PENDING');
    expect(plain).toMatchObject({ code: 'failed-precondition', reason: 'NOT_PENDING', message: REASONS.NOT_PENDING.message });
    expect(plain.details).toEqual({ reason: 'NOT_PENDING' });
    expect(errors.conflict('MONTH_FINALIZED', 'March is finalized.')).toMatchObject({ code: 'failed-precondition', message: 'March is finalized.', details: { reason: 'MONTH_FINALIZED' } });
    expect(errors.forbidden()).toMatchObject({ code: 'permission-denied', details: { reason: 'FORBIDDEN' } });
    expect(errors.busy()).toMatchObject({ code: 'aborted', details: { reason: 'BUSY' } });
    expect(errors.internal()).toMatchObject({ code: 'internal', details: { reason: 'INTERNAL' } });
    // Web builds from before the list recognise an older backend by exactly this code and text.
    expect(errors.unknownAction()).toMatchObject({ code: 'not-found', message: 'Unknown action.', details: { reason: 'UNKNOWN_ACTION' } });
    // What the web reads off the wire.
    expect(errors.rateLimited().toJSON()).toEqual({ status: 'RESOURCE_EXHAUSTED', message: REASONS.RATE_LIMITED.message, details: { reason: 'RATE_LIMITED' } });
  });

  it('an input refused after parsing can name the field it is about', () => {
    expect(errors.invalid('Discount is more than the price.').details).toEqual({ reason: 'INVALID_INPUT' });
    expect(errors.invalid('Discount is more than the price.', 'discount.value').details).toEqual({
      reason: 'INVALID_INPUT',
      issues: [{ path: 'discount.value', label: 'Discount value', message: 'Discount is more than the price.' }],
    });
    expect(errors.invalid('Choose different branches.', '').details.issues).toEqual([{ path: '', label: '', message: 'Choose different branches.' }]);
    // A business rule about one field: its reason stays, and the form can show it at the field.
    expect(errors.conflict('DUPLICATE_PHONE', undefined, 'phone')).toMatchObject({
      code: 'failed-precondition',
      details: { reason: 'DUPLICATE_PHONE', issues: [{ path: 'phone', label: 'Mobile number', message: REASONS.DUPLICATE_PHONE.message }] },
    });
  });

  it('only a reason from the list compiles, and a business-rule refusal takes only a business-rule reason', () => {
    const reasons: Reason[] = [];
    // @ts-expect-error A reason that is not in the list.
    reasons.push('NOT_A_REASON');
    // @ts-expect-error Not in the list, so no error can carry it.
    expect(() => new AppError('REFUSED')).toThrow();
    // @ts-expect-error FORBIDDEN is a permission refusal, not a business rule.
    errors.conflict('FORBIDDEN', 'No.');
    expect(isReason('NOT_PENDING')).toBe(true);
    expect(isReason('NOT_A_REASON')).toBe(false);
    expect(isReason('toString')).toBe(false);
  });

  it('the web app’s copy of the list is up to date (npm run gen:errors)', () => {
    expect(readFileSync(WEB_ERRORS_FILE, 'utf8')).toBe(renderWebErrors());
    expect(renderWebErrors({ A_B: { kind: 'aborted', message: 'Say "hi".' } })).toContain('  A_B: { kind: "aborted", message: "Say \\"hi\\"." },');
  });
});
