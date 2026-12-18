// Feedback (docs/FEEDBACK.md): forms staff make and publish for chosen branches, answered by members in the member
// app and by anyone through the website's feedback page (a link or QR code), and their results. The printable QR
// posters are made in the console from what is here and the branch's details. Nothing imports this module but the
// composition root (routes.ts, index.ts).
import { inModule } from '../core/modules.js';
import * as forms from './forms.js';
import * as member from './member.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D32). */
export const routes = inModule('feedback', {
  'feedback-saveForm': forms.saveForm,
  'feedback-publish': forms.publish,
  'feedback-close': forms.close,
  'feedback-forms': forms.forms,
  'feedback-results': forms.results,
  'feedback-responses': forms.responses,
});

/** The member app's: checked at the member's home branch (`branchId`). */
export const memberRoutes = inModule('feedback', {
  'me-feedback': member.mine,
  'me-feedbackAnswer': member.answer,
});

/** The website's feedback page (GET and POST /api/feedback), joined to the sitePublic function in functions/src/index.ts. */
export { handleFeedbackPublic } from './public.js';
