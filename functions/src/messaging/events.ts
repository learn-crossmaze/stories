// The messages StoryMaze can send on WhatsApp (docs/WHATSAPP.md): the events of the notification registry
// (core/notifyRegistry.ts) that have a WhatsApp template of their own. Each has the variables it can fill in and a
// default wording; each branch may switch an event on, reword it and name the Meta template it is approved as.
import { NOTIFY_EVENTS, placeholders, type EventGroup, type EventVariable } from '../core/notifyRegistry.js';

export type { EventVariable };
export { placeholders };

export interface MessageEvent {
  key: string;
  label: string;
  /** Who receives it. */
  audience: 'MEMBER' | 'STAFF';
  /** Kind of transaction, for grouping in the "Add notification" list. */
  group: EventGroup;
  /** When it is sent. */
  when: string;
  variables: EventVariable[];
  /** Default wording; {{variable}} placeholders, at most 1024 characters (Meta's limit). */
  body: string;
  /** Meta's category for the template (core/notifyRegistry.ts `WhatsAppChannel`). */
  category: 'UTILITY' | 'MARKETING';
}

// Vendors get email only: a WhatsApp template is for members and staff.
export const EVENTS: MessageEvent[] = NOTIFY_EVENTS.flatMap((e) =>
  e.channels.whatsapp?.body && e.audience !== 'VENDOR'
    ? [{ key: e.key, label: e.label, audience: e.audience, group: e.group, when: e.when, variables: e.variables, body: e.channels.whatsapp.body, category: e.channels.whatsapp.category ?? 'UTILITY' }]
    : [],
);

export const EVENT_KEYS = EVENTS.map((e) => e.key) as [string, ...string[]];
export const eventFor = (key: string) => EVENTS.find((e) => e.key === key);

/**
 * Meta rejects templates with "too many variables for its length". StoryMaze asks
 * for at least this many words of fixed text per value, which Meta accepts.
 */
export const WORDS_PER_VALUE = 3;

/** Words in a body other than its {{values}}. */
export const fixedWords = (body: string) =>
  body
    .replace(/\{\{[^}]*\}\}/g, ' ')
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** Why Meta would reject the body as too short for its values, or null. */
export function tooFewWords(body: string): string | null {
  const values = placeholders(body).length;
  const words = fixedWords(body);
  const need = values * WORDS_PER_VALUE;
  if (words >= need) return null;
  return `Meta rejects messages with too many values for their length. With ${values} values, write at least ${need} words of your own around them (now ${words}).`;
}

/** The body as Meta wants it: {{1}}, {{2}}, … in order of first use. */
export const metaBody = (body: string) => {
  const keys = placeholders(body);
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => `{{${keys.indexOf(k) + 1}}}`);
};

/** Fills a body with values (for previews and test sends). */
export const fill = (body: string, values: Record<string, string>) => body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => values[k] ?? '');

/** A Meta template name: lower-case letters, digits and underscores. */
export const defaultTemplateName = (event: string) => `stories_${event}`;
