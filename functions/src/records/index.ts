// Records across members and staff (records router): birthdays and records missing details (docs/DECISIONS.md D45).
import { inModule } from '../core/modules.js';
import * as details from './details.js';

/**
 * Each action's module (core/modules.ts). Filling in a branch's older records serves both lists, so it is the core's;
 * which member details are needed belongs to Records missing details.
 */
export const routes = {
  ...inModule('core', { 'records-index': details.indexBranch }),
  ...inModule('missingDetails', { 'records-setNeeds': details.setNeeds }),
};

export { sendBirthdayWishes } from './birthdays.js';
