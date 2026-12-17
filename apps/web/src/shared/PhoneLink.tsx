import type { ReactNode } from 'react';

import { t } from '../strings';
import { Icon } from './ui';

// A phone number wherever the app shows one (as in LITMUS): the number itself calls it (tel:), and a WhatsApp button
// beside it opens a chat with it (wa.me: the phone's WhatsApp, or WhatsApp on a computer), with a message typed in
// when one is given. Nothing is sent by Stories: the person's own phone or WhatsApp opens.
//
// Numbers are kept as +91XXXXXXXXXX (functions/src/members/model.ts normalizePhone), but older records and branch
// numbers may be typed any way: 10 digits, a leading 0, spaces. India is the country when none is given.

/** The country code added to a number typed without one. */
const HOME_COUNTRY = '91';

/**
 * The number in international form, digits only, as wa.me and tel: want it ("919876543210"), or null when that
 * can't be told (a short or toll-free number such as 1800 123 4567). A number typed with + (or 00) keeps its own
 * country code; 10 digits, with or without a leading 0, are an Indian number.
 */
export function internationalDigits(number: string): string | null {
  const typed = number.trim();
  const digits = typed.replace(/\D/g, '');
  if (typed.startsWith('+')) return digits.length >= 8 ? digits : null;
  if (digits.startsWith('00')) return digits.length >= 10 ? digits.slice(2) : null;
  const national = digits.replace(/^0/, '');
  if (national.length === 10) return `${HOME_COUNTRY}${national}`;
  if (digits.length === 12 && digits.startsWith(HOME_COUNTRY)) return digits;
  return null;
}

/**
 * A number typed with one leading 0 is taken for a landline with its STD code, as in LITMUS: "080 2345 6789" is
 * Bengaluru, not a mobile (STD codes and mobiles can start with the same digits, so the 0 is what tells them apart).
 * Members' numbers are stored with +91 and never start with 0.
 */
const typedAsLandline = (number: string) => /^0(?!0)/.test(number.trim());

const indianMobile = (number: string, international: string | null): international is string =>
  !!international && !typedAsLandline(number) && /^91[6-9]\d{9}$/.test(international);

/**
 * Whether WhatsApp can be offered: an Indian mobile (10 digits starting 6 to 9, with or without +91), or a number
 * with another country's code. An Indian landline or a toll-free number gets the call only.
 */
export function isMobile(number: string | null | undefined): boolean {
  if (!number?.trim()) return false;
  const international = internationalDigits(number);
  if (!international) return false;
  if (international.startsWith(HOME_COUNTRY) && international.length === 12) return indianMobile(number, international);
  return international.length >= 8 && international.length <= 15;
}

/** "98765 43210" for an Indian mobile; anything else as it was typed. */
export function phoneText(number: string): string {
  const international = internationalDigits(number);
  if (!indianMobile(number, international)) return number.trim();
  return `${international.slice(2, 7)} ${international.slice(7)}`;
}

/** tel: with the number in international form when it is known, so it dials from anywhere; otherwise as typed. */
export function telLink(number: string): string {
  const international = internationalDigits(number);
  return international ? `tel:+${international}` : `tel:${number.replace(/[^\d+]/g, '')}`;
}

/** wa.me with the chat opened on the number, and `text` typed in when given. */
export const whatsappLink = (number: string, text?: string) =>
  `https://wa.me/${internationalDigits(number) ?? number.replace(/\D/g, '')}${text ? `?text=${encodeURIComponent(text)}` : ''}`;

/** WhatsApp's own mark, so the button is recognised at a glance (lucide has no brand icons). */
function WhatsAppMark() {
  return (
    <svg className="icon" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"
      />
    </svg>
  );
}

/**
 * A phone number to call, with WhatsApp beside it when it can have WhatsApp. `name` says whose number it is to
 * screen readers ("Call Asha Rao, 98765 43210"); `message` is typed into the WhatsApp chat. Without a number it shows
 * `empty` (nothing, or "—" in a table).
 */
export function PhoneLink({
  number,
  name,
  message,
  empty = null,
  className,
}: {
  number: string | null | undefined;
  name?: string | null;
  message?: string;
  empty?: ReactNode;
  className?: string;
}) {
  if (!number?.trim()) return <>{empty}</>;
  const shown = phoneText(number);
  const whose = name?.trim() || null;
  return (
    <span className={`phone-link${className ? ` ${className}` : ''}`}>
      <a className="phone-call" href={telLink(number)} aria-label={t.phoneCall(shown, whose)}>
        <Icon name="phone" />
        <span>{shown}</span>
      </a>
      {isMobile(number) && (
        <a className="phone-wa" href={whatsappLink(number, message)} target="_blank" rel="noopener noreferrer" aria-label={t.phoneWhatsApp(shown, whose)} title={t.whatsApp}>
          <WhatsAppMark />
        </a>
      )}
    </span>
  );
}
