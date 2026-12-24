// Insights (docs/INSIGHTS.md): the dashboard's branches side by side and their targets, the overviews of members,
// lending and the catalogue, the monthly branch report, and each staff member's daily summary, with its email at
// 11 am for those who haven't read it. Reads only, apart from the targets, the summaries, their "Got it" and the
// emails they queue: it builds on the other modules' data and sends through the email channel (messaging), which
// never imports it; only the composition root (routes.ts, index.ts) and the weekly reviews do.
import { inModule } from '../core/modules.js';
import { sideBySide } from './branches.js';
import { dashboard } from './dashboard.js';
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
  // The dashboard's cards (D180): always there; each card follows its own module's switch and right.
  ...inModule('core', { 'insights-dashboard': dashboard }),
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

/** The job that emails the summaries still unread at 11 am (EMAIL_HOUR; declared in functions/src/index.ts). */
export { emailDailySummaries } from './summaryEmail.js';
