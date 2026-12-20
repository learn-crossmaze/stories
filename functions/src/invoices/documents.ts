// Tax invoices and credit notes issued to members (docs/INVOICES.md §4–5, §7): the list of a month's documents, one as a
// PDF, and the monthly GST summary (B2C totals per rate and place of supply, the credit notes), read from the figures
// kept as documents are issued (`invoiceStats`), never by adding up the invoices. Documents are issued by billing and
// home delivery (issue.ts), never here, and never changed.
import { z } from 'zod';

import { query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { type Invoice, invoicesCol, invoiceView, month, type Totals } from './model.js';
import { renderInvoice } from './pdf.js';

/** Most documents one month's list shows (a branch issues one per payment). */
const LIST_LIMIT = 500;

/**
 * A month's tax invoices and credit notes, newest first: at one branch (`invoices.view` there) or every branch
 * (`invoices.view` for all branches).
 */
export const list = query(
  'invoices-list',
  z.strictObject({ orgId: id, month, branchId: id.nullable().default(null), type: z.enum(['INVOICE', 'CREDIT_NOTE']).nullable().default(null) }),
  async ({ actor, input }) => {
    await actor.require('invoices.view', input.orgId, input.branchId ?? ALL_BRANCHES);
    let q = invoicesCol(input.orgId).where('month', '==', input.month);
    if (input.branchId) q = q.where('branchId', '==', input.branchId);
    if (input.type) q = q.where('type', '==', input.type);
    const snap = await q
      .orderBy('issuedAt', 'desc')
      .limit(LIST_LIMIT + 1)
      .get();
    return { documents: snap.docs.slice(0, LIST_LIMIT).map(invoiceView), more: snap.size > LIST_LIMIT };
  },
);

/** A tax invoice or credit note as a PDF (base64), for those who see invoices at its branch. */
export const pdf = query('invoices-pdf', z.strictObject({ orgId: id, invoiceId: id }), async ({ actor, input }) => {
  const snap = await invoicesCol(input.orgId).doc(input.invoiceId).get();
  if (!snap.exists) throw errors.notFound('Invoice');
  await actor.require('invoices.view', input.orgId, snap.get('branchId') as string);
  const { bytes, fileName } = await renderInvoice(input.orgId, snap.data() as Invoice);
  return { fileName, contentType: 'application/pdf', content: Buffer.from(bytes).toString('base64') };
});

interface StatsRow {
  type: Invoice['type'];
  rateBps: number;
  place: string;
  count: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
}

const zero: Omit<Totals, 'taxMinor'> & { count: number } = { count: 0, taxableMinor: 0, cgstMinor: 0, sgstMinor: 0, igstMinor: 0, totalMinor: 0 };

/**
 * The monthly GST summary (`invoices.view` for all branches: it covers every branch under a GSTIN): for each
 * registration, the month's tax invoices and credit notes added up, and B2C totals per rate and place of supply (net of
 * credit notes), as the GSTR-1 return asks for them; and the month's credit notes, each with the invoice it reduces.
 */
export const summary = query('invoices-summary', z.strictObject({ orgId: id, month }), async ({ actor, input }) => {
  await actor.require('invoices.view', input.orgId, ALL_BRANCHES);
  const [stats, credits] = await Promise.all([
    db.collection(`orgs/${input.orgId}/invoiceStats`).where('month', '==', input.month).get(),
    invoicesCol(input.orgId).where('month', '==', input.month).where('type', '==', 'CREDIT_NOTE').orderBy('issuedAt', 'desc').limit(LIST_LIMIT).get(),
  ]);
  const registrations = stats.docs.map((d) => {
    const rows = Object.values((d.get('rows') as Record<string, StatsRow> | undefined) ?? {});
    // B2C totals per rate and place of supply: invoices less credit notes.
    const net = new Map<string, { rateBps: number; place: string; taxableMinor: number; cgstMinor: number; sgstMinor: number; igstMinor: number }>();
    for (const r of rows) {
      const key = `${r.rateBps}_${r.place}`;
      const sign = r.type === 'INVOICE' ? 1 : -1;
      const n = net.get(key) ?? { rateBps: r.rateBps, place: r.place, taxableMinor: 0, cgstMinor: 0, sgstMinor: 0, igstMinor: 0 };
      n.taxableMinor += sign * (r.taxableMinor ?? 0);
      n.cgstMinor += sign * (r.cgstMinor ?? 0);
      n.sgstMinor += sign * (r.sgstMinor ?? 0);
      n.igstMinor += sign * (r.igstMinor ?? 0);
      net.set(key, n);
    }
    return {
      gstin: d.get('gstin') as string,
      legalName: (d.get('legalName') as string | undefined) ?? '',
      invoices: { ...zero, ...((d.get('invoices') as object | undefined) ?? {}) },
      creditNotes: { ...zero, ...((d.get('creditNotes') as object | undefined) ?? {}) },
      b2c: [...net.values()].sort((a, b) => a.rateBps - b.rateBps || a.place.localeCompare(b.place)),
    };
  });
  return { month: input.month, registrations, creditNotes: credits.docs.map(invoiceView) };
});
