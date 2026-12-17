// WhatsApp messages: per-branch connection, templates, sending (docs/WHATSAPP.md).
import { inModule } from '../core/modules.js';
import * as outbox from './outbox.js';
import * as settings from './settings.js';

/** All of WhatsApp messages (core/modules.ts). */
export const routes = inModule('whatsapp', {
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
});

export const sendWhatsApp = outbox.sendQueued;
export const handleWhatsAppWebhook = outbox.handleWebhook;
