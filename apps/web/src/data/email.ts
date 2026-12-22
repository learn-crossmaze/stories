// Master control → Email (docs/EMAIL.md §1): the one sender of every organization's email, set by a Super Admin, and
// Master control → Notifications (§2): which notifications go out in the app, on WhatsApp and by email, for the
// organization and each branch, and each email's wording. Server: functions/src/messaging/emailSettings.ts and
// functions/src/messaging/notifications.ts; the list of notifications is functions/src/core/notifyRegistry.ts.
import { call, command } from './api';
import type { ModuleState } from './modules';

export const EMAIL_HOSTS = ['api.zeptomail.in', 'api.zeptomail.com', 'api.zeptomail.eu'] as const;
export type EmailHost = (typeof EMAIL_HOSTS)[number];

export interface EmailSettings {
  enabled: boolean;
  fromName: string | null;
  fromAddress: string | null;
  host: EmailHost;
  /** A key is saved (the page never sees it). */
  hasApiKey: boolean;
  /** The saved key can no longer be opened (it was saved under another server key): it has to be entered again. */
  keyUnreadable: boolean;
  /** The emulators only log their emails. */
  provider: 'zeptomail' | 'log';
  updatedAt: string | null;
}

export interface EmailSettingsInput {
  enabled: boolean;
  fromName: string;
  fromAddress: string;
  host: EmailHost;
  /** Empty keeps the saved key. */
  apiKey: string;
}

export const loadEmailSettings = () => call<EmailSettings>('email-settings', {});
export const saveEmailSettings = (input: EmailSettingsInput) => command<{ enabled: boolean; hasApiKey: boolean }>('email-saveSettings', { ...input });
/** To the address given, or the signed-in Super Admin's own. */
export const sendTestEmail = (to: string | null) => call<{ sentTo: string; messageId: string | null; provider: string }>('email-sendTest', { to });

export type ChannelKey = 'inApp' | 'whatsapp' | 'email';
export const CHANNELS: ChannelKey[] = ['inApp', 'whatsapp', 'email'];

export type EventGroup = 'MEMBERSHIP' | 'PAYMENTS' | 'BORROWING' | 'RESERVATIONS' | 'DELIVERY' | 'STAFF' | 'VENDORS' | 'ALERTS';

export interface EventVariable {
  key: string;
  label: string;
  sample: string;
}

/** A stored choice: a channel on or off, and (the organization's only) an email's own wording. */
export interface EventChoice {
  inApp?: boolean;
  whatsapp?: boolean;
  email?: boolean;
  subject?: string;
  body?: string;
}

export interface NotifyEvent {
  key: string;
  label: string;
  group: EventGroup;
  audience: 'MEMBER' | 'STAFF' | 'VENDOR';
  when: string;
  /** Who gets it, in words. */
  who: string;
  /** StoryMaze doesn't send it yet: it can be chosen now and goes out once it does. */
  planned: boolean;
  /** The channels it may use, each with its standard choice; a required one is always on. */
  channels: Partial<Record<ChannelKey, { standard: boolean; required: boolean }>>;
  email: { subject: string; body: string; reworded: boolean; standardSubject: string; standardBody: string; variables: EventVariable[] } | null;
  /** The organization's choice. */
  org: EventChoice;
}

export interface NotifyOverview {
  events: NotifyEvent[];
  /** Each branch's own choices, by branch id and event. */
  branches: Record<string, Record<string, EventChoice>>;
  email: { ready: boolean; module: ModuleState };
}

export interface LoggedEmail {
  id: string;
  event: string;
  branchId: string | null;
  to: string | null;
  recipient: string | null;
  subject: string | null;
  status: string;
  attempts: number;
  error: string | null;
  at: string | null;
}

/** What to change for one event: true or false keeps a choice, null goes back to the organization's (or the standard). */
export type ChoiceChange = { [K in keyof EventChoice]?: EventChoice[K] | null };

export const loadNotifications = (orgId: string) => call<NotifyOverview>('notifications-overview', { orgId });
export const setNotifications = (orgId: string, branchId: string | null, events: Record<string, ChoiceChange>) => command<{ changed: string[] }>('notifications-set', { orgId, branchId, events });
export const loadEmailLog = (orgId: string) => call<{ emails: LoggedEmail[] }>('notifications-emailLog', { orgId });

/** Whether a channel is on: a branch's own choice, else the organization's, else the standard one (core/notifySettings.ts). */
export function channelOn(e: NotifyEvent, ch: ChannelKey, branchOwn?: EventChoice): { on: boolean; from: 'branch' | 'org' | 'standard' } {
  const def = e.channels[ch];
  if (!def) return { on: false, from: 'standard' };
  if (def.required) return { on: true, from: 'standard' };
  const own = branchOwn?.[ch];
  if (own !== undefined) return { on: own, from: 'branch' };
  const org = e.org[ch];
  if (org !== undefined) return { on: org, from: 'org' };
  return { on: def.standard, from: 'standard' };
}

/** The `{{name}}` placeholders a text uses that aren't among `known` (the server refuses them too: core/notifyRegistry.ts). */
export function unknownPlaceholders(text: string, known: string[]): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)) if (!known.includes(m[1]) && !found.includes(m[1])) found.push(m[1]);
  return found;
}
