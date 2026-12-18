// Organization: orgs, branches, departments, staff roles, roles of one's own (admin router).
import * as online from '../billing/online.js';
import { inModule } from '../core/modules.js';
import * as branches from './branches.js';
import * as branding from './branding.js';
import * as departments from './departments.js';
import * as libraryRules from './libraryRules.js';
import * as modules from './modules.js';
import * as numbering from './numbering.js';
import * as orgs from './orgs.js';
import * as roles from './roles.js';
import * as staff from './staff.js';

/** Each action's module (core/modules.ts): the organization itself and Master control are the core. */
export const routes = {
  ...inModule('core', {
    'orgs-create': orgs.create,
    'orgs-update': orgs.update,
    'orgs-setNumbering': numbering.setHeadOfficeNumbering,
    'orgs-setBranding': branding.setBranding,
    'orgs-setLogo': branding.setLogo,
    'branches-create': branches.create,
    'branches-update': branches.update,
    'branches-archive': branches.archive,
    'branches-openWork': branches.openWork,
    'branches-setNumbering': numbering.setBranchNumbering,
    'departments-create': departments.create,
    'departments-rename': departments.rename,
    'departments-archive': departments.archive,
    'staff-setRoles': staff.setRoles,
    'staff-revoke': staff.revoke,
    'roles-list': roles.list,
    'roles-save': roles.save,
    'roles-delete': roles.remove,
    'config-libraryRules': libraryRules.get,
    'config-setLibraryRules': libraryRules.set,
    'config-setBranchLibraryRules': libraryRules.setForBranch,
    // Master control → Modules: never switched off itself.
    'modules-set': modules.set,
  }),
  // The branch's payment gateway settings (code lives with billing).
  ...inModule('onlinePayments', {
    'branches-setPaymentGateway': online.setGateway,
    'branches-testPaymentGateway': online.testGateway,
  }),
};
