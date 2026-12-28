// Staff HRMS: employee records, lifecycle and HR settings (hr router, docs/HRMS.md).
import { inModule } from '../core/modules.js';
import { runApprovalLine } from './approvalLine.js';
import * as attendance from './attendance.js';
import * as attendanceLimits from './attendanceLimits.js';
import * as attendancePlaces from './attendancePlaces.js';
import * as calendar from './calendar.js';
import * as compOff from './compOff.js';
import * as del from './delete.js';
import * as documents from './documents.js';
import * as employeePrivate from './employeePrivate.js';
import * as employees from './employees.js';
import * as employeesBackfill from './employeesBackfill.js';
import * as headcount from './headcount.js';
import * as idCards from './idCards.js';
import * as joining from './joining.js';
import * as kiosk from './kiosk.js';
import { runKioskWatch } from './kioskWatch.js';
import * as leave from './leave.js';
import * as leavePolicies from './leavePolicies.js';
import * as letterTemplates from './letterTemplates.js';
import * as offerAnswers from './offerAnswers.js';
import * as offers from './offers.js';
import * as payroll from './payroll.js';
import * as register from './register.js';
import * as resignations from './resignations.js';
import * as schedule from './schedule.js';
import * as settings from './settings.js';
import * as shortLeave from './shortLeave.js';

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
    'employees-revealIds': employeePrivate.revealIds,
    'employees-setPhoto': employeePrivate.setPhoto,
    'employees-linkAccount': employees.linkAccount,
    'employees-unlinkAccount': employees.unlinkAccount,
    'employees-backfill': employeesBackfill.backfill,
    // Deleting an employee added by mistake (Super Admins, core/recordDelete.ts).
    'employees-deletePlan': del.deletePlan,
    'employees-delete': del.deleteEmployee,
    'designations-create': settings.createDesignation,
    'designations-rename': settings.renameDesignation,
    'designations-archive': settings.archiveDesignation,
    'hr-setChecklists': settings.setChecklists,
    'hr-setSelfOnboarding': settings.setSelfOnboarding,
    // Reporting lines and resignations (docs/HRMS.md §15–16).
    'hr-setApprovalLine': settings.setApprovalLine,
    'hr-setNoticePeriods': settings.setNoticePeriods,
    'resignations-submit': resignations.submit,
    'resignations-withdraw': resignations.withdraw,
    'resignations-accept': resignations.accept,
    'resignations-checkItem': resignations.checkItem,
    // 2026-12-24 (D145): HR may refuse one with the reason, or change the last working day of an accepted one.
    'resignations-refuse': resignations.refuse,
    'resignations-change': resignations.change,
    // Joining links (docs/HRMS.md §18, D144) and the joiners and leavers count (§19, D147).
    'employees-joiningSend': joining.send,
    'employees-joiningLink': joining.linkOf,
    'employees-joiningRevoke': joining.revoke,
    'employees-joiningReview': joining.review,
    'employees-joiningFile': joining.openFile,
    'employees-joiningAccept': joining.accept,
    'employees-joiningReturn': joining.returnIt,
    'employees-countHeadcount': headcount.countHeadcount,
    // Staff ID cards: numbered, issued, replaced and cancelled; the code on each works at kiosks (docs/HRMS.md §17).
    'idCards-list': idCards.list,
    'idCards-history': idCards.history,
    'idCards-issue': idCards.issue,
    'idCards-replace': idCards.replace,
    'idCards-cancel': idCards.cancel,
    'idCards-scan': idCards.scan,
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
    // Where staff check in, field days, the limits on hand-made changes and the register (docs/HRMS.md §8).
    'attendance-setCheckInArea': attendancePlaces.setCheckInArea,
    'attendance-setFieldDays': attendancePlaces.setFieldDays,
    'attendance-removeFieldDay': attendancePlaces.removeFieldDay,
    'attendance-setRules': attendanceLimits.setRules,
    'attendance-reviewException': attendanceLimits.reviewException,
    'attendance-register': register.register,
    // A branch's own calendar: holidays, working days and half days asked for by the branch, approved by HR (§8).
    'holidays-request': calendar.request,
    'holidays-decide': calendar.decide,
    'holidays-cancelRequest': calendar.cancel,
  }),
  // Check-in kiosks at the branch door (docs/HRMS.md §8); the kiosk's own calls are /api/kiosk (kioskPublic.ts).
  ...inModule('kiosk', {
    'kiosk-create': kiosk.create,
    'kiosk-pairLink': kiosk.pairLink,
    'kiosk-pairAgain': kiosk.pairAgain,
    'kiosk-update': kiosk.update,
    'kiosk-move': kiosk.move,
    'kiosk-revoke': kiosk.revoke,
    'kiosk-delete': kiosk.remove,
    'kiosk-list': kiosk.list,
    'kiosk-setPin': kiosk.setPin,
    'kiosk-myPin': kiosk.myPin,
    'kiosk-scanPhoto': kiosk.scanPhoto,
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
    // Leave policies by job title, short leave and comp-off (docs/HRMS.md §9).
    'leavePolicies-save': leavePolicies.save,
    'leavePolicies-archive': leavePolicies.archive,
    'leavePolicies-setJobTitle': leavePolicies.setJobTitle,
    'leavePolicies-assign': leavePolicies.assign,
    'leavePolicies-backfill': leavePolicies.backfill,
    'leave-shortApply': shortLeave.apply,
    'leave-shortDecide': shortLeave.decide,
    'leave-shortCancel': shortLeave.cancel,
    'leave-compOffRequest': compOff.request,
    'leave-compOffDecide': compOff.decide,
    'leave-compOffCancel': compOff.cancel,
  }),
  ...inModule('payroll', {
    'payrollSettings-save': payroll.saveSettings,
    'salary-save': payroll.saveSalary,
    'payroll-setInputs': payroll.setInputs,
    'payroll-exitDeduction': payroll.setExitDeduction,
    'payroll-prepare': payroll.prepare,
    'payroll-submit': payroll.submit,
    'payroll-decide': payroll.decide,
    'payslips-download': payroll.downloadPayslip,
    'payslips-downloadAll': payroll.downloadAll,
  }),
};

// What the scheduled jobs run (functions/src/index.ts declares them and their schedules).
export const expireDocuments = documents.expireDocuments;
/** Hourly: reporting-line reminders and escalations, resignations whose last working day has passed, and joining links past theirs. */
export async function staffHourly(now = Date.now()) {
  const line = await runApprovalLine(now);
  const resigned = await resignations.runResignations(now);
  // Joining links past their last day: recorded as expired, and what was uploaded on them deleted (joining.ts).
  const joiningLinks = await joining.expireLinks(now);
  return { line, resigned, joiningLinks };
}
/** Every 15 minutes: quiet kiosks alerted, old kiosk scan photos deleted (kioskWatch.ts). */
export const kioskWatch = (now = Date.now()) => runKioskWatch(now);
/** Daily: credits the month's leave, then lapses comp-offs that expired. */
export async function accrueLeave(now = Date.now()) {
  const accrued = await leave.accrueAll(now);
  const compOffs = await compOff.expireAll(now);
  return { ...accrued, compOffs };
}
