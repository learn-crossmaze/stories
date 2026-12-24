// The asset register (docs/BRANCH_OPS.md §4): adding and changing assets (tagged AST-00001 across the organization),
// the branch's list, one asset with its history and documents, the report, and the pickers (staff, vendors).
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { amount, day, doerOf, readActiveBranch, todayIST } from '../cashbook/model.js';
import { heldAssetDocs } from '../core/assetHolders.js';
import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { everyBranch } from '../core/everyBranch.js';
import { db } from '../core/firebase.js';
import { DEFAULT_PATTERNS, reserveCodes } from '../core/numbering.js';
import { type Actor, ALL_BRANCHES, coversBranch } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { type EmployeeStatus, employeesCol, WORKING_STATUSES } from '../hr/model.js';
import { writtenOffAtExit } from '../hr/resignations.js';
import { assetMachine, type AssetStatus } from '../machines/branchOps.js';
import { vendorsCol } from '../purchasing/model.js';
import {
  type Asset,
  type AssetDocument,
  assetsCol,
  assetView,
  CATEGORIES,
  CONDITIONS,
  documentsCol,
  endsWithin,
  EXPIRY_DAYS,
  type AssetEvent,
  eventsCol,
  readAsset,
  requireViewer,
  writeEvent,
} from './model.js';

const audit = (actor: Actor, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });
const text = (max: number) => z.string().trim().max(max).default('');

const saveSchema = z.strictObject({
  orgId: id,
  /** null: a new asset (tagged on saving). */
  assetId: id.nullable(),
  branchId: id,
  name: z.string().trim().min(2, 'Say what the asset is.').max(100),
  category: z.enum(CATEGORIES),
  make: text(60),
  model: text(60),
  serial: text(60),
  purchase: z.strictObject({
    date: day.nullable().default(null),
    priceMinor: amount.nullable().default(null),
    /** A vendor from purchasing, when it was bought from one. */
    vendorId: id.nullable().default(null),
    vendorName: text(100),
    invoiceNumber: text(40),
  }),
  warrantyUntil: day.nullable().default(null),
  amcUntil: day.nullable().default(null),
  condition: z.enum(CONDITIONS).default('GOOD'),
  notes: text(500),
});

/** Adds an asset at a branch (tagged in the organization's series), or changes one (its branch changes by a move). */
export const save = command('assets-save', saveSchema, async ({ actor, input, requestId }, tx) => {
  await actor.require('assets.manage', input.orgId, input.branchId, tx);
  const ref = input.assetId ? assetsCol(input.orgId).doc(input.assetId) : assetsCol(input.orgId).doc();
  const [before, vendor] = await Promise.all([
    input.assetId ? tx.get(ref) : Promise.resolve(null),
    input.purchase.vendorId ? tx.get(vendorsCol(input.orgId).doc(input.purchase.vendorId)) : Promise.resolve(null),
  ]);
  await readActiveBranch(tx, input.orgId, input.branchId);
  if (before && !before.exists) throw errors.notFound('Asset');
  const old = before?.data() as Asset | undefined;
  if (old && old.branchId !== input.branchId) throw errors.notFound('Asset');
  if (old?.status === 'DISPOSED') throw errors.conflict('NOT_OPEN', 'This asset was disposed of. Its record no longer changes.');
  if (vendor && !vendor.exists) throw errors.invalid('Choose one of the vendors.', 'purchase.vendorId');
  if (input.purchase.date && input.purchase.date > todayIST()) throw errors.invalid("The purchase date can't be in the future.", 'purchase.date');
  const numbered = old ? null : await reserveCodes(tx, { kind: 'asset', pattern: DEFAULT_PATTERNS.asset, values: {}, base: `orgs/${input.orgId}/counters` });
  const tag = old?.tag ?? numbered!.codes[0];
  numbered?.commit();
  const purchase = { ...input.purchase, vendorName: vendor ? ((vendor.get('name') as string | undefined) ?? input.purchase.vendorName) : input.purchase.vendorName };
  const fields = {
    name: input.name,
    category: input.category,
    make: input.make,
    model: input.model,
    serial: input.serial,
    purchase,
    warrantyUntil: input.warrantyUntil,
    amcUntil: input.amcUntil,
    condition: input.condition,
    notes: input.notes,
    updatedAt: FieldValue.serverTimestamp(),
  };
  const by = doerOf(actor);
  if (old) tx.update(ref, fields);
  else {
    tx.create(ref, {
      ...fields,
      tag,
      branchId: input.branchId,
      status: assetMachine.start('IN_STORE'),
      holder: null,
      disposal: null,
      documentCount: 0,
      createdBy: by,
      createdAt: FieldValue.serverTimestamp(),
    });
  }
  writeEvent(tx, input.orgId, ref.id, { tag, branchId: input.branchId }, { kind: old ? 'EDITED' : 'ADDED', condition: input.condition, by });
  recordAudit(tx, audit(actor, requestId), input.orgId, {
    action: old ? 'asset.edit' : 'asset.add',
    entityType: 'asset',
    entityId: ref.id,
    branchId: input.branchId,
    before: old ? { name: old.name, category: old.category, serial: old.serial, purchase: old.purchase, warrantyUntil: old.warrantyUntil, amcUntil: old.amcUntil, condition: old.condition } : null,
    after: { tag, name: input.name, category: input.category, serial: input.serial, purchase, warrantyUntil: input.warrantyUntil, amcUntil: input.amcUntil, condition: input.condition },
  });
  return { assetId: ref.id, tag };
});

