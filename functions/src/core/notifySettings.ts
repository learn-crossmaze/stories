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

/**
 * Org → its settings as this instance last read them, with when that read started. Kept to MAX_CACHED organizations,
 * the oldest reads going first: a command may name any organization before its caller is checked, so the cache must
 * not grow without end.
 */
const cache = new Map<string, { at: number; settings: NotifySettings }>();
const CACHE_MS = 60_000;
const MAX_CACHED = 500;
const STANDARD = new NotifySettings(undefined);
/** The read under way for an organization, so a burst of uses reads once. */
const reading = new Map<string, Promise<boolean>>();

function remember(orgId: string, at: number, settings: NotifySettings) {
  // A read that started earlier never replaces a later one: a slow read must not undo what a save's refresh read.
  const had = cache.get(orgId);
  if (had && had.at > at) return;
  // Put last, so the map stays in the order of the reads and the oldest are dropped first.
  cache.delete(orgId);
  cache.set(orgId, { at, settings });
  for (const key of cache.keys()) {
    if (cache.size <= MAX_CACHED) break;
    cache.delete(key);
  }
}

/** Reads an organization's settings into the cache: false (and logged) when they couldn't be read. */
function read(orgId: string): Promise<boolean> {
  const at = Date.now();
  const p = readNotifySettings(orgId).then(
    (settings) => {
      remember(orgId, at, settings);
      return true;
    },
    (e: unknown) => {
      logger.warn('notifications: could not read the settings', { orgId, error: e instanceof Error ? e.message : String(e) });
      return false;
    },
  );
  reading.set(orgId, p);
  void p.finally(() => {
    if (reading.get(orgId) === p) reading.delete(orgId);
  });
  return p;
}

const readOnce = (orgId: string) => reading.get(orgId) ?? read(orgId);

/** The settings read within the last minute; undefined when there are none (and they are read in the background). */
function fresh(orgId: string): NotifySettings | undefined {
  const c = cache.get(orgId);
  if (c && Date.now() - c.at <= CACHE_MS) return c.settings;
  void readOnce(orgId);
  return undefined;
}

/**
 * Makes sure the organization's settings are in the cache (read when older than a minute). Never fails. Whatever
 * notifies inside a transaction calls it first: the command pipeline (core/callable.ts) for a command naming its
 * organization, `notifyNew` and `queueEventsNow`, and the steps that run outside a command (an online payment,
 * publishing a post), so a notice follows the settings as they were at most a minute ago.
 */
export async function primeNotifySettings(orgId: string | null | undefined): Promise<void> {
  if (!orgId) return;
  const c = cache.get(orgId);
  if (c && Date.now() - c.at <= CACHE_MS) return;
  await readOnce(orgId);
}

/**
 * Reads an organization's settings again now: the step after a save, so the instance that saved applies the change at
 * once (the others within a minute). Never fails: when they can't be read, the copy here counts as old, so the next
 * use reads them again.
 */
export async function refreshNotifySettings(orgId: string): Promise<void> {
  if (await read(orgId)) return;
  const c = cache.get(orgId);
  if (c) c.at = 0;
}

/**
 * The cached settings of an organization, for the in-app channel (core/notify.ts), which is written in the
 * transaction and has no sender to check again: the caller reads them first (`primeNotifySettings`). Not read (a
 * missed prime, or a read that failed): the copy read last, else the standard choices, and they are read in the
 * background.
 */
export function cachedNotifySettings(orgId: string): NotifySettings {
  const c = cache.get(orgId);
  if (c && Date.now() - c.at <= CACHE_MS) return c.settings;
  if (!c && !reading.has(orgId)) logger.warn('notifications: the settings were not read before a notice; the standard choices apply', { orgId });
  void readOnce(orgId);
  return c?.settings ?? STANDARD;
}

/**
 * Whether to queue an event on a channel whose sender checks the settings again when it sends (WhatsApp, email), at
 * a branch (null: the organization's choice). By the settings read within the last minute; without them (this
 * instance hasn't read them, or the read failed), yes: the sender reads them afresh and drops what is off, so a
 * wanted message is never lost to a cache that isn't filled. False for an event not in the registry, or without the
 * channel.
 */
export function channelWanted(orgId: string, branchId: string | null, eventKey: string, channel: Exclude<ChannelKey, 'inApp'>): boolean {
  const event = notifyEvent(eventKey);
  if (!event?.channels[channel]) return false;
  const settings = fresh(orgId);
  return settings ? settings.channel(event, channel, branchId).value : true;
}

/** For tests: how many organizations' settings this instance keeps. */
export const cachedNotifyOrgs = () => cache.size;

/** For tests: forget the cached settings. */
export const clearNotifySettingsCache = () => {
  cache.clear();
  reading.clear();
};
