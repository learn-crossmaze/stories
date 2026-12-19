// GST invoices for members (the Invoices module, docs/INVOICES.md): the GST settings, the month's tax invoices and
// credit notes, one as a PDF, and the monthly GST summary. Documents are issued in the payment's or refund's own
// transaction by billing and home delivery (issue.ts), and stay readable here; a member downloads their own through
// the member area (members/me.ts `me-invoice`).
import { inModule } from '../core/modules.js';
import * as documents from './documents.js';
import * as settings from './settings.js';

export const routes = {
  ...inModule('invoices', {
    'invoices-settings': settings.get,
    'invoices-saveSettings': settings.save,
    'invoices-saveBranch': settings.saveBranch,
    'invoices-list': documents.list,
    'invoices-pdf': documents.pdf,
    'invoices-summary': documents.summary,
  }),
};