// ------------------------------------------------------------------ reading

export const STATUS_FILTERS = ['LIVE', 'IN_STORE', 'ASSIGNED', 'IN_REPAIR', 'DISPOSED', 'ALL'] as const;

/**
 * A branch's assets, with how many are where and how many warranties and AMCs end within 30 days. `branchId` null:
 * every branch's ("All branches", D181), for someone who sees assets at every branch, leaving out branches where
 * Assets is off.
 */
export const list = query('assets-list', z.strictObject({ orgId: id, branchId: id.nullable(), status: z.enum(STATUS_FILTERS).default('LIVE') }), async ({ actor, input }) => {
  const shows = input.branchId ? null : await everyBranch(actor, input.orgId, ['assets.manage', 'assets.view'], 'assets');
  const manager = await requireViewer(actor, input.orgId, input.branchId ?? ALL_BRANCHES);
  const today = todayIST();
  const snap = await (input.branchId ? assetsCol(input.orgId).where('branchId', '==', input.branchId) : assetsCol(input.orgId)).get();
  const all = snap.docs.filter((d) => !shows || shows(d.get('branchId') as string)).map((d) => assetView(d, today));
  const live = all.filter((a) => a.status !== 'DISPOSED');
  const shown = all.filter((a) => (input.status === 'ALL' ? true : input.status === 'LIVE' ? a.status !== 'DISPOSED' : a.status === input.status));
  return {
    manager,
    assets: shown.sort((a, b) => a.tag.localeCompare(b.tag)),
    counts: {
      inStore: live.filter((a) => a.status === 'IN_STORE').length,
      assigned: live.filter((a) => a.status === 'ASSIGNED').length,
      inRepair: live.filter((a) => a.status === 'IN_REPAIR').length,
      endingSoon: live.filter((a) => a.warrantyEndingSoon || a.amcEndingSoon).length,
    },
  };
});

