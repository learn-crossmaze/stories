import { FieldValue } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { AppError } from '../../src/core/errors.js';
import { checkAnswers, isOpen, keyed, type Question, sameQuestions, tallyIncrements } from '../../src/feedback/model.js';

// How a feedback answer is checked against its form's questions, and what it adds to the results (docs/FEEDBACK.md).

const QUESTIONS: Question[] = keyed([
  { kind: 'RATING', label: 'How was your visit?', required: true, options: [] },
  { kind: 'CHOICE', label: 'What did you come for?', required: false, options: ['Borrowing', 'Reading', 'An event'] },
  { kind: 'TEXT', label: 'Anything else?', required: false, options: [] },
]);

/** The problems a refused answer carries, by path. */
function problems(raw: Record<string, unknown>): Record<string, string> {
  try {
    checkAnswers(QUESTIONS, raw);
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    return Object.fromEntries(((e as AppError).details.issues ?? []).map((i) => [i.path, i.message]));
  }
  throw new Error('the answer was taken');
}

describe('a feedback answer', () => {
  it('keys the questions by position', () => {
    expect(QUESTIONS.map((q) => q.key)).toEqual(['q1', 'q2', 'q3']);
    expect(QUESTIONS[2].options).toEqual([]);
  });

  it('takes ratings from 1 to 5, an option of a choice and written words, trimmed', () => {
    expect(checkAnswers(QUESTIONS, { q1: 5, q2: ' Reading ', q3: '  Lovely staff.  ' })).toEqual({ answers: { q1: 5, q2: 'Reading', q3: 'Lovely staff.' }, hasText: true });
    expect(checkAnswers(QUESTIONS, { q1: 1 })).toEqual({ answers: { q1: 1 }, hasText: false });
  });

  it('leaves out optional questions left blank', () => {
    expect(checkAnswers(QUESTIONS, { q1: 3, q2: '', q3: '   ' })).toEqual({ answers: { q1: 3 }, hasText: false });
  });

  it('refuses each problem at its question, in plain words', () => {
    expect(problems({ q2: 'Reading' })).toEqual({ 'answers.q1': 'Please answer this question.' });
    expect(problems({ q1: 6 })).toEqual({ 'answers.q1': 'Choose from 1 to 5.' });
    expect(problems({ q1: 2.5 })).toEqual({ 'answers.q1': 'Choose from 1 to 5.' });
    expect(problems({ q1: '4' })).toEqual({ 'answers.q1': 'Choose from 1 to 5.' });
    expect(problems({ q1: 4, q2: 'Something else' })).toEqual({ 'answers.q2': 'Choose one of the options.' });
    expect(problems({ q1: 4, q3: 'x'.repeat(1001) })).toEqual({ 'answers.q3': 'Please keep it to 1000 characters.' });
    expect(problems({ q1: 4, q9: 'hello' })).toEqual({ 'answers.q9': 'This question is not on the form.' });
  });

  it('needs at least one answer, even when every question is optional', () => {
    const optional = keyed([{ kind: 'TEXT', label: 'Anything to add?', required: false, options: [] }]);
    expect(() => checkAnswers(optional, {})).toThrow('Please answer at least one question.');
  });
});

describe('a form', () => {
  it('is open while published and up to its last day (India time)', () => {
    const at = new Date('2026-12-18T20:00:00Z'); // 19 December in India
    expect(isOpen({ status: 'PUBLISHED', closesOn: null }, at)).toBe(true);
    expect(isOpen({ status: 'PUBLISHED', closesOn: '2026-12-19' }, at)).toBe(true);
    expect(isOpen({ status: 'PUBLISHED', closesOn: '2026-12-18' }, at)).toBe(false);
    expect(isOpen({ status: 'DRAFT', closesOn: null }, at)).toBe(false);
    expect(isOpen({ status: 'CLOSED', closesOn: null }, at)).toBe(false);
  });

  it('knows when its questions changed (the published ones are fixed)', () => {
    expect(sameQuestions(QUESTIONS, keyed(QUESTIONS))).toBe(true);
    expect(sameQuestions(QUESTIONS, keyed([...QUESTIONS].reverse()))).toBe(false);
    expect(sameQuestions(QUESTIONS, keyed(QUESTIONS.map((q, i) => (i === 1 ? { ...q, options: ['Borrowing', 'Reading'] } : q))))).toBe(false);
    expect(sameQuestions(QUESTIONS, keyed(QUESTIONS.map((q, i) => (i === 0 ? { ...q, required: false } : q))))).toBe(false);
  });

  it('counts an answer into its branch: the rating, its spread, the option picked and that something was written', () => {
    const one = FieldValue.increment(1);
    expect(tallyIncrements(QUESTIONS, { q1: 4, q2: 'An event', q3: 'Thanks' })).toEqual({
      responses: one,
      ratings: { q1: { n: one, sum: FieldValue.increment(4), c4: one } },
      choices: { q2: { o2: one } },
      texts: { q3: one },
    });
  });

  it('leaves out a kind the answer has nothing for: an empty map merged into the form would wipe its counts', () => {
    const one = FieldValue.increment(1);
    expect(tallyIncrements(QUESTIONS, { q1: 2 })).toStrictEqual({ responses: one, ratings: { q1: { n: one, sum: FieldValue.increment(2), c2: one } } });
    expect(tallyIncrements(QUESTIONS, { q1: 3, q3: 'Thanks' })).toStrictEqual({ responses: one, ratings: { q1: { n: one, sum: FieldValue.increment(3), c3: one } }, texts: { q3: one } });
    const optional = keyed(QUESTIONS.map((q) => ({ ...q, required: false })));
    expect(tallyIncrements(optional, { q2: 'Reading' })).toStrictEqual({ responses: one, choices: { q2: { o1: one } } });
  });
});
