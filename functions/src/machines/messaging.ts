import { StateMachine } from '../core/stateMachine.js';

export const WHATSAPP_STATUSES = ['QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'READ', 'SKIPPED', 'FAILED'] as const;
export type WhatsAppStatus = (typeof WHATSAPP_STATUSES)[number];

/**
 * A WhatsApp message in the outbox (messaging/outbox.ts; docs/WHATSAPP.md). Meta's delivery reports make only the
 * moves marked `by: ['report']`, checked against the status stored when the report is saved: a late or repeated
 * report is skipped (`canMoveBy`), never written back.
 */
export const whatsAppMachine = new StateMachine<WhatsAppStatus>({
  name: 'whatsapp',
  title: 'WhatsApp message',
  collection: 'orgs/{orgId}/whatsappOutbox',
  summary:
    'A WhatsApp message, queued in the same transaction as the change it reports and sent through Meta Cloud API. A message for a branch ' +
    'without WhatsApp, or for an event it has switched off, is deleted rather than kept. Meta reports delivery and reading through the ' +
    "branch's webhook, each checked against the message's status as stored when it is saved; a late, repeated or simultaneous report never " +
    'takes a message back (a message read stays read). A send try saves its outcome the same way: a message the 15-minute check has ' +
    'already closed as failed is never queued again or marked sent by a late try.',
  states: {
    QUEUED: 'waiting to be sent',
    SENDING: 'being sent',
    SENT: 'sent',
    DELIVERED: 'delivered',
    READ: 'read',
    SKIPPED: 'skipped',
    FAILED: 'failed',
  },
  initial: ['QUEUED'],
  transitions: [
    {
      from: 'QUEUED',
      to: 'SENDING',
      note: 'A send try claims it: its trigger, or the maintenance job (a retry that is due, or a trigger that never ran). Each claim counts a try.',
      by: ['system'],
    },
    { from: 'SENDING', to: 'SENT', note: 'Meta took it. It is never sent again, whatever fails after that.', by: ['system'] },
    {
      from: 'SENDING',
      to: 'QUEUED',
      note: "The try failed in a way that may pass (Meta couldn't be reached, asked to slow down or failed on its side): queued again, up to 5 tries over about six hours.",
      by: ['system'],
    },
    { from: 'SENDING', to: 'SKIPPED', note: 'Nobody to send it to: no mobile number, or the member asked for no WhatsApp messages.', by: ['system'] },
    {
      from: 'SENDING',
      to: 'FAILED',
      note:
        'Refused for good, out of tries, sent without an answer (not sent again, in case it went out), or interrupted for 15 minutes. ' +
        "Five failures at a branch in a day alert the branch's WhatsApp managers.",
      by: ['system'],
    },
    { from: 'SENT', to: 'DELIVERED', note: 'Meta reports it delivered (webhook).', by: ['report'] },
    { from: 'SENT', to: 'READ', note: 'Meta reports it read.', by: ['report'] },
    { from: 'DELIVERED', to: 'READ', note: 'Meta reports it read.', by: ['report'] },
    { from: 'SENT', to: 'FAILED', note: 'Meta reports it could not be delivered.', by: ['report'] },
    { from: 'DELIVERED', to: 'FAILED', note: 'Meta reports it failed after all.', by: ['report'] },
  ],
});

export const EMAIL_STATUSES = ['QUEUED', 'SENDING', 'SENT', 'SKIPPED', 'FAILED'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

/** An email in the outbox (messaging/email.ts; docs/EMAIL.md). Sent through the same steps as a WhatsApp message (core/outbox.ts). */
export const emailMachine = new StateMachine<EmailStatus>({
  name: 'email',
  title: 'email',
  collection: 'orgs/{orgId}/emailOutbox',
  summary:
    'An email, queued in the same transaction as the change it reports (or by a job) and sent through the email provider after the commit. ' +
    'An email that can no longer go out (email not set up, the Email module or the event switched off since) is deleted rather than kept. ' +
    'A send try saves its outcome against the status stored then: one the 15-minute check has already closed as failed is never queued ' +
    'again or marked sent by a late try.',
  states: {
    QUEUED: 'waiting to be sent',
    SENDING: 'being sent',
    SENT: 'sent',
    SKIPPED: 'skipped',
    FAILED: 'failed',
  },
  initial: ['QUEUED'],
  transitions: [
    {
      from: 'QUEUED',
      to: 'SENDING',
      note: 'A send try claims it: its trigger, or the maintenance job (a retry that is due, or a trigger that never ran). Each claim counts a try.',
      by: ['system'],
    },
    { from: 'SENDING', to: 'SENT', note: 'The email provider took it. It is never sent again, whatever fails after that.', by: ['system'] },
    {
      from: 'SENDING',
      to: 'QUEUED',
      note: "The try failed in a way that may pass (the provider couldn't be reached, asked to slow down or failed on its side): queued again, up to 5 tries over about six hours.",
      by: ['system'],
    },
    { from: 'SENDING', to: 'SKIPPED', note: 'Nobody to send it to: no email address.', by: ['system'] },
    {
      from: 'SENDING',
      to: 'FAILED',
      note:
        'Refused for good, out of tries, sent without an answer (not sent again, in case it went out), or interrupted for 15 minutes. ' +
        'Five failures in an organization in a day alert those who manage its settings.',
      by: ['system'],
    },
  ],
});
