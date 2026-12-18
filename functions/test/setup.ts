// Every deployed function loads every module (functions/src/index.ts), so WhatsApp and email are always there as
// notification channels (core/channels.ts). A test that loads only the module it tries gets them here too.
import '../src/messaging/whatsapp.js';
import '../src/messaging/email.js';
