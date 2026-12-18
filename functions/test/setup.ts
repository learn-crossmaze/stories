// Every deployed function loads WhatsApp and email before it runs anything (`channels()` in functions/src/routes.ts),
// so both are always there as notification channels (core/channels.ts). A test that loads only the module it tries
// gets them here too.
import '../src/messaging/whatsapp.js';
import '../src/messaging/email.js';

import { recordQueries } from './indexAudit/record.js';

// The index audit (test/indexAudit): every query an emulator test runs is recorded, to be checked at the end of the run.
recordQueries();
