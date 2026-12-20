// The Training hub (docs/HELP.md): each person's progress through the slide decks built from the Help guides, and
// their branch's progress for managers. It reads only the core (memberships and permissions); nothing imports it but
// the composition root (routes.ts).
import { inModule } from '../core/modules.js';
import { mine, seen, team } from './progress.js';

export const routes = inModule('training', {
  'training-mine': mine,
  'training-seen': seen,
  'training-team': team,
});
