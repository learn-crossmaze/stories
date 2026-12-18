// Insights (docs/INSIGHTS.md): the dashboard's branches side by side and their targets, the overviews of members,
// lending and the catalogue, the monthly branch report, and each staff member's daily summary. Reads only, apart
// from the targets, the summaries and their "Got it": it builds on the other modules' data, and nothing imports it
// but the composition root (routes.ts, index.ts), which is also where the email channel is to be joined to it.
import { inModule } from '../core/modules.js';
import { sideBySide } from './branches.js';
import * as overviews from './overviews.js';
import { report } from './report.js';
import * as summary from './summary.js';
import { setTargets } from './targets.js';

/**
 * Each action's module (core/modules.ts). Both modules came after the switches, so they are Off on the live project
 * until a Super Admin switches them on (docs/DECISIONS.md D37): nobody has seen these screens yet, so leaving them
 * out surprises no one, and a 10 am window for every member of staff is a change an organization should choose.
 */
export const routes = {
  ...inModule('insights', {
    'insights-branches': sideBySide,
    'insights-setTargets': setTargets,
    'insights-members': overviews.members,
    'insights-lending': overviews.lendingOverview,
    'insights-catalogue': overviews.catalogue,
    'insights-report': report,
  }),
  ...inModule('dailySummary', {
    'summary-today': summary.today,
    'summary-read': summary.read,
    'summary-snooze': summary.snooze,
    'summary-reads': summary.reads,
  }),
};

/** The morning job that writes everyone's summary (09:45 India time; declared in functions/src/index.ts). */
export const buildDailySummaries = summary.buildDailySummaries;

/**
 * The email channel's hook: the summaries still unread at 11 am, and claiming one before it is sent. The channel's
 * job is joined to these in the composition root (functions/src/index.ts), so neither module imports the other.
 */
export { EMAIL_HOUR, markSummaryEmailed, unreadSummaries, type UnreadSummary } from './summary.js';
