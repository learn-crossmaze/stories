// The addresses the staff email move (staffEmails.ts) is given on its command line (moveStaffEmails.ts), checked
// without Firebase: the command line reads them before it sets the project the Admin SDK starts with.

import { z } from 'zod';

export const isEmail = (s: string) => z.email().safeParse(s).success;
export const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1);
export const localOf = (email: string) => email.slice(0, email.lastIndexOf('@'));

/** A domain as given (`storymaze.in`, `@StoryMaze.in`), lower case without the @; null when it is not one. */
export function parseDomain(given: string): string | null {
  const domain = given.trim().toLowerCase().replace(/^@/, '');
  return domain && !domain.includes('@') && isEmail(`a@${domain}`) ? domain : null;
}

/**
 * The --map entries (`old@<from>=new@<to>`), for someone whose new mailbox has another name. Each must be two
 * addresses, the first on the old domain and the second on the new one, each old address once.
 */
export function parseMap(entries: string[], from: string, to: string): { map: Map<string, string>; errors: string[] } {
  const map = new Map<string, string>();
  const errors: string[] = [];
  for (const entry of entries) {
    const cut = entry.indexOf('=');
    const old = entry.slice(0, cut).trim().toLowerCase();
    const next = entry
      .slice(cut + 1)
      .trim()
      .toLowerCase();
    if (cut < 0 || !isEmail(old) || !isEmail(next)) errors.push(`--map ${entry}: give it as old@${from}=new@${to}.`);
    else if (domainOf(old) !== from) errors.push(`--map ${entry}: ${old} is not an @${from} address.`);
    else if (domainOf(next) !== to) errors.push(`--map ${entry}: ${next} is not an @${to} address.`);
    else if (map.has(old)) errors.push(`--map ${entry}: ${old} is given twice.`);
    else map.set(old, next);
  }
  return { map, errors };
}
