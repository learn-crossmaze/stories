// Hiring: job openings, applications, interviews, offers and joining (docs/HIRING.md, docs/DECISIONS.md D66).
import { inModule } from '../core/modules.js';
import * as applications from './applications.js';
import * as interviews from './interviews.js';
import * as openings from './openings.js';

export { markInterviewers } from './interviews.js';

/** Each action's module (core/modules.ts). */
export const routes = {
  ...inModule('hiring', {
    'hiring-saveOpening': openings.saveOpening,
    'hiring-setOpeningStatus': openings.setOpeningStatus,
    'hiring-addApplication': applications.addApplication,
    'hiring-fromWebsite': applications.fromWebsite,
    'hiring-websiteInbox': applications.websiteInbox,
    'hiring-move': applications.move,
    'hiring-makeOffer': applications.makeOffer,
    'hiring-joined': applications.joined,
    'hiring-cv': applications.cv,
    'hiring-interviewers': interviews.interviewers,
    'hiring-bookInterview': interviews.bookInterview,
    'hiring-cancelInterview': interviews.cancelInterview,
    'hiring-interviewFeedback': interviews.interviewFeedback,
  }),
};
