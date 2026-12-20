// Enquiries (docs/ENQUIRIES.md): people who may join, per branch, from wherever they came (the counter, the website,
// a member's referral link, Facebook and Instagram lead forms); their follow-ups and the day's list; turning them
// into members; the figures per source and per member of staff; refer-a-friend and its reward. Nothing imports this
// module but the composition root (routes.ts, index.ts).
import { inModule } from '../core/modules.js';
import * as convert from './convert.js';
import * as enquiries from './enquiries.js';
import * as meta from './meta.js';
import * as referrals from './referrals.js';
import * as settings from './settings.js';
import * as website from './website.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = inModule('enquiries', {
  'enquiries-list': enquiries.list,
  'enquiries-form': enquiries.form,
  'enquiries-get': enquiries.get,
  'enquiries-due': enquiries.due,
  'enquiries-overview': enquiries.overview,
  'enquiries-create': enquiries.create,
  'enquiries-update': enquiries.update,
  'enquiries-setStatus': enquiries.setStatus,
  'enquiries-addFollowUp': enquiries.addFollowUp,
  'enquiries-doneFollowUp': enquiries.doneFollowUp,
  'enquiries-convert': convert.convert,
  'enquiries-linkMember': convert.linkMember,
  'enquiries-unlinkMember': convert.unlinkMember,
  'enquiries-fromWebsite': website.fromWebsite,
  'enquiries-settings': settings.get,
  'enquiries-saveSettings': settings.save,
  'enquiries-saveBranchSettings': settings.saveForBranch,
  'enquiries-metaSettings': meta.settings,
  'enquiries-metaSave': meta.save,
  'enquiries-metaCheck': meta.check,
  'enquiries-metaRetry': meta.retry,
});

/** The member app's: checked at the member's home branch (`branchId`). */
export const memberRoutes = inModule('enquiries', {
  'me-referral': referrals.mine,
});

/** The website's referral page (GET and POST /api/refer), joined to the sitePublic function in functions/src/index.ts. */
export { handleReferPublic } from './referrals.js';
/** Facebook and Instagram lead ads: Meta's webhook (…/metaLeadsWebhook?o=<orgId>). */
export { handleMetaLeadsWebhook } from './meta.js';
/** The trigger on new website submissions: a membership enquiry becomes an enquiry where the branch's setting says so. */
export { takeInSubmission } from './website.js';
/** The hourly job: follow-up reminders and lead retries. */
export { runEnquiriesJob } from './job.js';
