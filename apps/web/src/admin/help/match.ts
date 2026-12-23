// Which Help guide a page belongs to, and which guides (and so which Training hub decks) are someone's, from the help
// index (generated/help.ts, docs/HELP.md): the top bar and the Training hub use these without loading the guides.
import type { StoriesClaims } from '../../auth/claims';
import { permsIn, rolesIn } from '../../auth/claims';
import { HELP_INDEX } from '../../generated/help';
import type { ModuleKey } from '../../generated/modules';
import type { HelpEntry } from '../../help/indexFile';
import { EVERYONE } from '../../help/kit';
import { paths } from '../../paths';
import { inUse } from '../../shared/moduleUse';
import { ALL_ON, type ModuleStateOf, navItemFor, type Requirement } from '../nav';

/** Addresses a guide covers only exactly: the Dashboard's starts every Admin page's. */
const EXACT = new Set<string>([paths.admin]);

/** The guide for a page: the one naming the longest part of its address (none: no guide covers it). */
export function guideForPath(pathname: string, entries: readonly HelpEntry[] = HELP_INDEX): HelpEntry | undefined {
  let best: HelpEntry | undefined;
  let length = -1;
  for (const e of entries) {
    for (const r of e.routes) {
      const hit = pathname === r || (!EXACT.has(r) && pathname.startsWith(`${r}/`));
      if (hit && r.length > length) {
        best = e;
        length = r.length;
      }
    }
  }
  return best;
}

/** Someone, as the guides are matched to them: their ready-made roles and everything they may do. */
export interface Person {
  roles: readonly string[];
  perms: ReadonlySet<string>;
  /** A Super Admin: every guide is theirs. */
  sa?: boolean;
}

/** The person signed in, in an organization. */
export const personOf = (claims: StoriesClaims, orgId: string | null): Person => ({
  roles: orgId ? rolesIn(claims, orgId) : [],
  perms: permsIn(claims, orgId),
  sa: claims.sa,
});

/** Whether someone sees a menu item (`null`: everyone on staff does, as `visibleMenu` has it). */
const meets = (p: Person, req: Requirement): boolean => (req === null ? true : req === 'superAdmin' ? !!p.sa : (Array.isArray(req) ? req : [req]).some((perm) => p.perms.has(perm)));

/** Written for every ready-made role: a guide for anyone on staff, whatever their roles (some cover no page). */
const forEveryone = (e: HelpEntry) => EVERYONE.every((r) => e.roles.includes(r));

/** Whether a guide's module is in use (a guide with none always is). */
export const guideOn = (e: HelpEntry, stateOf: ModuleStateOf = ALL_ON) => !e.module || inUse(stateOf(e.module as ModuleKey));

/**
 * Whether a guide is someone's: written for one of their roles or for everyone on staff, or (for roles of the
 * organization's own, which no guide names) covering a page whose menu item they see.
 */
export function isFor(e: HelpEntry, p: Person): boolean {
  if (p.sa) return true;
  if (forEveryone(e) || e.roles.some((r) => p.roles.includes(r))) return true;
  return e.routes.some((r) => {
    const item = navItemFor(r);
    return !!item && meets(p, item.requires);
  });
}

/** Someone's guides, in the Help page's order, leaving out those whose module is not in use. */
export const guidesFor = (p: Person, stateOf: ModuleStateOf = ALL_ON, entries: readonly HelpEntry[] = HELP_INDEX) => entries.filter((e) => guideOn(e, stateOf) && isFor(e, p));

/** The guides for one ready-made role (the Help page's role filter). */
export const guidesForRole = (role: string, stateOf: ModuleStateOf = ALL_ON, entries: readonly HelpEntry[] = HELP_INDEX) => entries.filter((e) => guideOn(e, stateOf) && e.roles.includes(role));

/** Words to search a guide by, without loading it: its title, summary, where it is and its task and chart headings. */
const words = (e: HelpEntry) => [e.title, e.summary, e.where, ...e.topics].join(' ').toLowerCase();

/** The guides matching every word typed (any order); all of them for an empty search. */
export function searchGuides(entries: readonly HelpEntry[], q: string, more: (key: string) => string = () => ''): HelpEntry[] {
  const typed = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!typed.length) return [...entries];
  return entries.filter((e) => {
    const text = `${words(e)} ${more(e.key).toLowerCase()}`;
    return typed.every((w) => text.includes(w));
  });
}
