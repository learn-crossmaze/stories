// Every deployed function loads WhatsApp and email before it runs anything (`channels()` in functions/src/routes.ts),
// so both are always there as notification channels (core/channels.ts). A test that loads only the module it tries
// gets them here too.
import '../src/messaging/whatsapp.js';
import '../src/messaging/email.js';

import { enablePerf } from '../src/core/perf.js';
import { recordQueries } from './indexAudit/record.js';

// The index audit (test/indexAudit): every query an emulator test runs is recorded, to be checked at the end of the run.
recordQueries();

// The unit tests run without the emulators, which core/options.ts takes for the live project, and have no database to
// write the speed figures to (core/perf.ts writes an instance's first call at once). Tests that look at them switch
// them on.
enablePerf(false);
