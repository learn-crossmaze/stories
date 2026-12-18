// Every Help guide, in the Help page's order (the menu's order, docs/HELP.md). A new guide is a file in this folder
// and a line here; `npm run gen:help` then writes the help index, and `npm run help:check` fails until it has.
import type { Guide } from '../kit';
import { guide as activityLog } from './activity-log';
import { guide as attendance } from './attendance';
import { guide as catalogue } from './catalogue';
import { guide as dashboardReports } from './dashboard-reports';
import { guide as deliveries } from './deliveries';
import { guide as desk } from './desk';
import { guide as employees } from './employees';
import { guide as exportsFiles } from './exports-files';
import { guide as helpTraining } from './help-training';
import { guide as hrDocuments } from './hr-documents';
import { guide as inventory } from './inventory';
import { guide as leave } from './leave';
import { guide as masterControl } from './master-control';
import { guide as members } from './members';
import { guide as myEmployment } from './my-employment';
import { guide as payroll } from './payroll';
import { guide as plansPayments } from './plans-payments';
import { guide as reservations } from './reservations';
import { guide as transfers } from './transfers';
import { guide as website } from './website';
import { guide as whatsapp } from './whatsapp';

export const GUIDES: readonly Guide[] = [
  dashboardReports,
  desk,
  reservations,
  transfers,
  deliveries,
  catalogue,
  inventory,
  members,
  plansPayments,
  website,
  whatsapp,
  employees,
  attendance,
  leave,
  payroll,
  hrDocuments,
  myEmployment,
  masterControl,
  activityLog,
  exportsFiles,
  helpTraining,
];

export const guideByKey = (key: string): Guide | undefined => GUIDES.find((g) => g.key === key);