/** One asset, its history and its documents, and what the caller may do with it. */
export const get = query('assets-get', z.strictObject({ orgId: id, assetId: id }), async ({ actor, input }) => {
  const snap = await assetsCol(input.orgId).doc(input.assetId).get();
  if (!snap.exists) throw errors.notFound('Asset');
  const a = snap.data() as Asset;
  const manager = await requireViewer(actor, input.orgId, a.branchId);
  const [events, documents, writtenOff] = await Promise.all([
    eventsCol(input.orgId).where('assetId', '==', snap.id).orderBy('at', 'desc').limit(200).get(),
    documentsCol(input.orgId, snap.id).orderBy('at').get(),
    // Still with someone who has left, written off by their exit checklist: disposed of without taking it back.
    a.status === 'ASSIGNED' && a.holder ? writtenOffAtExit((r) => r.get(), input.orgId, a.holder.employeeId, snap.id) : null,
  ]);
  const status: AssetStatus = a.status;
  return {
    asset: assetView(snap, todayIST()),
    writtenOff,
    events: events.docs.map((e) => {
      const ev = e.data() as AssetEvent & { at?: FirebaseFirestore.Timestamp };
      return {
        eventId: e.id,
        kind: ev.kind,
        name: ev.name,
        condition: ev.condition,
        note: ev.note,
        costMinor: ev.costMinor,
        fromBranchId: ev.fromBranchId,
        toBranchId: ev.toBranchId,
        by: ev.by.name,
        at: ev.at?.toDate().toISOString() ?? null,
      };
    }),
    documents: documents.docs.map((d) => {
      const doc = d.data() as AssetDocument;
      return { documentId: d.id, kind: doc.kind, fileName: doc.fileName, contentType: doc.contentType, size: doc.size, by: doc.by.name };
    }),
    can: {
      edit: manager && status !== 'DISPOSED',
      handOut: manager && status === 'IN_STORE',
      takeBack: manager && status === 'ASSIGNED',
      move: manager && status === 'IN_STORE',
      sendForRepair: manager && status === 'IN_STORE',
      backFromRepair: manager && status === 'IN_REPAIR',
      logRepair: manager && status !== 'DISPOSED',
      dispose: manager && (status === 'IN_STORE' || status === 'IN_REPAIR' || !!writtenOff),
      documents: manager && status !== 'DISPOSED',
    },
  };
});

/**
 * The assets held by an employee: for those who see assets or handle leaving at the employee's branch (the exit
 * checklist lists them), and for the employee themself. Only assets at a branch where the register is On, as the
 * exit counts them (hr/employees.ts COMPLETE_OFFBOARDING). The employee is `holderId`, not `employeeId`, on purpose:
 * the router would judge the module at the employee's own branch, while their assets may be at any branch, so the
 * module need only be On somewhere (core/modules.ts `moduleRefusal`).
 */
export const held = query('assets-held', z.strictObject({ orgId: id, holderId: id }), async ({ actor, input }) => {
  const employee = await employeesCol(input.orgId).doc(input.holderId).get();
  if (!employee.exists) throw errors.notFound('Employee');
  const at = (employee.get('branchId') as string | null) ?? ALL_BRANCHES;
  const own = !!employee.get('uid') && employee.get('uid') === actor.uid;
  if (!own && !(await actor.can('assets.view', input.orgId, at)) && !(await actor.can('employees.lifecycle', input.orgId, at))) throw errors.forbidden();
  actor.recordDecision();
  // The same reading of what someone holds as their exit checklist's (core/assetHolders.ts).
  const inUse = (await heldAssetDocs(input.orgId, input.holderId)) ?? [];
  const today = todayIST();
  return {
    assets: inUse
      .map((d) => assetView(d, today))
      .map(({ assetId, tag, name, category, serial, branchId, holder, condition }) => ({ assetId, tag, name, category, serial, branchId, since: holder?.since ?? null, condition })),
  };
});

/** The assets the caller holds (My profile). */
export const mine = query('assets-mine', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await actor.requireMember(input.orgId);
  const snap = await assetsCol(input.orgId).where('holder.uid', '==', actor.uid).get();
  return {
    assets: snap.docs.map((d) => ({
      assetId: d.id,
      tag: d.get('tag') as string,
      name: d.get('name') as string,
      category: d.get('category') as string,
      since: (d.get('holder.since') as string | undefined) ?? null,
    })),
  };
});

