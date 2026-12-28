// People → Review data (docs/HRMS.md §19, D147): emails and mobiles on staff records that look shared or made up,
// worked out on the screen from the list it already holds (kept free of database code so it is tested alone).

export interface ContactRow {
  id: string;
  email?: string | null;
  phone?: string | null;
}

export interface ContactFlags {
  /** How many records (this one included) carry the same email; 0 when it is not shared. */
  sharedEmail: number;
  placeholderEmail: boolean;
  sharedPhone: number;
  placeholderPhone: boolean;
}

/** Local parts and domains people type when they have no real address. */
const MADE_UP_LOCAL = new Set([
  'na',
  'n.a',
  'nil',
  'none',
  'no',
  'noemail',
  'no-email',
  'no.email',
  'noreply',
  'no-reply',
  'test',
  'testing',
  'dummy',
  'fake',
  'abc',
  'xyz',
  'abcd',
  'asdf',
  'qwerty',
  'email',
  'mail',
  'user',
  'admin',
  'sample',
  'example',
  'temp',
  'null',
  'unknown',
]);
const MADE_UP_DOMAIN = new Set([
  'example.com',
  'example.org',
  'example.in',
  'test.com',
  'test.in',
  'abc.com',
  'xyz.com',
  'email.com',
  'mail.com',
  'domain.com',
  'none.com',
  'noemail.com',
  'dummy.com',
  'fake.com',
  'sample.com',
]);

export const emailKey = (email: string | null | undefined) => (email ?? '').trim().toLowerCase();

/** The last ten digits of a mobile number, so +91 98…, 098… and 98… are the same number. */
export function phoneKey(phone: string | null | undefined): string {
  const digits = [...(phone ?? '')].filter((c) => c >= '0' && c <= '9').join('');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

/** An address that is a placeholder rather than someone's: a made-up name or domain, or digits only. */
export function looksMadeUpEmail(email: string | null | undefined): boolean {
  const e = emailKey(email);
  if (!e) return false;
  const at = e.lastIndexOf('@');
  if (at < 1) return true;
  const local = e.slice(0, at);
  const domain = e.slice(at + 1);
  if (MADE_UP_LOCAL.has(local) || MADE_UP_DOMAIN.has(domain)) return true;
  // 123@…, 0000@…: nobody's real address.
  return [...local].every((c) => c >= '0' && c <= '9');
}

/** A number that is a placeholder: too short, one digit repeated, or counting up or down (1234567890). */
export function looksMadeUpPhone(phone: string | null | undefined): boolean {
  const p = phoneKey(phone);
  if (!p) return false;
  if (p.length < 10) return true;
  if ([...p].every((c) => c === p[0])) return true;
  const up = '01234567890123456789';
  const down = '98765432109876543210';
  return up.includes(p) || down.includes(p);
}

/** Every row's flags, by id. Empty emails and numbers are not "shared" (Records missing details covers them). */
export function contactFlags(rows: ContactRow[]): Map<string, ContactFlags> {
  const emails = new Map<string, number>();
  const phones = new Map<string, number>();
  for (const r of rows) {
    const e = emailKey(r.email);
    const p = phoneKey(r.phone);
    if (e) emails.set(e, (emails.get(e) ?? 0) + 1);
    if (p) phones.set(p, (phones.get(p) ?? 0) + 1);
  }
  const out = new Map<string, ContactFlags>();
  for (const r of rows) {
    const e = emailKey(r.email);
    const p = phoneKey(r.phone);
    const sharedEmail = e && (emails.get(e) ?? 0) > 1 ? emails.get(e)! : 0;
    const sharedPhone = p && (phones.get(p) ?? 0) > 1 ? phones.get(p)! : 0;
    out.set(r.id, { sharedEmail, placeholderEmail: looksMadeUpEmail(r.email), sharedPhone, placeholderPhone: looksMadeUpPhone(r.phone) });
  }
  return out;
}

export const flagged = (f: ContactFlags | undefined) => !!f && (f.sharedEmail > 0 || f.placeholderEmail || f.sharedPhone > 0 || f.placeholderPhone);
