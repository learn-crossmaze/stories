import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { IN_PRODUCTION } from '../core/modules.js';
import { inspectSecret, sealSecret } from '../core/secrets.js';
import { emailSettingsOf, emailSettingsRef, loadEmailSender } from './email.js';
import { EMAIL_HOSTS, EmailError } from './emailProvider.js';
import { renderEmail } from './emailRender.js';

// Master control → Email (docs/EMAIL.md §1): the one sender of every organization's email, set by a Super Admin.
// Email is off until it is set up and switched on here; each organization then switches it on (the Email module) and
// chooses its emails under Master control → Notifications.

/** What the page shows: the settings, never the key (only whether one is saved). */
export const settings = query('email-settings', z.strictObject({}), async ({ actor }) => {
  actor.requireSuperAdmin();
  const snap = await emailSettingsRef().get();
  const key = inspectSecret(snap, 'apiKey');
  return {
    ...emailSettingsOf(snap),
    hasApiKey: !!key.value,
    // A saved key that no longer opens (sealed with another key, or copied from elsewhere): it has to be entered again.
    keyUnreadable: key.unopenable,
    // The emulators never reach the email service: their emails are only logged.
    provider: IN_PRODUCTION ? ('zeptomail' as const) : ('log' as const),
    updatedAt: snap.get('updatedAt')?.toDate().toISOString() ?? null,
  };
});

/**
 * Saves the sender: on or off, its name and address, the API host and the send-mail token (write-only: left blank,
 * the saved one is kept). Email can be switched on only with an address and a token. Super Admins only; recorded in
 * the platform's audit log, without the token.
 */
export const saveSettings = command(
  'email-saveSettings',
  z.strictObject({
    enabled: z.boolean(),
    fromName: z.string().trim().min(1).max(60),
    fromAddress: z.email('must be an email address, e.g. notifications@storymaze.in').trim().max(200),
    host: z.enum(EMAIL_HOSTS).default('api.zeptomail.in'),
    apiKey: z.string().trim().max(1000).default(''),
  }),
  async ({ actor, input, requestId }, tx) => {
    actor.requireSuperAdmin();
    const ref = emailSettingsRef();
    const snap = await tx.get(ref);
    const saved = inspectSecret(snap, 'apiKey');
    const apiKey = input.apiKey || saved.value;
    if (input.enabled && !apiKey) {
      throw errors.invalid(`${saved.unopenable ? "The saved API key can't be read any more. " : ''}Paste the Mail Agent's send-mail token from ZeptoMail before switching email on.`, 'apiKey');
    }
    const before = snap.exists ? emailSettingsOf(snap) : null;
    const after = { enabled: input.enabled, fromName: input.fromName, fromAddress: input.fromAddress, host: input.host };
    tx.set(ref, {
      ...after,
      // Sealed for this document and field (core/secrets.ts); never returned to a browser.
      apiKey: apiKey ? sealSecret(apiKey, ref, 'apiKey') : null,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
      action: 'email.settings',
      entityType: 'platform',
      entityId: 'email',
      before,
      after: { ...after, keyChanged: !!input.apiKey },
    });
    return { enabled: input.enabled, hasApiKey: !!apiKey };
  },
);

/**
 * Sends a test email with the saved settings (switched on or not), to the address given or the Super Admin's own.
 * It reaches the email service, so who may send it is settled first.
 */
export const sendTest = query('email-sendTest', z.strictObject({ to: z.email().trim().max(200).nullable().default(null) }), async ({ actor, input }) => {
  actor.requireSuperAdmin();
  actor.assertDecided();
  const to = input.to ?? actor.email;
  if (!to) throw errors.invalid('Enter the address to send the test email to.', 'to');
  const sender = await loadEmailSender(true);
  if (!sender) throw errors.conflict('EMAIL_NOT_CONFIGURED', 'Save the sender address and the API key first.');
  const name = sender.settings.fromName ?? 'StoryMaze';
  const email = renderEmail({
    subject: 'Test email from {{organization_name}}',
    body: 'Hello,\n\nThis is a test email from StoryMaze. If you can read it, email is set up and working.',
    values: { organization_name: name },
    brand: { orgName: name, color: null, logoUrl: null },
  });
  try {
    const { messageId } = await sender.provider.send({ to, fromAddress: sender.settings.fromAddress, fromName: name, ...email });
    return { sentTo: to, messageId, provider: sender.provider.kind };
  } catch (e) {
    if (e instanceof EmailError) throw errors.conflict('EMAIL_ERROR', `Email: ${e.message}`);
    throw e;
  }
});
