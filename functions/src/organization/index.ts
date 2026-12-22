// Organization: orgs, branches, departments, staff roles, roles of one's own (admin router).
import * as online from '../billing/online.js';
import { inModule } from '../core/modules.js';
import * as access from './access.js';
import * as branches from './branches.js';
import * as branding from './branding.js';
import * as control from './control.js';
import * as departments from './departments.js';
import * as invites from './invites.js';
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
    'branches-restore': branches.restore,
    'branches-openWork': branches.openWork,
    'branches-setNumbering': numbering.setBranchNumbering,
    'departments-create': departments.create,
    'departments-rename': departments.rename,
    'departments-archive': departments.archive,
    'staff-setRoles': staff.setRoles,
    'staff-revoke': staff.revoke,
    'staff-reactivate': staff.reactivate,
    // Inviting staff (and, for Super Admins, new franchise owners) by email; accepting an invitation.
    'invites-create': invites.create,
    'invites-createOwner': invites.createOwner,
    'invites-resend': invites.resend,
    'invites-cancel': invites.cancel,
    'invites-accept': invites.accept,
    'invites-list': invites.list,
    'invites-owners': invites.owners,
    'roles-list': roles.list,
    'roles-save': roles.save,
    'roles-delete': roles.remove,
    'roles-setStatus': roles.setStatus,
    'staff-setTitleAccess': access.setTitleAccess,
    'staff-accessCheck': access.accessCheck,
    'config-libraryRules': libraryRules.get,
    'config-setLibraryRules': libraryRules.set,
    'config-setBranchLibraryRules': libraryRules.setForBranch,
    // Master Control's own settings (core/control.ts, D95).
    'config-control': control.get,
    'config-setControl': control.set,
    // Master control → Modules: never switched off itself.
    'modules-set': modules.set,
  }),
  // The branch's payment gateway settings (code lives with billing).
  ...inModule('onlinePayments', {
    'branches-setPaymentGateway': online.setGateway,
    'branches-testPaymentGateway': online.testGateway,
  }),
};
