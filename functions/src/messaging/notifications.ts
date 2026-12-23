import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { moduleStateAt } from '../core/modules.js';
import { CHANNELS, emailVariables, notifyEvent, recipientsText, SETTABLE_EVENTS, SETTABLE_KEYS, type ChannelKey } from '../core/notifyRegistry.js';
import { NotifySettings, notifySettingsRef, refreshNotifySettings, type EventChoice } from '../core/notifySettings.js';
import { allBranchValues } from '../core/overrides.js';
import { id } from '../core/schemas.js';
import { isSealed } from '../core/secrets.js';
import { emailCol, emailSettingsOf, emailSettingsRef } from './email.js';
import { unknownPlaceholders } from './emailRender.js';

// Master control → Notifications (docs/EMAIL.md §2): every notification StoryMaze sends (the registry,
// core/notifyRegistry.ts), the channels each goes out on (in the app, WhatsApp, email) for the organization and for
// each branch, and the wording of each email. Those who manage the organization's settings (`config.manage`) change
// them; a branch's own switches need the permission at that branch.

/** The page: every event with its channels' standard choices, what the organization and each branch chose, and whether email can go out. */
export const overview = query('notifications-overview', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await actor.require('config.manage', input.orgId);
  const [doc, platform, emailModule] = await Promise.all([notifySettingsRef(input.orgId).get(), emailSettingsRef().get(), moduleStateAt(input.orgId, 'email', null)]);
  const settings = new NotifySettings(doc);
  const platformEmail = emailSettingsOf(platform);
  return {
    events: SETTABLE_EVENTS.map((e) => ({
      key: e.key,
      label: e.label,
      group: e.group,
      audience: e.audience,
      when: e.when,
      who: recipientsText(e.to),
      planned: e.planned ?? false,
      channels: Object.fromEntries(
        CHANNELS.flatMap((c) => {
          const def = e.channels[c];
          return def ? [[c, { standard: def.on, required: def.required ?? false }]] : [];
        }),
      ) as Partial<Record<ChannelKey, { standard: boolean; required: boolean }>>,
      email: e.channels.email ? { ...settings.emailWording(e)!, standardSubject: e.channels.email.subject, standardBody: e.channels.email.body, variables: emailVariables(e) } : null,
      org: settings.orgChoice(e.key),
    })),
    branches: allBranchValues(doc) as Record<string, Record<string, EventChoice>>,
    email: {
      // Set up and switched on by a Super Admin (Master control → Email); the key itself is never read here.
      ready: platformEmail.enabled && !!platformEmail.fromAddress && isSealed(platform.get('apiKey')),
      module: emailModule,
    },
  };
});

const flag = z.boolean().nullable().optional();
const choice = z.strictObject({
  inApp: flag,
  whatsapp: flag,
  email: flag,
  /** The email's wording (the organization's only); null goes back to the standard one. */
  subject: z.string().trim().max(200).nullable().optional(),
  body: z.string().trim().max(5000).nullable().optional(),
});

/** A stored choice without what isn't set. */
const tidy = (c: EventChoice): EventChoice => Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined && v !== null)) as EventChoice;

/**
 * Switches events' channels on or off for the organization (branchId null) or for one branch, and rewords the
 * organization's emails. For each event only what is sent changes: true or false keeps a choice, null goes back to
 * the organization's (for a branch) or the standard one. A channel an event doesn't have, or one that is always on,
 * can't be switched; an email's wording may use only its event's values. Notifications follow the change within a
 * minute (core/notifySettings.ts).
 */
