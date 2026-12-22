import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { fieldIssues, fieldLabel, issuesSummary, plainErrors } from '../../src/core/issues.js';
import { id } from '../../src/core/schemas.js';

/** What INVALID_INPUT would carry for `data`, parsed as the pipeline parses (core/callable.ts). */
function issuesFor(schema: z.ZodType, data: unknown) {
  const result = schema.safeParse(data, { error: plainErrors });
  if (result.success) throw new Error('expected the input to be refused');
  return fieldIssues(result.error.issues);
}

const member = z.strictObject({
  orgId: id,
  fullName: z.string().trim().min(2).max(80),
  dob: z.iso.date(),
  phone: z.string().regex(/^\+?\d{10,13}$/, 'Enter a 10-digit mobile number.'),
  email: z.union([z.literal(''), z.email()]),
  audience: z.enum(['CHILDREN', 'ADULTS']),
  address: z.strictObject({ line1: z.string().min(1), postalCode: z.string().regex(/^\d{6}$/) }),
  options: z.array(z.strictObject({ duration: z.enum(['MONTHLY', 'ANNUAL']), priceMinor: z.number().int().min(100).max(10_000_000) })).min(1),
  maxSimultaneousBooks: z.number().int().min(1).max(10),
  homeDelivery: z.boolean(),
});

describe('a refused input names every field and says what is wrong in plain words', () => {
  it('reports every field, not just the first, each at its path with its label', () => {
    const issues = issuesFor(member, {
      orgId: 'bad/id',
      fullName: 'A',
      dob: '2024-13-40',
      phone: '12',
      email: 'asha@',
      audience: 'PETS',
      address: { line1: '', postalCode: '5600' },
      options: [
        { duration: 'MONTHLY', priceMinor: 50 },
        { duration: 'WEEKLY', priceMinor: 20_000_000 },
      ],
      maxSimultaneousBooks: 'three',
      homeDelivery: 'yes',
      extra: 1,
    });
    expect(issues).toEqual([
      // 2026-12-22: one spelling on screens, Organisation (D93).
      { path: 'orgId', label: 'Organisation', message: 'Must be a valid id.' },
      { path: 'fullName', label: 'Name', message: 'Enter at least 2 characters.' },
      { path: 'dob', label: 'Date of birth', message: 'Enter a valid date.' },
      { path: 'phone', label: 'Mobile number', message: 'Enter a 10-digit mobile number.' },
      { path: 'email', label: 'Email', message: 'Enter a valid email address.' },
      { path: 'audience', label: 'Audience', message: 'Choose one of the options.' },
      { path: 'address.line1', label: 'Address line 1', message: 'Required.' },
      { path: 'address.postalCode', label: 'Address PIN code', message: 'This is not in the expected format.' },
      { path: 'options.0.priceMinor', label: 'Option 1 price', message: 'Enter ₹1 or more.' },
      { path: 'options.1.duration', label: 'Option 2 duration', message: 'Choose one of the options.' },
      { path: 'options.1.priceMinor', label: 'Option 2 price', message: 'Enter ₹1,00,000 or less.' },
      { path: 'maxSimultaneousBooks', label: 'Books at a time', message: 'Enter a number.' },
      { path: 'homeDelivery', label: 'Home delivery', message: 'Choose yes or no.' },
      { path: '', label: '', message: 'Not expected here: extra.' },
    ]);
  });

  it('says a missing field is required, and keeps one problem per field', () => {
    const issues = issuesFor(member.pick({ fullName: true, options: true, audience: true }), { options: [] });
    expect(issues).toEqual([
      { path: 'fullName', label: 'Name', message: 'Required.' },
      { path: 'options', label: 'Option', message: 'Add at least one.' },
      { path: 'audience', label: 'Audience', message: 'Required.' },
    ]);
    const twice = issuesFor(
      z.strictObject({
        code: z
          .string()
          .min(3)
          .regex(/^[A-Z]+$/),
      }),
      { code: 'a' },
    );
    expect(twice).toEqual([{ path: 'code', label: 'Code', message: 'Enter at least 3 characters.' }]);
  });

  it('asks for a whole number when a fraction is given where only whole numbers go', () => {
    const issues = issuesFor(member.pick({ maxSimultaneousBooks: true, options: true }), {
      maxSimultaneousBooks: 2.5,
      options: [{ duration: 'MONTHLY', priceMinor: 15050.5 }],
    });
    expect(issues).toEqual([
      { path: 'maxSimultaneousBooks', label: 'Books at a time', message: 'Enter a whole number.' },
      // Paise with a fraction: rupees with more than two decimals.
      { path: 'options.0.priceMinor', label: 'Option 1 price', message: 'Enter a valid amount.' },
    ]);
    // Text where a number goes is still asked for as a number.
    expect(issuesFor(member.pick({ maxSimultaneousBooks: true }), { maxSimultaneousBooks: 'three' })).toEqual([{ path: 'maxSimultaneousBooks', label: 'Books at a time', message: 'Enter a number.' }]);
  });

  it('a rule across fields is reported where the schema puts it', () => {
    const range = z.strictObject({ from: z.iso.date(), to: z.iso.date() }).refine((v) => v.to >= v.from, { path: ['to'], message: 'The end date is before the start date' });
    expect(issuesFor(range, { from: '2026-12-20', to: '2026-12-18' })).toEqual([{ path: 'to', label: 'To date', message: 'The end date is before the start date.' }]);
  });

  it('a part of the input parsed on its own keeps its input paths, and labels without the part', () => {
    const draft = z.strictObject({ contact: z.strictObject({ email: z.union([z.literal(''), z.email()]) }) });
    const result = draft.safeParse({ contact: { email: 'nope' } }, { error: plainErrors });
    expect(result.success).toBe(false);
    expect(fieldIssues(result.error!.issues, 'draft')).toEqual([{ path: 'draft.contact.email', label: 'Contact email', message: 'Enter a valid email address.' }]);
  });

  it('labels paths as the screens name them', () => {
    expect(fieldLabel([])).toBe('');
    expect(fieldLabel(['homeBranchId'])).toBe('Home branch');
    expect(fieldLabel(['guardianMemberId'])).toBe('Guardian');
    expect(fieldLabel(['depositMinor'])).toBe('Deposit');
    expect(fieldLabel(['copies', 2, 'barcode'])).toBe('Copy 3 barcode');
    expect(fieldLabel(['bank', 'ifsc'])).toBe('Bank IFSC');
    expect(fieldLabel(['weekly_offs'])).toBe('Weekly offs');
  });

  it('sums the issues up in one line for screens that show only the message', () => {
    expect(issuesSummary([])).toBe('Please check the details entered.');
    expect(issuesSummary([{ path: 'phone', label: 'Mobile number', message: 'Required.' }])).toBe('Mobile number: Required.');
    expect(issuesSummary([{ path: '', label: '', message: 'Choose two different branches.' }])).toBe('Choose two different branches.');
    const many = ['a', 'b', 'c', 'd'].map((p) => ({ path: p, label: p.toUpperCase(), message: 'Required.' }));
    expect(issuesSummary(many)).toBe('Please correct 4 fields. A: Required. B: Required. C: Required. …');
  });
});
