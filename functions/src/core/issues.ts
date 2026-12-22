import type { z } from 'zod';

/**
 * What is wrong with a refused input, one entry per field, in plain words, so a form can show each problem next to
 * the field it is about ("Mobile number: Enter at least 10 characters.") instead of one line about the first.
 *
 * - `plainErrors` writes zod's messages for people ("Required." instead of "Invalid input: expected string, received
 *   undefined"). It is passed to every parse of an action's input (core/callable.ts); a message a schema writes itself
 *   ("must be a valid id", "Please give a phone number we can call.") always wins over it.
 * - `fieldLabel` says what a path is called: `address.postalCode` -> "Address PIN code", `options.1.priceMinor` ->
 *   "Option 2 price".
 * - `fieldIssues` turns zod's issues into the `issues` an INVALID_INPUT error carries (core/errors.ts), and
 *   `issuesSummary` into its message, for screens that show only the message.
 *
 * The web app matches `path` to its fields (apps/web/src/shared/formIssues.ts); `label` is for an issue no field on
 * the screen shows.
 */

/** One problem with an input: where (`path`, e.g. "address.postalCode"; "" for the input as a whole), what the screen
 * calls it, and what is wrong. */
export interface FieldIssue {
  path: string;
  label: string;
  message: string;
}

/** Names that the screens say differently from the code. Keys are lower case, without an Id / Ids / Minor ending. */
const WORDS: Record<string, string> = {
  dob: 'date of birth',
  phone: 'mobile number',
  mobile: 'mobile number',
  aadhaar: 'Aadhaar number',
  postalcode: 'PIN code',
  pincode: 'PIN code',
  pincodes: 'PIN codes',
  line1: 'address line 1',
  line2: 'address line 2',
  isbn: 'ISBN',
  isbn13: 'ISBN',
  ifsc: 'IFSC',
  pan: 'PAN',
  uan: 'UAN',
  gstin: 'GSTIN',
  url: 'web address',
  slug: 'web address',
  org: 'organisation',
  fullname: 'name',
  displayname: 'name',
  homebranch: 'home branch',
  guardianmember: 'guardian',
  maxsimultaneousbooks: 'books at a time',
  renewalwindowdays: 'renewal window',
  bankaccountnumber: 'account number',
  accountnumber: 'account number',
  typeid: 'leave type',
  from: 'from date',
  to: 'to date',
  options: 'option',
};

