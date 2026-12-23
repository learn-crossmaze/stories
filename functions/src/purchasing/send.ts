// Sending a purchase order to its vendor (docs/PURCHASING.md §6): the order as a PDF on the organization's letterhead,
// for anyone who sees the branch's purchasing to download (`purchasing-pdf`), and, once approved, sent: by email with
// the PDF attached where email is on (set up by a Super Admin, the Email module On at the branch and the organization's
// "Purchase order to the vendor" email switched on, docs/EMAIL.md), on WhatsApp, or marked as sent by hand. The email
// is made after the commit (D24): the PDF is saved in the file register and the email queued once, keyed by the
// request. WhatsApp goes from the staff member's own phone or WhatsApp Web (D112): the console opens a chat with the
// vendor's number and the order's message written in, and they attach the PDF they downloaded; no link to the order
// leaves the console. Those who only raise orders (`purchasing.raise`) send their own.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { brandingOf } from '../core/branding.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { queueEventsNow } from '../core/channels.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { db } from '../core/firebase.js';
import { letterheadBrand } from '../core/letterhead.js';
import { controlRef } from '../core/control.js';
import { orgTaxOf } from '../core/orgTax.js';
import { cachedModules, stateAt } from '../core/modules.js';
import { channelWanted } from '../core/notifySettings.js';
import { id } from '../core/schemas.js';
import { saveFile } from '../core/storage.js';
import { purchaseOrderMachine, type PurchaseOrderStatus, SENDABLE } from '../machines/purchasing.js';
import { emailSettingsRef, emailSetUp } from '../messaging/email.js';
import { ordersCol, phoneKey, type PurchaseOrder, personOf, rupees, settingsOf, settingsRef, todayIST, vendorsCol } from './model.js';
import { mayRaise, readOrder } from './orders.js';
import { type OrderLetterhead, purchaseOrderPdf } from './pdf.js';

const EVENT = 'purchase_order_vendor';

/** The branch's address as an order prints it. */
function branchLines(branch: FirebaseFirestore.DocumentSnapshot) {
  const a = branch.get('address') as { line1?: string; line2?: string; city?: string; state?: string; postalCode?: string } | undefined;
  const lines = a ? [[a.line1, a.line2].filter(Boolean).join(', '), [a.city, a.state].filter(Boolean).join(', ') + (a.postalCode ? ` ${a.postalCode}` : '')].filter((l) => l.trim()) : [];
  return {
    name: (branch.get('name') as string | undefined) ?? '',
    lines,
    phone: (branch.get('contact.phone') as string | undefined) ?? '',
    email: (branch.get('contact.email') as string | undefined) ?? '',
  };
}

/** The order as a PDF, on its organization's letterhead (reads the organization, the branch and the settings). */
async function renderOrder(orgId: string, order: FirebaseFirestore.DocumentSnapshot): Promise<{ bytes: Uint8Array; fileName: string; o: PurchaseOrder; branch: ReturnType<typeof branchLines> }> {
  const o = order.data() as PurchaseOrder;
  const [org, branch, settings, control] = await db.getAll(db.doc(`orgs/${orgId}`), db.doc(`orgs/${orgId}/branches/${o.branchId}`), settingsRef(orgId), controlRef(orgId));
  const s = settingsOf(settings);
  const head: OrderLetterhead = {
    orgName: (org.get('name') as string | undefined) ?? 'StoryMaze',
    gstin: s.gstin,
    pan: orgTaxOf(control).pan,
    branch: branchLines(branch),
    terms: s.terms,
    brand: await letterheadBrand(brandingOf(org)),
  };
  const bytes = await purchaseOrderPdf(
    {
      number: o.number,
      status: o.status,
      orderDate: o.orderDate,
      expectedOn: o.expectedOn,
      notes: o.notes,
      lines: o.lines,
      totals: o.totals,
      vendor: o.vendor,
      approvedBy: o.decidedBy?.name ?? null,
      raisedBy: o.createdBy.name,
    },
    head,
  );
  return { bytes, fileName: `${o.number}.pdf`, o, branch: head.branch };
}

