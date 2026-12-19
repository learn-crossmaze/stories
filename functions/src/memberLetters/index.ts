// Member letters and certificates: templates, issuing (one or in bulk), the register, the member's download and the
// website's check (docs/MEMBER_LETTERS.md).
import { inModule } from '../core/modules.js';
import * as letters from './letters.js';

export { finishPendingLetters } from './letters.js';
export { handleVerifyPublic } from './verify.js';

/** Staff actions (members router), all of Member letters (core/modules.ts). */
export const routes = inModule('memberLetters', {
  'memberLetters-templates': letters.templates,
  'memberLetters-saveTemplate': letters.saveTemplate,
  'memberLetters-setTemplateStatus': letters.setTemplateStatus,
  'memberLetters-preview': letters.preview,
  'memberLetters-issue': letters.issue,
  'memberLetters-list': letters.list,
  'memberLetters-pdf': letters.pdf,
  'memberLetters-withdraw': letters.withdraw,
});

/** Member self-service (members router). */
export const memberRoutes = inModule('memberLetters', {
  'me-letters': letters.mine,
  'me-letterPdf': letters.minePdf,
});