export const set = command(
  'notifications-set',
  z.strictObject({ orgId: id, branchId: id.nullable().default(null), events: z.partialRecord(z.enum(SETTABLE_KEYS), choice) }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('config.manage', input.orgId, input.branchId ?? undefined, tx);
    const ref = notifySettingsRef(input.orgId);
    const [doc, branch] = await Promise.all([tx.get(ref), input.branchId ? tx.get(db.doc(`orgs/${input.orgId}/branches/${input.branchId}`)) : Promise.resolve(null)]);
    if (branch && !branch.exists) throw errors.notFound('Branch');
    if (branch && branch.get('status') !== 'ACTIVE') throw errors.conflict('BRANCH_ARCHIVED', 'Archived branches cannot be changed.');
    const entries = Object.entries(input.events) as [string, z.infer<typeof choice>][];
    if (!entries.length) throw errors.invalid('Choose what to change.');
    const settings = new NotifySettings(doc);
    const before: Record<string, EventChoice> = {};
    const after: Record<string, EventChoice> = {};
    const writes: Record<string, Record<string, unknown>> = {};
    for (const [key, c] of entries) {
      const event = notifyEvent(key)!;
      const at = (field: string) => `events.${key}.${field}`;
      for (const ch of CHANNELS) {
        const v = c[ch];
        if (v === undefined) continue;
        const def = event.channels[ch];
        if (!def) throw errors.invalid(`“${event.label}” isn't sent ${ch === 'inApp' ? 'in the app' : ch === 'whatsapp' ? 'on WhatsApp' : 'by email'}.`, at(ch));
        if (def.required && v === false) throw errors.invalid(`“${event.label}” is always shown in the app: it says something is failing.`, at(ch));
      }
      if (c.subject !== undefined || c.body !== undefined) {
        if (input.branchId) throw errors.invalid("An email's wording is the organisation's: change it without a branch.", at('subject'));
        if (!event.channels.email) throw errors.invalid(`“${event.label}” has no email.`, at('subject'));
        const known = emailVariables(event).map((x) => x.key);
        for (const field of ['subject', 'body'] as const) {
          const text = c[field];
          if (text === undefined || text === null) continue;
          if (!text) throw errors.invalid(field === 'subject' ? 'Write a subject, or go back to the standard one.' : 'Write the email, or go back to the standard one.', at(field));
          const unknown = unknownPlaceholders(text, known);
          if (unknown.length) throw errors.invalid(`This email can't fill ${unknown.map((u) => `{{${u}}}`).join(', ')}. Use only the values listed.`, at(field));
        }
      }
      const was = input.branchId ? settings.branchChoice(input.branchId, key) : settings.orgChoice(key);
      const now: EventChoice = { ...was };
      const write: Record<string, unknown> = {};
      for (const field of [...CHANNELS, 'subject', 'body'] as const) {
        const v = c[field];
        if (v === undefined) continue;
        write[field] = v === null ? FieldValue.delete() : v;
        if (v === null) delete now[field];
        else (now as Record<string, unknown>)[field] = v;
      }
      if (JSON.stringify(tidy(was)) === JSON.stringify(tidy(now))) continue;
      before[key] = tidy(was);
      after[key] = tidy(now);
      writes[key] = write;
    }
    const changed = Object.keys(writes);
    if (!changed.length) return { changed };
    const stamp = { updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid };
    tx.set(ref, input.branchId ? { branches: { [input.branchId]: writes }, ...stamp } : { events: writes, ...stamp }, { merge: true });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: input.branchId ? 'config.notifications.branch' : 'config.notifications',
      entityType: 'config',
      entityId: 'notifications',
      branchId: input.branchId,
      before,
      after,
    });
    return { changed };
  },
  // This instance reads the settings again, so it applies the change at once; the others within a minute
  // (core/notifySettings.ts). Never fails; safe to repeat.
  async (_result, ctx) => {
    if (ctx.orgId) await refreshNotifySettings(ctx.orgId);
  },
);

/** The organization's latest emails and what happened to each (queued, sent, skipped, failed), newest first. */
export const emailLog = query('notifications-emailLog', z.strictObject({ orgId: id, limit: z.number().int().min(1).max(100).default(50) }), async ({ actor, input }) => {
  await actor.require('config.manage', input.orgId);
  const snap = await emailCol(input.orgId).orderBy('at', 'desc').limit(input.limit).get();
  return {
    emails: snap.docs.map((d) => ({
      id: d.id,
      event: d.get('event') as string,
      branchId: (d.get('branchId') as string | null) ?? null,
      to: (d.get('toMasked') as string | null) ?? null,
      recipient: (d.get('recipientName') as string | null) ?? null,
      subject: (d.get('subject') as string | null) ?? null,
      status: d.get('status') as string,
      attempts: (d.get('attempts') as number | undefined) ?? 0,
      error: (d.get('error') as string | null) ?? null,
      at: d.get('at')?.toDate().toISOString() ?? null,
    })),
  };
});
