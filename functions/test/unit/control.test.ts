import { describe, expect, it } from 'vitest';

import { type Choice, CONTROL, isOn, keyFor, sectionAt, settleChoices, standardValues } from '../../src/core/control.js';

// The rules of Master Control's own settings without the emulator (core/control.ts, D95): keys for added choices, what
// a saved list may and may not do, and what a field's check makes of what staff type.

const std = ['A', 'B'] as const;
const c = (key: string, label = '', off = false): Choice => ({ key, label, off });

describe('choices staff add to a list', () => {
  it('get a key from their words, unlike any taken', () => {
    expect(keyFor('Book fair', new Set())).toBe('BOOK_FAIR');
    expect(keyFor('  Café — corner!  ', new Set())).toBe('CAFE_CORNER');
    expect(keyFor('Book fair', new Set(['BOOK_FAIR', 'BOOK_FAIR_2']))).toBe('BOOK_FAIR_3');
    expect(keyFor('?!', new Set())).toBe('CHOICE');
    expect(keyFor('x'.repeat(80), new Set())).toHaveLength(34);
  });

  it('a saved list keeps every standard key and every key saved before; standard ones keep no words of their own', () => {
    expect(settleChoices([c('A', 'Renamed'), c('B', '', true), c('', 'Book fair')], [], std)).toEqual({ list: [c('A'), c('B', '', true), c('BOOK_FAIR', 'Book fair')] });
    expect(settleChoices([c('A')], [], std)).toEqual({ problem: expect.stringContaining('switched off, not taken out') });
    expect(settleChoices([c('A'), c('B')], [c('A'), c('B'), c('OLD', 'Old')], std)).toEqual({ problem: expect.stringContaining('switched off, not taken out') });
    expect(settleChoices([c('A', '', true), c('B', '', true)], [], std)).toEqual({ problem: 'Keep at least one choice switched on.' });
    expect(settleChoices([c('A'), c('B'), c('', 'x')], [], std)).toEqual({ problem: expect.stringContaining('at least 2 letters') });
    expect(settleChoices([c('A'), c('B'), c('', 'Fair'), c('', 'fair')], [], std)).toEqual({ problem: '"fair" is in the list twice.' });
    expect(settleChoices([c('A'), c('B'), c('A')], [], std)).toEqual({ problem: 'A choice is in the list twice.' });
    // An added one whose words make a standard key gets another.
    expect(settleChoices([c('A'), c('B'), c('', 'a')], [], std)).toEqual({ problem: expect.stringContaining('at least 2 letters') });
    expect(settleChoices([c('A'), c('B'), c('', 'A!')], [], std)).toEqual({ list: [c('A'), c('B'), c('A_2', 'A!')] });
  });

  it('only a choice in the list and switched on is offered', () => {
    expect(isOn([c('A'), c('B', '', true)], 'A')).toBe(true);
    expect(isOn([c('A'), c('B', '', true)], 'B')).toBe(false);
    expect(isOn([c('A')], 'C')).toBe(false);
  });
});

describe('fields', () => {
  it('PAN and TAN are taken in capitals, or left empty', () => {
    const pan = CONTROL.organisation.pan.schema;
    expect(pan.parse(' aaacs1234k ')).toBe('AAACS1234K');
    expect(pan.parse('')).toBe('');
    expect(pan.safeParse('AAACS1234').success).toBe(false);
    expect(CONTROL.organisation.tan.schema.safeParse('BLRS12345C').success).toBe(true);
  });

  it('menu links open only https addresses', () => {
    const links = CONTROL.externalApps.links.schema;
    expect(links.safeParse([{ name: 'Mail', url: 'https://mail.example.test' }]).success).toBe(true);
    expect(links.safeParse([{ name: 'Mail', url: 'http://mail.example.test' }]).success).toBe(false);
    expect(links.safeParse([{ name: 'Mail', url: 'javascript:alert(1)' }]).success).toBe(false);
  });

  it('with nothing saved, every section has its standard values', () => {
    expect(sectionAt(undefined, 'security')).toEqual({ keepSignedInDays: 30, notKeptHours: 12 });
    expect(sectionAt(undefined, 'gstRates')).toEqual(standardValues('gstRates'));
  });
});
