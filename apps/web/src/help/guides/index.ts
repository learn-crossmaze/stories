// Every Help guide, in the Help page's order (the menu's order, docs/HELP.md). A new guide is a file in this folder
// and a line here; `npm run gen:help` then writes the help index, and `npm run help:check` fails until it has.
import type { Guide } from '../kit';
import { guide as activityLog } from './activity-log';
import { guide as assets } from './assets';
import { guide as albums } from './albums';
import { guide as attendance } from './attendance';
import { guide as birthdays } from './birthdays';
import { guide as branchChecklists } from './branch-checklists';
import { guide as cashBook } from './cash-book';
import { guide as catalogue } from './catalogue';
import { guide as circulars } from './circulars';
import { guide as dailySummary } from './daily-summary';
import { guide as dashboard } from './dashboard';
import { guide as deliveries } from './deliveries';
import { guide as desk } from './desk';
import { guide as devices } from './devices';
import { guide as emailNotifications } from './email-notifications';
import { guide as employees } from './employees';
import { guide as enquiries } from './enquiries';
import { guide as expenses } from './expenses';
import { guide as exportsFiles } from './exports-files';
import { guide as feedback } from './feedback';
import { guide as help } from './help';
import { guide as hiring } from './hiring';
import { guide as hrDocuments } from './hr-documents';
import { guide as importFromOld } from './import';
import { guide as incidents } from './incidents';
import { guide as inventory } from './inventory';
import { guide as kiosks } from './kiosks';
import { guide as leave } from './leave';
import { guide as masterControl } from './master-control';
import { guide as memberDiscounts } from './member-discounts';
import { guide as memberLetters } from './member-letters';
import { guide as members } from './members';
import { guide as missingDetails } from './missing-details';
import { guide as myEmployment } from './my-employment';
import { guide as partners } from './partners';
import { guide as payroll } from './payroll';
import { guide as plansPayments } from './plans-payments';
import { guide as printKit } from './print-kit';
import { guide as purchasesPayments } from './purchases-payments';
import { guide as purchasing } from './purchasing';
import { guide as reports } from './reports';
import { guide as reservations } from './reservations';
import { guide as resignations } from './resignations';
import { guide as reviews } from './reviews';
import { guide as scanners } from './scanners';
import { guide as shop } from './shop';
import { guide as staffCash } from './staff-cash';
import { guide as signingIn } from './signing-in';
import { guide as speedFiles } from './speed-files';
import { guide as stock } from './stock';
import { guide as taxInvoices } from './tax-invoices';
import { guide as tds } from './tds';
import { guide as training } from './training';
import { guide as transfers } from './transfers';
import { guide as upkeep } from './upkeep';
import { guide as vault } from './vault';
import { guide as website } from './website';
import { guide as whatsapp } from './whatsapp';

export const GUIDES: readonly Guide[] = [
  dashboard,
  dailySummary,
  reports,
  desk,
  reservations,
  transfers,
  scanners,
  deliveries,
  catalogue,
  inventory,
  stock,
  members,
  plansPayments,
  memberDiscounts,
  partners,
  memberLetters,
  albums,
  shop,
  birthdays,
  missingDetails,
  feedback,
  enquiries,
  website,
  whatsapp,
  cashBook,
  staffCash,
  purchasesPayments,
  expenses,
  taxInvoices,
  tds,
  purchasing,
  upkeep,
  branchChecklists,
  assets,
  employees,
  resignations,
  hiring,
  attendance,
  devices,
  kiosks,
  leave,
  payroll,
  hrDocuments,
  circulars,
  reviews,
  incidents,
  vault,
  printKit,
  myEmployment,
  masterControl,
  importFromOld,
  emailNotifications,
  speedFiles,
  activityLog,
  exportsFiles,
  signingIn,
  help,
  training,
];

export const guideByKey = (key: string): Guide | undefined => GUIDES.find((g) => g.key === key);