/** An order as a PDF (base64), for anyone who sees the branch's purchasing; a draft says it is one. */
export const pdf = query('purchasing-pdf', z.strictObject({ orgId: id, orderId: id }), async ({ actor, input }) => {
  const snap = await ordersCol(input.orgId).doc(input.orderId).get();
  if (!snap.exists) throw errors.notFound('Purchase order');
  await actor.require('purchasing.view', input.orgId, snap.get('branchId') as string);
  const { bytes, fileName } = await renderOrder(input.orgId, snap);
  return { fileName, contentType: 'application/pdf', content: Buffer.from(bytes).toString('base64') };
});

interface Sent {
  orderId: string;
  number: string;
  status: PurchaseOrderStatus;
  /** Whether it goes by email (made and queued after the commit). */
  emailed: boolean;
  to: string | null;
  /** For WhatsApp: the vendor's number (digits with the country code) and the message the chat opens with. */
  whatsapp: { phone: string; text: string } | null;
}

/** The message a WhatsApp chat with the vendor opens with: the order's number, what it is for and when it is wanted. */
export function whatsappText(o: Pick<PurchaseOrder, 'number' | 'vendor' | 'lines' | 'totals' | 'expectedOn'>, orgName: string, branchName: string) {
  const items = o.lines.reduce((n, l) => n + l.quantity, 0);
  const total = o.lines.every((l) => l.unitPriceMinor > 0) ? ` for ${rupees(o.totals.totalMinor)}` : '';
  return [
    `Hello ${o.vendor.name},`,
    `Here is our purchase order ${o.number}: ${o.lines.length} line${o.lines.length === 1 ? '' : 's'}, ${items} item${items === 1 ? '' : 's'}${total}. The order is attached as a PDF.`,
    `Please deliver to ${branchName}${o.expectedOn ? ` by ${o.expectedOn}` : ''}.`,
    `Thank you, ${orgName}`,
  ].join('\n');
}

/** After the commit, for an order sent by email: its PDF saved under the order, and the email queued once for this request. */
async function afterSend(r: Sent, ctx: AfterContext<{ orgId: string }>) {
  if (!r.emailed || !r.to) return;
  const snap = await ordersCol(ctx.orgId).doc(r.orderId).get();
  const { bytes, fileName, o, branch } = await renderOrder(ctx.orgId, snap);
  // One file per order, made again on each send: the order no longer changes once approved, so a resend's PDF is the same.
  const path = filePath('purchaseOrderPdf', { orgId: ctx.orgId, orderId: r.orderId, file: fileName });
  const saved = await saveFile(path, Buffer.from(bytes), { contentType: 'application/pdf' });
  await snap.ref.update({ pdf: { path, bucket: saved.bucket.name } });
  await queueEventsNow([
    {
      id: `po_${ctx.requestId}`,
      orgId: ctx.orgId,
      branchId: o.branchId,
      event: EVENT,
      to: { email: r.to, name: o.vendor.name },
      attachment: { path, fileName, contentType: 'application/pdf' },
      vars: {
        vendor_name: o.vendor.name,
        order_number: o.number,
        order_total: rupees(o.totals.totalMinor),
        expected_on: o.expectedOn ?? 'as soon as you can',
        delivery_address: [branch.name, ...branch.lines].filter(Boolean).join(', '),
      },
      ref: { orderId: r.orderId },
    },
  ]);
}

const emailOrNone = z
  .string()
  .trim()
  .toLowerCase()
  .max(120)
  .refine((v) => v === '' || z.email().safeParse(v).success, 'must be an email address');

