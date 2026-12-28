import type { DocumentReference, Transaction, WriteBatch } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { db } from './firebase.js';
import { notifyEvent } from './notifyRegistry.js';
import { primeNotifySettings } from './notifySettings.js';
import { openSecret, sealSecret } from './secrets.js';

/**
 * The channels a notification can be queued on besides the app: WhatsApp and email (docs/EMAIL.md §3). Each is run
 * by the messaging module, which registers its queue here when it loads (messaging/whatsapp.ts, messaging/email.ts),
 * so the core can send through it without importing a module (D27). Every deployed function loads both before it runs
 * anything (`channels()` in functions/src/routes.ts), so in production both are always there.
 */
export type QueueChannel = 'whatsapp' | 'email';

export interface QueuedMessage {
  orgId: string;
  branchId: string | null;
  /** The registry's event (core/notifyRegistry.ts); `staff_alert` for the WhatsApp copy of a staff notice. */
  event: string;
  /** Who receives it: a member (or their guardian) or a staff account. */
  memberId?: string;
  uid?: string;
  /**
   * Or someone with an employee record but no sign-in yet (a new joiner, hr/joining.ts): WhatsApp goes to the mobile
   * on their record. Email to them is sent with `to`.
   */
  employeeId?: string;
  /** Or someone outside StoryMaze by their address (a vendor, for an event whose audience is `VENDOR`; email only). */
  to?: { email: string; name: string };
  /** A file in Cloud Storage sent with the email (its path in the file register, core/files.ts); email only. */
  attachment?: { path: string; fileName: string; contentType: string };
  /** Values the event knows; the sender adds names, contact details and the branch. */
  vars?: Record<string, string>;
  /**
   * Values that must not be kept readable, such as a joining link that works without signing in (D144): sealed with
   * the functions' key on the queued message (`secretVars`, core/secrets.ts) and opened only by the sender.
   */
  secretVars?: Record<string, string>;
  /** What it is about, e.g. { loanIds } or { subscriptionId } (for the log). */
  ref?: Record<string, string | string[] | null>;
  /** Fixed id for messages that may be queued more than once (a job's, or a step's that may run again); the second create fails. */
  id?: string;
  /**
   * A staff notice's WhatsApp copy (`staff_alert`, the one staff template): the notice's event and branch, whose
   * switches the sender checks again when it sends.
   */
  notice?: { event: string; branchId: string | null };
}

export interface Channel {
  /** Where the message with this id is queued. */
  ref(orgId: string, id: string): DocumentReference;
  /**
   * Queues a message in the caller's transaction or batch (writes only), so it goes out exactly when the change it
   * reports commits; false when the event is off on this channel (nothing written). Where the settings haven't been
   * read on this instance it is queued, and the sender, which reads them afresh, decides (core/notifySettings.ts).
   */
  queue(writer: Transaction | WriteBatch, m: QueuedMessage): boolean;
}

const channels: Partial<Record<QueueChannel, Channel>> = {};

export function registerChannel(key: QueueChannel, channel: Channel) {
  channels[key] = channel;
}

/** A channel's queue; undefined (and logged) when its module isn't loaded. */
export function channelQueue(key: QueueChannel): Channel | undefined {
  const c = channels[key];
  if (!c) logger.error(`notifications: the ${key} channel is not loaded, so nothing was queued on it`);
  return c;
}

/**
 * Queues an event of the registry on every channel it has besides the app (WhatsApp for an event with a template of
 * its own, email), each where the organization (and branch) has it on (the sender checks again). A caller outside a
 * command that names its organization calls `primeNotifySettings` first, so nothing is queued that the organization
 * has off. For member events and jobs; a staff notice in the app goes through `notify` (core/notify.ts), which
 * queues its copies itself.
 */
export function queueEvent(writer: Transaction | WriteBatch, m: QueuedMessage): { whatsapp: boolean; email: boolean } {
  const event = notifyEvent(m.event);
  if (!event) throw new Error(`notifications: unknown event ${m.event}`);
  const whatsapp = event.channels.whatsapp?.body ? (channelQueue('whatsapp')?.queue(writer, m) ?? false) : false;
  const email = event.channels.email ? (channelQueue('email')?.queue(writer, m) ?? false) : false;
  return { whatsapp, email };
}

/** Messages written per batch by `queueEventsNow` (each up to two writes). */
const PAGE = 200;

/**
 * Queues events outside any transaction, a page at a time: for jobs and steps after a commit, which may run again
 * after failing part way (the hourly renewal reminders, messaging/outbox.ts `queueRenewalReminders`). Every message
 * needs a fixed `id`: one already queued on a channel is left alone, so nobody hears twice. Resolves to how many
 * messages were newly queued on some channel.
 */
export async function queueEventsNow(list: (QueuedMessage & { id: string })[]): Promise<number> {
  await Promise.all([...new Set(list.map((m) => m.orgId))].map((o) => primeNotifySettings(o)));
  let queued = 0;
  for (let i = 0; i < list.length; i += PAGE) {
    const page = list.slice(i, i + PAGE);
    for (let attempt = 1; ; attempt++) {
      const plans = page.flatMap((m) => {
        const event = notifyEvent(m.event);
        if (!event) throw new Error(`notifications: unknown event ${m.event}`);
        const on: QueueChannel[] = [];
        if (event.channels.whatsapp?.body) on.push('whatsapp');
        if (event.channels.email) on.push('email');
        return on.flatMap((key) => {
          const channel = channelQueue(key);
          return channel ? [{ m, channel, ref: channel.ref(m.orgId, m.id) }] : [];
        });
      });
      if (!plans.length) break;
      const there = await db.getAll(...plans.map((p) => p.ref));
      const batch = db.batch();
      const fresh = new Set<QueuedMessage>();
      plans.forEach((p, n) => {
        if (!there[n].exists && p.channel.queue(batch, p.m)) fresh.add(p.m);
      });
      try {
        await batch.commit();
        queued += fresh.size;
        break;
      } catch (e) {
        // ALREADY_EXISTS: another run queued some of them meanwhile; read again and queue the rest.
        if ((e as { code?: unknown }).code !== 6 || attempt >= 2) throw e;
      }
    }
  }
  return queued;
}

/** The field of a queued message that holds its sealed values. */
const SECRET_FIELD = 'secretVars';

/** `secretVars` sealed for the queued message `ref` (null when there are none). */
export const sealVars = (vars: Record<string, string> | undefined, ref: DocumentReference): string | null =>
  vars && Object.keys(vars).length ? sealSecret(JSON.stringify(vars), ref, SECRET_FIELD) : null;

/** A queued message's sealed values, opened (none: an empty object). */
export function openVars(message: { ref: DocumentReference; get: (field: string) => unknown }): Record<string, string> {
  const stored = message.get(SECRET_FIELD);
  if (typeof stored !== 'string' || !stored) return {};
  const parsed = JSON.parse(openSecret(stored, message.ref, SECRET_FIELD)) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)]));
}
