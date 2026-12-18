// WhatsApp messages: per-branch connection, templates, sending (docs/WHATSAPP.md). Email: the platform's sender and
// sending (docs/EMAIL.md). The notification registry's settings (Master control → Notifications).
import { inModule } from '../core/modules.js';
import * as email from './email.js';
import * as emailSettings from './emailSettings.js';
import * as notifications from './notifications.js';
import * as outbox from './outbox.js';
import * as settings from './settings.js';

/**
 * All of WhatsApp messages (core/modules.ts). Master control → Email (Super Admins) and → Notifications (those who
 * manage the organization's settings) are in the core: they can be set up before the Email module is switched on,
 * and the in-app and WhatsApp choices stay reachable whatever is switched off. The Email module decides only whether
 * emails are sent.
 */
export const routes = {
  ...inModule('whatsapp', {
    'whatsapp-overview': settings.overview,
    'whatsapp-saveConnection': settings.saveConnection,
    'whatsapp-saveTemplate': settings.saveTemplate,
    'whatsapp-addTemplates': settings.addTemplates,
    'whatsapp-switchTemplates': settings.switchTemplates,
    'whatsapp-removeTemplate': settings.removeTemplate,
    'whatsapp-submitTemplate': settings.submitTemplate,
    'whatsapp-syncTemplates': settings.syncTemplates,
    'whatsapp-sendTest': settings.sendTest,
    'whatsapp-log': settings.log,
  }),
  ...inModule('core', {
    'email-settings': emailSettings.settings,
    'email-saveSettings': emailSettings.saveSettings,
    'email-sendTest': emailSettings.sendTest,
    'notifications-overview': notifications.overview,
    'notifications-set': notifications.set,
    'notifications-emailLog': notifications.emailLog,
  }),
};

// What the senders run as each message is queued (functions/src/index.ts declares their triggers).
export const sendWhatsApp = outbox.deliver;
export const sendEmail = email.deliverEmail;
export const handleWhatsAppWebhook = outbox.handleWebhook;