/**
 * Sends an approved order to its vendor: by email (to the vendor's address as it is now under Vendors, or one typed)
 * where email is on, refused otherwise (`EMAIL_OFF`, `NO_VENDOR_EMAIL`); or marked as sent by hand (after downloading
 * the PDF). Sending again by email (a lost email) leaves the order as it is.
 */
export const send = command(
  'purchasing-send',
  z.strictObject({
    orgId: id,
    orderId: id,
    method: z.enum(['EMAIL', 'WHATSAPP', 'MANUAL']),
    email: emailOrNone.default(''),
    /** For WhatsApp: a number other than the vendor's. */
    phone: z.string().trim().max(20).default(''),
  }),
  async ({ actor, input, requestId }, tx): Promise<Sent> => {
    const { snap, o } = await readOrder(tx, input.orgId, input.orderId);
    const may = await mayRaise(actor, input.orgId, o.branchId, tx);
    if (!may) throw errors.forbidden();
    if (may === 'RAISE' && o.createdBy.uid !== actor.uid) throw errors.forbidden('Only the person who raised this order, or those who manage the branch’s purchasing, can send it.');
    if (!SENDABLE.includes(o.status)) throw errors.conflict('NOT_PENDING', 'Only an approved order still waiting for its delivery can be sent to the vendor.');
    let to: string | null = null;
    let whatsapp: Sent['whatsapp'] = null;
    if (input.method === 'WHATSAPP') {
      const [vendor, org, branch] = await Promise.all([
        tx.get(vendorsCol(input.orgId).doc(o.vendor.id)),
        tx.get(db.doc(`orgs/${input.orgId}`)),
        tx.get(db.doc(`orgs/${input.orgId}/branches/${o.branchId}`)),
      ]);
      const raw = input.phone || (vendor.exists ? ((vendor.get('phone') as string | undefined) ?? '') : o.vendor.phone);
      const phone = raw ? phoneKey(raw) : null;
      if (!phone) throw errors.invalid('Enter the vendor’s WhatsApp number, like 98765 43210.', 'phone');
      to = phone;
      whatsapp = { phone: phone.slice(1), text: whatsappText(o, (org.get('name') as string | undefined) ?? '', (branch.get('name') as string | undefined) ?? '') };
    } else if (input.method === 'EMAIL') {
      // The vendor's address as it is now (one added or corrected under Vendors after the order was raised counts);
      // the order's copy only for a vendor no longer on the list.
      const vendor = await tx.get(vendorsCol(input.orgId).doc(o.vendor.id));
      to = input.email || (vendor.exists ? ((vendor.get('email') as string | undefined) ?? '') : o.vendor.email) || null;
      if (!to) throw errors.conflict('NO_VENDOR_EMAIL', undefined, 'email');
      const [platform, modules] = await Promise.all([tx.get(emailSettingsRef()), cachedModules(input.orgId)]);
      const on = emailSetUp(platform) && stateAt(modules, 'email', o.branchId) === 'ON' && channelWanted(input.orgId, o.branchId, EVENT, 'email');
      if (!on) throw errors.conflict('EMAIL_OFF');
    }
    if (input.method !== 'EMAIL' && o.status !== 'APPROVED') {
      // Already sent: marking it again changes nothing (a WhatsApp chat opens again all the same).
      return { orderId: snap.id, number: o.number, status: o.status, emailed: false, to: null, whatsapp };
    }
    const status = o.status === 'APPROVED' ? purchaseOrderMachine.assert(o.status, 'SENT') : o.status;
    const sent = { method: input.method, to, by: personOf(actor), on: todayIST() };
    tx.update(snap.ref, { status, sent, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'purchase.send',
      entityType: 'purchaseOrder',
      entityId: snap.id,
      branchId: o.branchId,
      before: { status: o.status, sent: o.sent ? o.sent.method : null },
      after: { status, method: input.method, to },
    });
    return { orderId: snap.id, number: o.number, status, emailed: input.method === 'EMAIL', to, whatsapp };
  },
  afterSend,
);
