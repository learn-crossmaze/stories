import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { db } from './firebase.js';
import { notifyEvent, type ChannelKey, type NotifyEvent } from './notifyRegistry.js';
import { branchValues, inEffect, type InEffect } from './overrides.js';

/**
 * An organization's choices for the notification registry (Master control → Notifications; docs/EMAIL.md §2), kept
 * at orgs/{orgId}/config/notifications:
 *
 *   events.{event}            { inApp?, whatsapp?, email?: boolean, subject?, body?: string }
 *   branches.{branchId}.{event} { inApp?, whatsapp?, email?: boolean }
 *
 * A switch a branch sets wins over the organization's, which wins over the registry's standard one
 * (core/overrides.ts). The email's wording is the organization's alone. A channel marked `required` is always on.
 */
export interface EventChoice {
  inApp?: boolean;
  whatsapp?: boolean;
  email?: boolean;
  subject?: string;
  body?: string;
}

export const notifySettingsRef = (orgId: string) => db.doc(`orgs/${orgId}/config/notifications`);

/** What a settings document holds, read once. */
export class NotifySettings {
  constructor(private readonly doc: DocumentSnapshot | undefined) {}

  /** The organization's own choices for an event. */
  orgChoice(event: string): EventChoice {
    const all = this.doc?.exists ? (this.doc.get('events') as Record<string, EventChoice> | undefined) : undefined;
    const own = all && typeof all === 'object' ? all[event] : undefined;
    return own && typeof own === 'object' ? own : {};
  }

  /** A branch's own switches for an event. */
  branchChoice(branchId: string | null, event: string): EventChoice {
    const own = branchValues(this.doc, branchId)[event];
    return own && typeof own === 'object' ? (own as EventChoice) : {};
  }

  /**
   * Whether `event` goes out on `channel` at a branch (null: the organization's choice), and where that comes from.
   * A channel the event doesn't have is off; a required one is on.
   */
  channel(event: NotifyEvent, channel: ChannelKey, branchId: string | null): InEffect<boolean> {
    const def = event.channels[channel];
    if (!def) return { value: false, from: 'default' };
    if (def.required) return { value: true, from: 'default' };
    const flag = (c: EventChoice) => (typeof c[channel] === 'boolean' ? c[channel] : undefined);
    return inEffect(flag(this.branchChoice(branchId, event.key)), flag(this.orgChoice(event.key)), def.on);
  }

  /** The email's subject and body: the organization's wording, else the standard one. */
  emailWording(event: NotifyEvent): { subject: string; body: string; reworded: boolean } | null {
    const std = event.channels.email;
    if (!std) return null;
    const own = this.orgChoice(event.key);
    const subject = typeof own.subject === 'string' && own.subject.trim() ? own.subject : std.subject;
    const body = typeof own.body === 'string' && own.body.trim() ? own.body : std.body;
    return { subject, body, reworded: subject !== std.subject || body !== std.body };
  }
}

/** Reads an organization's settings now (senders and the settings page). */
export async function readNotifySettings(orgId: string): Promise<NotifySettings> {
  return new NotifySettings(await notifySettingsRef(orgId).get());
}

// ------------------------------------------------------------------ the cached copy, for queueing in a transaction

/** Org → its settings, read at most once a minute per instance. */
const cache = new Map<string, { at: number; settings: NotifySettings }>();
const CACHE_MS = 60_000;
const STANDARD = new NotifySettings(undefined);

async function refresh(orgId: string) {
  try {
    cache.set(orgId, { at: Date.now(), settings: await readNotifySettings(orgId) });
  } catch (e) {
    // Unknown stays unknown: the standard choices apply until it can be read.
    logger.warn('notifications: could not read the settings', { orgId, error: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * Makes sure the organization's settings are in the cache (read when older than a minute). Never fails. The command
 * pipeline (core/callable.ts) and `notifyNew` call it before they may notify, alongside their first read, so a
 * notification written in a transaction follows the settings as they were at most a minute ago.
 */
export async function primeNotifySettings(orgId: string | null | undefined): Promise<void> {
  if (!orgId) return;
  const c = cache.get(orgId);
  if (c && Date.now() - c.at <= CACHE_MS) return;
  await refresh(orgId);
}

/**
 * The cached settings of an organization (for code that can't wait, such as a write inside a transaction). Not read
 * yet: the standard choices, and it is read in the background.
 */
export function cachedNotifySettings(orgId: string): NotifySettings {
  const c = cache.get(orgId);
  if (!c || Date.now() - c.at > CACHE_MS) void refresh(orgId);
  return c?.settings ?? STANDARD;
}

/** Whether an event goes out on a channel at a branch, by the cached settings (false for an event not in the registry). */
export function channelWanted(orgId: string, branchId: string | null, eventKey: string, channel: ChannelKey): boolean {
  const event = notifyEvent(eventKey);
  if (!event) return false;
  return cachedNotifySettings(orgId).channel(event, channel, branchId).value;
}

/** Forgets an organization's cached settings (the instance that saves a change applies it at once). */
export const forgetNotifySettings = (orgId: string) => cache.delete(orgId);

/** For tests: forget the cached settings. */
export const clearNotifySettingsCache = () => cache.clear();