/** A list's item as the screen numbers it: "options" -> "option", "copies" -> "copy". */
const singular = (w: string) => (w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/** One path segment in words: the dictionary, else its camelCase split, without an Id / Ids / Minor ending. */
export function segmentWords(segment: string): string {
  const bare = segment.replace(/(Ids?|Minor)$/, '') || segment;
  const known = WORDS[segment.toLowerCase()] ?? WORDS[bare.toLowerCase()];
  if (known) return known;
  return bare
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .trim();
}

/** "address.postalCode" -> "Address PIN code"; "options.1.priceMinor" -> "Option 2 price"; [] -> "". */
export function fieldLabel(path: readonly (string | number)[]): string {
  const words: string[] = [];
  for (const segment of path) {
    if (typeof segment === 'number' || /^\d+$/.test(segment)) {
      // Lists are numbered from 1 on the screen.
      words.push(`${singular(words.pop() ?? 'item')} ${Number(segment) + 1}`);
      continue;
    }
    const said = segmentWords(segment);
    // "address" then "address line 1" is just "address line 1".
    if (words.length && said.startsWith(`${words[words.length - 1]} `)) words.pop();
    words.push(said);
  }
  const text = words.join(' ').replace(/\s+/g, ' ').trim();
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}

/** Amounts of money are stored in paise (`…Minor`); people read rupees. */
const isMoney = (path: readonly PropertyKey[]) => /Minor$/.test(String(path.at(-1) ?? ''));
const amount = (path: readonly PropertyKey[], n: number | bigint) => {
  const v = Number(n);
  return isMoney(path) ? `₹${(v / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : v.toLocaleString('en-IN');
};

/**
 * zod's issues in plain words. Returning undefined leaves zod's own message (an issue kind not listed here). Each
 * message is a sentence on its own, since the screen shows it under the field's label.
 */
export const plainErrors: z.core.$ZodErrorMap = (issue) => {
  const path = issue.path ?? [];
  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined || issue.input === null) return 'Required.';
      // zod reports a fraction given to .int() as the wrong type, yet the person did enter a number: say which kind.
      // An amount in paise with a fraction is rupees with more than two decimals.
      if (issue.expected === 'int' && typeof issue.input === 'number') return isMoney(path) ? 'Enter a valid amount.' : 'Enter a whole number.';
      if (issue.expected === 'number' || issue.expected === 'int' || issue.expected === 'bigint') return 'Enter a number.';
      if (issue.expected === 'boolean') return 'Choose yes or no.';
      if (issue.expected === 'array') return 'Choose from the list.';
      if (issue.expected === 'string') return 'Enter text here.';
      return 'This value is not accepted.';
    case 'too_small':
      if (issue.origin === 'string') return Number(issue.minimum) <= 1 ? 'Required.' : `Enter at least ${amount(path, issue.minimum)} characters.`;
      if (issue.origin === 'number' || issue.origin === 'int' || issue.origin === 'bigint') {
        return issue.inclusive ? `Enter ${amount(path, issue.minimum)} or more.` : `Enter more than ${amount(path, issue.minimum)}.`;
      }
      if (issue.origin === 'array' || issue.origin === 'set') return Number(issue.minimum) <= 1 ? 'Add at least one.' : `Add at least ${issue.minimum}.`;
      return 'Too early.';
    case 'too_big':
      if (issue.origin === 'string') return `Enter at most ${amount(path, issue.maximum)} characters.`;
      if (issue.origin === 'number' || issue.origin === 'int' || issue.origin === 'bigint') {
        return issue.inclusive ? `Enter ${amount(path, issue.maximum)} or less.` : `Enter less than ${amount(path, issue.maximum)}.`;
      }
      if (issue.origin === 'array' || issue.origin === 'set') return `Choose at most ${issue.maximum}.`;
      return 'Too late.';
    case 'invalid_value':
      return issue.input === undefined || issue.input === null ? 'Required.' : 'Choose one of the options.';
    case 'invalid_union':
      return issue.input === undefined || issue.input === null ? 'Required.' : 'This value is not accepted.';
    case 'invalid_format':
      if (issue.format === 'email') return 'Enter a valid email address.';
      if (issue.format === 'url') return 'Enter a full web address, starting with https://.';
      if (issue.format === 'date' || issue.format === 'datetime') return 'Enter a valid date.';
      if (issue.format === 'time') return 'Enter a valid time.';
      if (issue.format === 'uuid') return 'This value is not accepted.';
      return 'This is not in the expected format.';
    case 'not_multiple_of':
      return isMoney(path) ? 'Enter a valid amount.' : `Enter a multiple of ${issue.divisor}.`;
    case 'unrecognized_keys':
      return `Not expected here: ${issue.keys.join(', ')}.`;
    case 'invalid_key':
      return 'This value is not accepted.';
    case 'invalid_element':
      return 'One of these values is not accepted.';
    default:
      return undefined;
  }
};

const dotted = (path: readonly PropertyKey[]) => path.map((s) => (typeof s === 'symbol' ? String(s) : s));

/**
 * A message written by a schema starts in lower case when it reads after a field's name ("must be a valid id", from
 * core/schemas.ts): under the field it reads as a sentence of its own.
 */
const sentence = (message: string) => {
  const text = message.trim();
  if (!text) return 'This value is not accepted.';
  const capital = text[0].toUpperCase() + text.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
};

/**
 * The issues of a refused input, one per field (the first problem each field has), with their labels. `under` is
 * where the parsed value sits in the action's input ("draft" for a website item's draft): it goes in front of each
 * path, so paths stay input paths, and is left out of the labels.
 */
export function fieldIssues(issues: readonly z.core.$ZodIssue[], under?: string): FieldIssue[] {
  const seen = new Set<string>();
  const out: FieldIssue[] = [];
  for (const issue of issues) {
    const segments = dotted(issue.path);
    const path = [under, ...segments].filter((s) => s !== undefined && s !== '').join('.');
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, label: fieldLabel(segments), message: sentence(issue.message) });
  }
  return out;
}

/** "Mobile number: Required." or "Please correct 3 fields. Name: Required. …", for screens that show only one line. */
export function issuesSummary(issues: readonly FieldIssue[]): string {
  const say = (i: FieldIssue) => (i.label ? `${i.label}: ${i.message}` : i.message);
  if (!issues.length) return 'Please check the details entered.';
  if (issues.length === 1) return say(issues[0]);
  const shown = issues.slice(0, 3).map(say).join(' ');
  return `Please correct ${issues.length} fields. ${shown}${issues.length > 3 ? ' …' : ''}`;
}
