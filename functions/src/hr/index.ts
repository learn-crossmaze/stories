// Staff HRMS: employee records, lifecycle and HR settings (hr router, docs/HRMS.md).
import { inModule } from '../core/modules.js';
import * as attendance from './attendance.js';
import * as del from './delete.js';
import * as documents from './documents.js';
import * as employeePrivate from './employeePrivate.js';
import * as employees from './employees.js';
import * as employeesBackfill from './employeesBackfill.js';
import * as leave from './leave.js';
import * as letterTemplates from './letterTemplates.js';
import * as offerAnswers from './offerAnswers.js';
import * as offers from './offers.js';
import * as payroll from './payroll.js';
import * as schedule from './schedule.js';
import * as settings from './settings.js';

/** Each action's module (core/modules.ts). */
export const routes = {
  ...inModule('people', {
    'employees-create': employees.create,
    'employees-update': employees.update,
    'employees-transition': employees.transition,
    'employees-checkItem': employees.checkItem,
    'employees-setPrivate': employeePrivate.setPrivate,
    'employees-setBank': employeePrivate.setBank,
    'employees-revealBank': employeePrivate.revealBank,
    'employees-revealAadhaar': employeePrivate.revealAadhaar,
    'employees-setPhoto': employeePrivate.setPhoto,
    'employees-linkAccount': employees.linkAccount,
    'employees-backfill': employeesBackfill.backfill,
    // Deleting an employee added by mistake (Super Admins, core/recordDelete.ts).
    'employees-deletePlan': del.deletePlan,
    'employees-delete': del.deleteEmployee,
    'designations-create': settings.createDesignation,
    'designations-rename': settings.renameDesignation,
    'designations-archive': settings.archiveDesignation,
    'hr-setChecklists': settings.setChecklists,
    'hr-setSelfOnboarding': settings.setSelfOnboarding,
  }),
  ...inModule('hrDocuments', {
    'documents-upload': documents.upload,
    'documents-review': documents.review,
    'documents-remove': documents.remove,
    'documents-open': documents.open,
    'documentTypes-save': documents.saveType,
    'documentTypes-archive': documents.archiveType,
    'offers-preview': offers.preview,
    'offers-release': offers.release,
    'offers-withdraw': offers.withdraw,
    'offers-open': offers.open,
    'offers-respond': offerAnswers.respond,
    'offers-joiningLink': offerAnswers.joiningLink,
    'letters-preview': offers.previewLetter,
    'letters-issue': offers.issueLetter,
    'letterTemplates-save': letterTemplates.save,
    'letterTemplates-publish': letterTemplates.publish,
    'letterTemplates-archive': letterTemplates.archive,
    'letterTemplates-preview': letterTemplates.preview,
    'letterTemplates-defaults': letterTemplates.defaults,
  }),
  ...inModule('attendance', {
    'shifts-save': schedule.saveShift,
    'shifts-archive': schedule.archiveShift,
    'holidays-save': schedule.saveHoliday,
    'holidays-remove': schedule.removeHoliday,
    'shifts-setBranchTimings': schedule.setBranchTimings,
    'attendance-assignShift': schedule.assignShift,
    'attendance-punch': attendance.punch,
    'attendance-adjust': attendance.adjust,
    'attendance-requestCorrection': attendance.requestCorrection,
    'attendance-decideCorrection': attendance.decideCorrection,
    'attendance-finalize': attendance.finalize,
    'attendance-reopen': attendance.reopen,
  }),
  ...inModule('leave', {
    'leaveTypes-save': leave.saveType,
    'leaveTypes-archive': leave.archiveType,
    'leaveTypes-setBranch': leave.setBranchTypes,
    'leave-apply': leave.apply,
    'leave-decide': leave.decide,
    'leave-cancel': leave.cancel,
    'leave-adjust': leave.adjust,
    'leave-accrue': leave.accrue,
    'leave-alsoAway': leave.alsoAway,
    'leave-setAwayWarning': leave.setAwayWarning,
  }),
  ...inModule('payroll', {
    'payrollSettings-save': payroll.saveSettings,
    'salary-save': payroll.saveSalary,
    'payroll-setInputs': payroll.setInputs,
    'payroll-prepare': payroll.prepare,
    'payroll-submit': payroll.submit,
    'payroll-decide': payroll.decide,
    'payslips-download': payroll.downloadPayslip,
    'payslips-downloadAll': payroll.downloadAll,
  }),
};

// What the scheduled jobs run (functions/src/index.ts declares them and their schedules).
export const expireDocuments = documents.expireDocuments;
export const accrueLeave = leave.accrueAll;