/** The employees at a branch an asset may be handed to (those at work there, and those of no branch). */
export const employees = query('assets-employees', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('assets.manage', input.orgId, input.branchId);
  const [here, office] = await Promise.all([
    employeesCol(input.orgId).where('branchId', '==', input.branchId).select('fullName', 'code', 'status').get(),
    employeesCol(input.orgId).where('branchId', '==', null).select('fullName', 'code', 'status').get(),
  ]);
  return {
    employees: [...here.docs, ...office.docs]
      .filter((e) => WORKING_STATUSES.includes(e.get('status') as EmployeeStatus))
      .map((e) => ({ employeeId: e.id, name: e.get('fullName') as string, code: e.get('code') as string }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
});

/** The organization's vendors in use, to say where an asset was bought (from purchasing, when it is used). */
export const vendors = query('assets-vendors', z.strictObject({ orgId: id, branchId: id }), async ({ actor, input }) => {
  await actor.require('assets.manage', input.orgId, input.branchId);
  const snap = await vendorsCol(input.orgId).where('status', '==', 'ACTIVE').select('name').get();
  return { vendors: snap.docs.map((v) => ({ vendorId: v.id, name: v.get('name') as string })).sort((a, b) => a.name.localeCompare(b.name)) };
});

/**
 * Every asset at the branches the caller sees assets at (one branch, or all of them), for the report and its export,
 * with totals by status and category and the warranties and AMCs ending within 30 days.
 */
export const report = query('assets-report', z.strictObject({ orgId: id, branchId: id.nullable().default(null), disposed: z.boolean().default(false) }), async ({ actor, input }) => {
  const { perms, branchIds } = await actor.permissions(input.orgId);
  if (!perms.has('assets.view')) throw errors.forbidden();
  if (input.branchId && !coversBranch(branchIds, input.branchId)) throw errors.forbidden();
  const today = todayIST();
  const [snap, branches] = await Promise.all([
    input.branchId ? assetsCol(input.orgId).where('branchId', '==', input.branchId).get() : assetsCol(input.orgId).get(),
    db.collection(`orgs/${input.orgId}/branches`).select('name').get(),
  ]);
  const names = new Map(branches.docs.map((b) => [b.id, (b.get('name') as string | undefined) ?? b.id]));
  const rows = snap.docs
    .map((d) => assetView(d, today))
    .filter((a) => coversBranch(branchIds, a.branchId) && (input.disposed || a.status !== 'DISPOSED'))
    .map((a) => ({ ...a, branchName: names.get(a.branchId) ?? a.branchId }))
    .sort((a, b) => a.tag.localeCompare(b.tag));
  const live = rows.filter((r) => r.status !== 'DISPOSED');
  const count = <K extends string>(key: (r: (typeof rows)[number]) => K) => live.reduce<Record<string, number>>((m, r) => ({ ...m, [key(r)]: (m[key(r)] ?? 0) + 1 }), {});
  return {
    today,
    rows,
    totals: {
      count: live.length,
      valueMinor: live.reduce((n, r) => n + (r.purchase.priceMinor ?? 0), 0),
      byStatus: count((r) => r.status),
      byCategory: count((r) => r.category),
    },
    endingSoon: live
      .flatMap((r) => [
        ...(endsWithin(r.warrantyUntil, today, EXPIRY_DAYS[0]) ? [{ assetId: r.assetId, tag: r.tag, name: r.name, branchName: r.branchName, what: 'WARRANTY' as const, until: r.warrantyUntil! }] : []),
        ...(endsWithin(r.amcUntil, today, EXPIRY_DAYS[0]) ? [{ assetId: r.assetId, tag: r.tag, name: r.name, branchName: r.branchName, what: 'AMC' as const, until: r.amcUntil! }] : []),
      ])
      .sort((a, b) => a.until.localeCompare(b.until)),
  };
});

/** Reads an asset and refuses those who don't manage its branch's assets (for the moves and documents). */
export async function readManaged(actor: Actor, orgId: string, assetId: string, tx: FirebaseFirestore.Transaction) {
  const r = await readAsset(tx, orgId, assetId);
  await actor.require('assets.manage', orgId, r.a.branchId, tx);
  return r;
}
