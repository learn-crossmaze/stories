import { type DocumentData, type DocumentReference, FieldValue, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import type { Permission } from '../generated/rbac.js';
import { db } from './firebase.js';

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId: string;
  branchId?: string | null;
  /** The member this change concerns, for the member's audit trail. */
  memberId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

export interface AuditContext {
  actorUid: string;
  actorEmail?: string | null;
  requestId?: string;
}

/**
 * Who may read an entry's details (its before and after) in an organization's log, by the entry's action. Everyone
 * with `audit.view` at the entry's branch sees the line itself (who did what to which record, when, where, and the
 * reason given); the details hold the same private values as the record they describe (a salary, a member's phone
 * number, a payment reference, the books someone borrowed), so they are for those who may also open that kind of
 * record there: the permission named here, at that branch (firestore.rules, `auditDetails`). Decided by action, not
 * entity type, because one entity type covers very different records (an `employee` entry may be a salary, a bank
 * account or a day's attendance).
 *
 * A key ending in "." covers every action starting with it, an exact key one action; the longest key that matches
 * wins. null: settings, which every audit reader may see. An action that matches nothing keeps its details for Super
 * Admins (`UNLISTED`); a unit test checks that every action the code records in an organization's log matches, and
 * that every key is used. (The platform log, with the shared catalogue's entries, keeps its details: see `write`.)
 */
export const AUDIT_DETAIL_NEEDS: Readonly<Record<string, Permission | null>> = {
  // Pay: salaries, monthly inputs (TDS) and payroll runs' totals; payslips; payroll settings are rates, read by all.
  'salary.': 'salary.view',
  'payroll.': 'salary.view',
  'payroll.settings': null,
  'payslip.': 'payslips.viewAll',
  // Employees: bank accounts and private details first, then documents, letters, and the record itself.
  'employee.setBank': 'employees.bank',
  'employee.revealBank': 'employees.bank',
  'employee.setPrivate': 'employees.privateData',
  'employee.revealAadhaar': 'employees.privateData',
  // 2026-12-24: "Show the values" on the Identity, bank & pay tab (which numbers it showed, never the numbers).
  'employee.revealIds': 'employees.privateData',
  // 2026-12-24: joining links (hr/joining.ts, D144): which details a joiner filled in and where the form came from.
  'employee.joining.': 'employees.privateData',
  'employee.document.': 'documents.verify',
  'employee.offer.': 'offers.release',
  'employee.letter.': 'letters.issue',
  // A record deleted because it was added by mistake (core/recordDelete.ts): its number, name and what went with it,
  // for those who could see the record.
  'employee.delete': 'employees.view',
  'employee.': 'employees.view',
  // Resignations handed in, accepted, withdrawn, their exit checklist and completion (hr/resignations.ts, D65).
  'resignation.': 'employees.view',
  'staff.': 'staff.view',
  'attendance.': 'attendance.view',
  // Check-in kiosks: set up, renamed, switched off; staff PINs set (never the PIN) and card codes given (hr/kiosk.ts).
  'kiosk.': 'attendance.view',
  // Staff ID cards issued, replaced and cancelled, with their numbers and reasons (hr/idCards.ts): for those who see
  // the person's record.
  'idCard.': 'employees.view',
  // Scanner phones (set up, paired by whom, switched off) and USB scanners listed (devices/; docs/DEVICES.md): for
  // those who keep the branch's devices.
  'phone.': 'devices.manage',
  'scanner.': 'devices.manage',
  'leave.': 'attendance.view',
  // Members and lending: their details, subscriptions, loans and reservations (reading history).
  'member.delete': 'members.view',
  // Notes on a member's record (members/notes.ts), with what they said: for those who see the member, who wrote them.
  'member.note.': 'members.view',
  'member.': 'members.view',
  'subscription.': 'members.view',
  'circulation.': 'members.view',
  'loan.': 'members.view',
  'reservation.': 'members.view',
  // Home deliveries (the visit, rider, books carried): for those who run the branch's deliveries.
  'delivery.': 'delivery.manage',
  // Money: payments, online payment requests, refunds, delivery fees, deposits.
  'payment.': 'payments.view',
  'delivery.fee': 'payments.view',
  'deposit.': 'deposits.view',
  // Copies and their moves (codes, costs): for those who see the branch's stock.
  'copies.': 'books.view',
  'copy.delete': 'books.view',
  'copy.': 'books.view',
  'location.': 'books.view',
  'transfer.': 'books.view',
  // Settings: every audit reader.
  'branch.': null,
  'whatsapp.': null,
  'plan.': null,
  'department.': null,
  'designation.': null,
  'documentType.': null,
  'leaveType.': null,
  // Leave policies and which job title follows which (hr/leavePolicies.ts): settings, every audit reader.
  'leavePolicy.': null,
  'letterTemplate.': null,
  'shift.': null,
  'holiday.': null,
  'hr.': null,
  'config.': null,
  // Which modules are switched on, for the organization or a branch (Master control → Modules): nothing private.
  'config.modules': null,
  // Branch targets for the dashboard (insights/targets.ts): settings, every audit reader.
  'config.targets': null,
  // Someone pressed "Got it" on their daily summary (how much waited, how often they put it off): for those who see
  // staff, the same people who see who has read it (insights/summary.ts).
  'summary.': 'staff.view',
  // Feedback forms (feedback/): for those who run the branch's feedback. A form for several branches is logged with no
  // branch, so only those with every branch read it. Answers are not audited, so the log can't name who gave one.
  'feedback.': 'feedback.manage',
  // Weekly branch reviews and their action points (reviews/): the minutes are for those who hold the reviews.
  'review.': 'reviews.manage',
  // Enquiries (enquiries/): a person's name, number and notes, for those who see the branch's enquiries. Linking one
  // to a member names the member too, which the enquiry's readers see on it anyway.
  'enquiry.': 'enquiries.view',
  // Hiring: openings, applications and their stages, interviews and feedback (functions/src/hiring, D66).
  'hiring.': 'hiring.view',
  // The cash book (cashbook/): entries, petty cash, handovers and closes, for those who see the branch's cash book.
  'cash.': 'cash.view',
  // Staff petty cash (staffcash/): what a person was given, spent for a branch and gave back, for those who see the
  // branch's staff petty cash. Cash given or given back is filed at the branch it was given at.
  'staffcash.': 'staffcash.view',
  // Bills and expenses (expenses/): amounts, vendors and how they were paid, for those who approve the branch's.
  'expense.': 'expenses.approve',
  // Purchasing (purchasing/): vendors (never their bank account, only its last digits), purchase orders, their
  // deliveries and the vendors' bills, for those who see the branch's purchasing. A vendor is the organization's, so
  // its entries have no branch and need every branch.
  'vendor.': 'purchasing.view',
  'purchase.': 'purchasing.view',
  // Payments to vendors and payees (expenses/payments.ts): what was paid, how, from which account (its last digits
  // only) and the TDS deducted, for those who pay the branch's bills. The company's bank accounts are settings: their
  // name, bank and last digits, never the number, for every audit reader.
  'payout.': 'expenses.pay',
  'banking.': null,
  // TDS (tds/): challans (deposited TDS, which deductions), returns filed and the workbook exported, for those who
  // see TDS at the record's branch (a challan or return without one: every branch). The TDS settings hold the
  // deductor's address and person responsible, printed on every return, and the sections' rates: every audit reader.
  'tds.': 'tds.view',
  'config.tds': null,
  // Member discounts (billing/discounts.ts): the list the owners keep and the approval amount are settings, read by
  // every audit reader; a discount approved or rejected on a plan is a member's subscription ('subscription.' above).
  'discount.': null,
  'config.discounts': null,
  // GST settings (invoices/settings.ts): the organization's or a branch's registration (legal name, GSTIN), series and
  // rates are printed on every invoice anyway, so every audit reader.
  'config.invoices': null,
  // The Facebook lead connection (Super Admins): the Page and which form goes to which branch, never the token.
  'config.metaLeads': null,
  // Facility tasks (upkeep/): tasks, who was given them, the handyman's phone, comments and the cost, for those who run
  // the branch's facility tasks.
  'upkeep.': 'upkeep.manage',
  // The handymen list (upkeep/handymen.ts): their phones and usual rates, for those who see rates. A handyman may be
  // called to several branches, so the entries have no branch.
  'handyman.': 'upkeep.rates',
  // Branch checklists (checklists/): templates and schedules are settings; runs (what was answered, by whom, the review)
  // are for those who see the branch's history. A template is the organization's, so its entries have no branch.
  'checklist.': 'checklists.manage',
  // Policy circulars (circulars/): their text and audience, and each acknowledgement, for those who publish them.
  'circular.': 'circulars.publish',
  // The asset register (assets/): prices, who holds what, repairs and disposals, for those who see the branch's assets.
  'asset.': 'assets.view',
  // The organization itself: its name, branding and tax registration (registered name, PAN and TAN, printed on its
  // purchase orders, returns and challans anyway): every audit reader.
  'org.': null,
  // Invitations by email (organization/invites.ts): who was invited with which roles, for those who see staff roles.
  'invite.': 'staff.view',
  // Imports from an old system (imports/): the file's name, its counts and the reason for a rollback, for those who
  // import. Each record an import brings in or removes has its own entry ('member.import', 'loan.importUndone', …).
  'import.': 'records.import',
  // Partner tie-ups (partners/): the partner's contact, terms and dates, for those who see the branch's partners. A
  // member linked or unlinked ('partner.link', 'partner.unlink') is filed on the member, at their home branch.
  'partner.': 'partners.view',
  // Member letters and certificates (memberLetters/): who got which document, for those who issue them; templates are
  // settings, read by every audit reader.
  'memberLetter.': 'memberLetters.issue',
  'memberLetterTemplate.': null,
  // Event photo albums (albums/): titles, photos added and removed, members tagged, publishing; for those who see the
  // branch's albums. When old albums are archived is a setting. A member's answer about photos is filed on the member
  // ('member.photoConsent', members.view).
  'album.': 'albums.view',
  'album.settings': null,
  // Stock (stock/): the branch's moves, transfers and counts, for those who see its stock. The list of items and their
  // prices is a setting ('stock.item').
  'stock.': 'stock.view',
  'stock.item': null,
  // Incidents (incidents/): what happened, who was involved, the actions and outcome, for those who see the branch's
  // incidents; those of an incident marked restricted are recorded as 'incident.restricted.*', for those who see
  // restricted incidents.
  'incident.': 'incidents.view',
  'incident.restricted.': 'incidents.restricted',
  // The password vault (vault/): an entry's name, kind and who may see it, never a password (a change says only that
  // it changed; a showing has no details at all: its line says who and when).
  'vault.': 'vault.manage',
  // A branch's or organisation's own print & brand kit items (printkit/; head office's kit is in the platform log).
  'printkit.': 'printkit.use',
  // The members' shop (shop/): who ordered or bought what, for those who sell at the branch ('shop.sell', 'shop.paid', …).
  'shop.': 'shop.sell',
  'roles.': null,
  'site.': null,
};

/** The need of an action the list doesn't know: only Super Admins hold it (permissions.json, superAdminOnly). */
export const UNLISTED: Permission = 'org.manage';

/** The key of `AUDIT_DETAIL_NEEDS` that decides an action (null: none matches). */
export function auditNeedKey(action: string): string | null {
  let best: string | null = null;
  for (const key of Object.keys(AUDIT_DETAIL_NEEDS)) {
    const hit = key.endsWith('.') ? action.startsWith(key) : action === key;
    if (hit && (best === null || key.length > best.length)) best = key;
  }
  return best;
}

/** The permission that, with `audit.view`, opens an entry's details at its branch (null: `audit.view` alone). */
export function auditNeed(action: string): Permission | null {
  const key = auditNeedKey(action);
  return key === null ? UNLISTED : AUDIT_DETAIL_NEEDS[key];
}

/** What an organization's entry keeps apart from its line (`orgs/{o}/auditDetails/{same id}`); null when nothing changed. */
export function auditDetails(entry: Pick<AuditEntry, 'action' | 'branchId' | 'before' | 'after'>) {
  const before = entry.before ?? null;
  const after = entry.after ?? null;
  if (before === null && after === null) return null;
  return { branchId: entry.branchId ?? null, need: auditNeed(entry.action), before, after };
}

/** Where an organization entry's details live: beside the log, under the entry's own id. */
export const auditDetailsRef = (orgId: string, auditId: string) => db.doc(`orgs/${orgId}/auditDetails/${auditId}`);

/** The line every audit reader sees (one shape for every writer). */
function auditLine(ctx: AuditContext, entry: AuditEntry) {
  return {
    actorUid: ctx.actorUid,
    actorEmail: ctx.actorEmail ?? null,
    requestId: ctx.requestId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    branchId: entry.branchId ?? null,
    memberId: entry.memberId ?? null,
    reason: entry.reason ?? null,
    at: FieldValue.serverTimestamp(),
  };
}

const auditCol = (orgId: string | null) => (orgId ? db.collection(`orgs/${orgId}/auditLogs`) : db.collection('platformAuditLogs'));

/** A transaction or a batch: both create documents the same way. */
interface Writer {
  create(ref: DocumentReference, data: DocumentData): unknown;
}

/**
 * Writes the entry. In an organization the line and its details are two documents, so the rules can give them to
 * different readers (see `AUDIT_DETAIL_NEEDS`); `hasDetails` tells the console there is something to open. The
 * platform log is read by nobody through the rules, so it keeps everything on one document.
 */
function write(w: Writer, ctx: AuditContext, orgId: string | null, entry: AuditEntry) {
  const ref = auditCol(orgId).doc();
  if (!orgId) {
    w.create(ref, { ...auditLine(ctx, entry), before: entry.before ?? null, after: entry.after ?? null });
    return;
  }
  const details = auditDetails(entry);
  if (details && auditNeedKey(entry.action) === null) logger.warn('audit: an action not in AUDIT_DETAIL_NEEDS; its details are for Super Admins only', { action: entry.action });
  w.create(ref, { ...auditLine(ctx, entry), hasDetails: details !== null });
  if (details) w.create(auditDetailsRef(orgId, ref.id), details);
}

/**
 * Records an audit entry inside the same transaction as the change, so a
 * change can never commit without its audit trail (nor its line without its
 * details). `orgId: null` writes to the platform log (actions that are not
 * inside one organization).
 */
export function recordAudit(tx: Transaction, ctx: AuditContext, orgId: string | null, entry: AuditEntry) {
  write(tx, ctx, orgId, entry);
}

/**
 * Records an audit entry outside a transaction (for reads worth tracing, e.g. opening a private document, and for
 * what happens after a commit, e.g. a sign-in code the email service has taken). `orgId: null` writes to the platform
 * log.
 */
export async function recordAuditNow(ctx: AuditContext, orgId: string | null, entry: AuditEntry) {
  const batch = db.batch();
  write(batch, ctx, orgId, entry);
  await batch.commit();
}
