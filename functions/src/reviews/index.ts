// Weekly branch reviews (docs/REVIEWS.md): one review per branch per week, its agenda filled from the week's figures
// (the same counts as the dashboard, insights/figures.ts), its minutes, and action points carried over until done.
// Nothing imports this module but the composition root (routes.ts).
import { inModule } from '../core/modules.js';
import * as actions from './actions.js';
import * as reviews from './reviews.js';

/** The module came after the switches, so it is Off on the live project until switched on (D32). */
export const routes = inModule('reviews', {
  'reviews-list': reviews.list,
  'reviews-get': reviews.get,
  'reviews-start': reviews.start,
  'reviews-refreshFigures': reviews.refreshFigures,
  'reviews-save': reviews.save,
  'reviews-close': reviews.close,
  'reviews-reopen': reviews.reopen,
  'reviews-addAction': actions.add,
  'reviews-updateAction': actions.update,
  'reviews-setActionDone': actions.setDone,
});
