// Books sent back, on an invoice or a sheet: the headings that say the lines below were returned, and a whole document
// that is a credit note. Pure.

const set = (words: string) => new Set(words.split(' '));
const THINGS = set('good goods book books copy copies title titles stock item items');
const LESS = set('less minus deduct deduction deductions credit credits credited');
const RETURNS = set('return returns returned');
/** What else such a heading is made of; any other word makes it a title ("The Return of the King"). */
const FILL = set('for of by from you to us sale sales purchase note notes adjusted received inward inwards damaged defective unsold');
const SOLD = set('add new sale sales supplied billed invoiced');
const SOLD_FILL = set('new supply supplied invoice invoiced billed sold sale sales');

/**
 * What a line of a table without a book on it says of the lines below: that they were returned, that they may have been
 * ("Returns" alone can be the end of a title), that such a part is over, or nothing.
 */
export function returnsBelow(text: string): 'sure' | 'maybe' | 'over' | null {
  // The amount the part comes to may stand on its heading ("Less: Sales Return (1,250.00) Cr").
  const said = (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w !== 'cr' && w !== 'rs' && w !== 'inr');
  if (!said.length || said.length > 8) return null;
  const note = said.some((w, i) => w === 'credit' && /^notes?$/.test(said[i + 1] ?? ''));
  if ((note || said.some((w) => RETURNS.has(w))) && said.every((w) => THINGS.has(w) || LESS.has(w) || RETURNS.has(w) || FILL.has(w))) {
    return said.length > 1 || text.includes(':') ? 'sure' : 'maybe';
  }
  return SOLD.has(said[0]) && said.every((w, i) => !i || THINGS.has(w) || SOLD_FILL.has(w)) ? 'over' : null;
}

/** A line above the table that heads the document as a credit note (or a return note). A "credit memo" is an ordinary bill, not paid yet. */
export const isCreditNote = (text: string) =>
  text.length < 120 &&
  /\bcredit note\b|\breturn note\b|\b(?:sales|purchase|goods) returns? (?:note|invoice|memo)\b|^\W*(?:sales|purchase) returns?\W*$/i.test(text) &&
  !/\b(?:against|issued?|policy|within|terms)\b/i.test(text);
