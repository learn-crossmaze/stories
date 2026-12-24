// The print & brand kit's items (docs/PRINT_KIT.md, D84, D160): those who keep a kit add and describe items, archive
// them and bring them back; branch managers browse and download them (every download counted). Head office's kit is
// seen by every organization; an organization's own items only by it, a branch's only at that branch. Files and
// versions are uploads.ts, previews thumbs.ts, filling an item in with a branch's details fill.ts.
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { isOn } from '../core/control.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { LINKS, notifyNew } from '../core/notify.js';
import { ALL_BRANCHES, coversBranch, holds, type Membership } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { staffOf } from '../core/staff.js';
import { readStored, type StoredFile } from '../core/uploads.js';
import { printItemMachine } from '../machines/printkit.js';
import {
  categoriesFor,
  countsFor,
  FILE_ROLES,
  FILL_PLACES,
  fillSized,
  itemRef,
  itemRow,
  itemsCol,
  type Kit,
  kitField,
  keepsKit,
  keepsOwn,
  loadItem,
  MAX_VERSIONS,
  maySee,
  opensForFill,
  ownRights,
  passRef,
  PASS_MINUTES,
  type PrintItem,
  QR_TARGETS,
  requireKeeper,
  useRef,
  type Version,
  versionRow,
  versionsCol,
} from './model.js';

export const doer = (actor: { uid: string; email: string | null }, requestId?: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** The log an item's changes go in: head office's kit in the platform log, an organization's own items in its log. */
export const logOf = (kit: Kit, orgId: string) => (kit === 'OWN' ? orgId : null);

const fill = z
  .strictObject({ place: z.enum(FILL_PLACES), qr: z.enum(QR_TARGETS) })
  .nullable()
  .default(null);

/**
 * The kit as the caller may see it in an organization: head office's items (with `printkit.use` there, or keeping
 * head office's kit), and the organization's own: its own items for everyone there who takes the kit, a branch's only
 * for those at that branch (by their membership of it alone: a Super Admin of no membership there sees none).
 * Archived items only for those who keep them; items with no file yet only for them too. With the lists the item
 * form needs: the categories (the organization's, head office's), and where the caller may add own items (branch
 * ids, or "*" for every branch and the organization's).
 */
export const list = query('printkit-list', z.strictObject({ orgId: id, show: z.enum(['ACTIVE', 'ARCHIVED']).default('ACTIVE') }), async ({ actor, input }) => {
  // Head office's kit by the organization's rights (every right, for a Super Admin); its own items by a membership of
  // it alone (model.ts `ownRights`): a Super Admin listing an organization they don't belong to sees none of them.
  const [keeps, rights, own] = await Promise.all([keepsKit(actor), actor.permissions(input.orgId), ownRights(actor, input.orgId)]);
  const uses = rights.perms.has('printkit.use');
  const ownsSome = own.keepsSome;
  if (!keeps && !uses && !ownsSome) throw errors.forbidden();
  const [hoSnap, ownSnap, categories, headOfficeCategories] = await Promise.all([
    (input.show === 'ARCHIVED' || !uses) && !keeps ? null : itemsCol('HEAD_OFFICE', input.orgId).where('status', '==', input.show).limit(500).get(),
    ownsSome || own.uses(null) ? itemsCol('OWN', input.orgId).where('status', '==', input.show).limit(500).get() : null,
    categoriesFor('OWN', input.orgId),
    categoriesFor('HEAD_OFFICE', input.orgId),
  ]);
  const items = [
    ...(hoSnap?.docs ?? []).map((d) => itemRow(d, 'HEAD_OFFICE', keeps)).filter((i) => keeps || (uses && i.current !== null)),
    ...(ownSnap?.docs ?? [])
      .map((d) => {
        const branchId = (d.get('branchId') as string | null | undefined) ?? null;
        return itemRow(d, 'OWN', own.keeps(branchId));
      })
      .filter((i) => i.canManage || (input.show === 'ACTIVE' && own.uses(i.branchId) && i.current !== null)),
  ];
  items.sort((a, b) => (b.current?.at ?? '').localeCompare(a.current?.at ?? '') || a.title.localeCompare(b.title));
  const ownBranches = !ownsSome ? [] : own.branchIds.includes(ALL_BRANCHES) ? [ALL_BRANCHES] : own.branchIds;
  return { items, canManage: keeps, ownBranches, categories, headOfficeCategories };
});

const text = (max: number) => z.string().trim().max(max).default('');

const saveSchema = z.strictObject({
  orgId: id,
  kit: kitField,
  /** null: a new item. */
  printItemId: id.nullable().default(null),
  /** An own item's branch (null: the whole organization's). Set when it is added; head office's items have none. */
  branchId: id.nullable().default(null),
  title: z.string().trim().min(2, 'Give it a name.').max(100),
  category: z.string().trim().min(1, 'Choose what it is.').max(40),
  size: z.string().trim().min(2, 'Say its size as printed.').max(80),
  material: text(120),
  colours: text(120),
  finish: text(120),
  description: text(1000),
  fill,
});

/** A version's print file checked before `save`'s transaction: whether pdf-lib opens it (versions that don't say). */
interface FillChecked {
  versionId: string;
  fillable: boolean;
}

/**
 * Adds an item to a kit, or changes what it says (not while archived), by those who keep it. An own item is for one
 * branch or the whole organization, chosen when it is added. An item that takes the branch's details needs a PDF
 * small enough to fill in that opens: it can't be set on one whose current file is a picture, a large PDF, or a PDF
 * that is locked or damaged (as each version records; one added before versions recorded it is opened first).
 */
export const save = command<typeof saveSchema, { printItemId: string }, FillChecked | null>(
  'printkit-save',
  saveSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    if (input.kit === 'HEAD_OFFICE' && input.branchId) throw errors.invalid('Head office’s items are for every organisation, not one branch.', 'branchId');
    const ref = input.printItemId ? itemsCol(input.kit, input.orgId).doc(input.printItemId) : itemsCol(input.kit, input.orgId).doc();
    const snap = input.printItemId ? await tx.get(ref) : null;
    const was = snap?.exists ? (snap.data() as PrintItem) : null;
    const branchId = was ? (was.branchId ?? null) : input.branchId;
    await requireKeeper(actor, input.kit, input.orgId, { branchId }, tx);
    if (snap && !was) throw errors.notFound('Item');
    if (was && (was.branchId ?? null) !== input.branchId) throw errors.invalid('An item stays with the branch it was added for. Add a new item for another branch.', 'branchId');
    const [branch, categories] = await Promise.all([
      input.kit === 'OWN' && branchId && !was ? tx.get(db.doc(`orgs/${input.orgId}/branches/${branchId}`)) : Promise.resolve(null),
      categoriesFor(input.kit, input.orgId, tx),
    ]);
    if (branch && !branch.exists) throw errors.notFound('Branch');
    if (was && was.status !== 'ACTIVE') throw errors.conflict('PRINT_ITEM_ARCHIVED');
    // A category switched off since stays on the items that have it; a new choice must be one offered now.
    if (!(was && was.category === input.category) && !isOn(categories, input.category)) throw errors.invalid('Choose what it is from the list.', 'category');
    if (input.fill && was?.current) {
      if (!fillSized(was.current)) throw errors.invalid('Only a PDF of 7 MB at most can take the branch’s details. Add such a version first.', 'fill');
      const fillable = was.current.fillable ?? (prepared?.versionId === was.current.versionId ? prepared.fillable : null);
      // A version added since the check, of a kind that doesn't say: checked again on the next try.
      if (fillable === null) throw errors.conflict('RETRY', 'A new version of this item was added meanwhile. Try again.', 'fill');
      if (!fillable) throw errors.invalid('This item’s PDF can’t be filled in (it is locked or damaged). Add a version saved without a password first.', 'fill');
    }
    const categoryLabel = categories.find((c) => c.key === input.category)?.label ?? was?.categoryLabel ?? '';
    const fields = {
      title: input.title,
      category: input.category,
      categoryLabel,
      size: input.size,
      material: input.material,
      colours: input.colours,
      finish: input.finish,
      description: input.description,
      fill: input.fill,
    };
    if (was) tx.update(ref, { ...fields, updatedAt: FieldValue.serverTimestamp() });
    else {
      const item: PrintItem = {
        ...fields,
        status: printItemMachine.start('ACTIVE'),
        orgId: input.kit === 'OWN' ? input.orgId : null,
        branchId: input.kit === 'OWN' ? branchId : null,
        version: 0,
        current: null,
        downloads: 0,
        fills: 0,
        createdBy: staffOf(actor),
      };
      tx.create(ref, { ...item, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    }
    recordAudit(tx, doer(actor, requestId), logOf(input.kit, input.orgId), {
      action: was ? 'printkit.update' : 'printkit.create',
      entityType: 'printItem',
      entityId: ref.id,
      branchId,
      before: was ? { title: was.title, category: was.category, size: was.size, material: was.material ?? '', fill: was.fill } : null,
      after: { title: fields.title, category: fields.category, size: fields.size, material: fields.material, fill: fields.fill },
    });
    return { printItemId: ref.id };
  },
  null,
  {
    // Opens the current PDF only for an item set to take the branch's details whose version doesn't record whether it
    // opens; checked again in the transaction, which also refuses an item that is missing.
    prepare: async ({ actor, input }) => {
      const snap = input.printItemId ? await itemsCol(input.kit, input.orgId).doc(input.printItemId).get() : null;
      const item = snap?.exists ? (snap.data() as PrintItem) : null;
      await requireKeeper(actor, input.kit, input.orgId, { branchId: item ? (item.branchId ?? null) : input.branchId });
      const v = item?.current;
      if (!input.fill || !v || v.fillable !== undefined || !fillSized(v)) return null;
      return { versionId: v.versionId, fillable: await opensForFill(v) };
    },
  },
);

/** What a new item or version tells those who take the kit. */
export interface Announce {
  kit: Kit;
  orgId: string;
  branchId: string | null;
  itemId: string;
  title: string;
  first: boolean;
}

/**
 * Tells those who take the kit of a new item or version (in the app), keyed by the request: for head office's kit,
 * everyone with `printkit.use` in every active organization; for an own item, those of its organization who take the
 * kit at its branch (any branch, for the organization's).
 */
export async function announce(a: Announce, ctx: AfterContext<unknown>) {
  const orgIds = a.kit === 'OWN' ? [a.orgId] : (await db.collection('orgs').where('status', '==', 'ACTIVE').select().get()).docs.map((o) => o.id);
  const lists = await Promise.all(
    orgIds.map(async (orgId) => {
      const held = await db.collectionGroup('memberships').where('orgId', '==', orgId).where('status', '==', 'ACTIVE').get();
      return held.docs
        .map((d) => d.data() as Membership)
        .filter((m) => holds(m, 'printkit.use') && (a.kit === 'HEAD_OFFICE' || !a.branchId || coversBranch(m.branchIds, a.branchId)))
        .map((m) => ({
          uid: m.uid,
          notice: {
            orgId,
            kind: 'printkit.new' as const,
            title: a.first ? 'New in the print & brand kit' : 'A new version in the print & brand kit',
            body: a.title,
            link: `${LINKS.printKit}?item=${a.itemId}${a.kit === 'OWN' ? '&kit=own' : ''}`,
            key: ctx.requestId,
            whatsapp: false,
          },
        }));
    }),
  );
  await notifyNew(lists.flat(), ctx.uid);
}

const statusSchema = z.strictObject({ ...itemRef, reason });

/** Takes an item out of its kit (out of date): branches no longer see it. Its files are kept. */
export const archive = command('printkit-archive', statusSchema, async ({ actor, input, requestId }, tx) => {
  const { ref, item } = await loadItem(tx, input.kit, input.orgId, input.printItemId);
  await requireKeeper(actor, input.kit, input.orgId, item, tx);
  if (item.status === 'ARCHIVED') throw errors.conflict('PRINT_ITEM_ARCHIVED');
  const status = printItemMachine.assert(item.status, 'ARCHIVED');
  tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), logOf(input.kit, input.orgId), {
    action: 'printkit.archive',
    entityType: 'printItem',
    entityId: input.printItemId,
    branchId: item.branchId ?? null,
    reason: input.reason,
    before: { status: item.status },
    after: { status },
  });
  return { printItemId: input.printItemId, status };
});

/** Brings an archived item back into its kit. */
export const restore = command('printkit-restore', statusSchema, async ({ actor, input, requestId }, tx) => {
  const { ref, item } = await loadItem(tx, input.kit, input.orgId, input.printItemId);
  await requireKeeper(actor, input.kit, input.orgId, item, tx);
  if (item.status === 'ACTIVE') throw errors.conflict('NOT_ARCHIVED', 'This item is in the kit already.');
  const status = printItemMachine.assert(item.status, 'ACTIVE');
  tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), logOf(input.kit, input.orgId), {
    action: 'printkit.restore',
    entityType: 'printItem',
    entityId: input.printItemId,
    branchId: item.branchId ?? null,
    reason: input.reason,
    before: { status: item.status },
    after: { status },
  });
  return { printItemId: input.printItemId, status };
});

/**
 * Every version of an item, newest first, for those who keep it; for head office's items also how many each
 * organization took.
 */
export const versions = query('printkit-versions', z.strictObject(itemRef), async ({ actor, input }) => {
  const { item } = await loadItem(null, input.kit, input.orgId, input.printItemId);
  await requireKeeper(actor, input.kit, input.orgId, item);
  const snap = await versionsCol(input.kit, input.orgId, input.printItemId).orderBy('number', 'desc').limit(MAX_VERSIONS).get();
  let use: { orgId: string; orgName: string; downloads: number; fills: number }[] = [];
  if (input.kit === 'HEAD_OFFICE') {
    const orgs = await db.collection('orgs').select('name').get();
    const uses = orgs.empty ? [] : await db.getAll(...orgs.docs.map((o) => useRef(o.id, input.printItemId)));
    use = uses
      .map((u, i) => ({
        orgId: orgs.docs[i].id,
        orgName: (orgs.docs[i].get('name') as string | undefined) ?? orgs.docs[i].id,
        downloads: (u.get('downloads') as number | undefined) ?? 0,
        fills: (u.get('fills') as number | undefined) ?? 0,
      }))
      .filter((u) => u.downloads || u.fills);
  }
  return { versions: snap.docs.map((d) => versionRow({ ...(d.data() as Version), versionId: d.id })), use };
});

/**
 * Counts a download or a filled copy for the item and, when the caller took it as its staff (`countsFor`), the
 * organization, once the file is on its way.
 */
export async function countUse(kit: Kit, orgId: string, countFor: string | null, itemId: string, what: 'downloads' | 'fills') {
  const batch = db.batch();
  batch.update(itemsCol(kit, orgId).doc(itemId), { [what]: FieldValue.increment(1) });
  if (countFor) batch.set(useRef(countFor, itemId), { itemId, [what]: FieldValue.increment(1), lastAt: FieldValue.serverTimestamp() }, { merge: true });
  await batch.commit();
}

/** The file of a version asked for: its print file, or the CorelDRAW or Illustrator file kept with it. */
function fileOf(v: Version, role: (typeof FILE_ROLES)[number]): (StoredFile & { slotId?: string }) | null {
  if (role === 'CDR') return v.cdr ?? null;
  if (role === 'AI') return v.ai ?? null;
  return v;
}

/**
 * A file of an item, for someone who may see the item, counted: its current version's, or for those who keep it an
 * earlier version's or an archived item's. A file uploaded straight to Storage is read there by the browser with a
 * pass to it for PASS_MINUTES (storage.rules): the answer is where it is, never its bytes. One sent with a command
 * before that (7 MB at most) comes back in the answer, as before.
 */
export const download = query('printkit-download', z.strictObject({ ...itemRef, versionId: id.nullable().default(null), role: z.enum(FILE_ROLES).default('PRINT') }), async ({ actor, input }) => {
  const { item } = await loadItem(null, input.kit, input.orgId, input.printItemId);
  if (!(await maySee(actor, input.kit, input.orgId, item))) throw errors.forbidden();
  const earlier = !!input.versionId && input.versionId !== item.current?.versionId;
  const keeps = earlier || item.status !== 'ACTIVE' ? await (input.kit === 'OWN' ? keepsOwn(actor, input.orgId, item.branchId ?? null) : keepsKit(actor)) : false;
  if (item.status !== 'ACTIVE' && !keeps) throw errors.notFound('Item');
  let version: Version | null = item.current;
  if (earlier) {
    if (!keeps) throw errors.forbidden('Only those who keep the item take an earlier version.');
    const v = await versionsCol(input.kit, input.orgId, input.printItemId).doc(input.versionId!).get();
    if (!v.exists) throw errors.notFound('Version');
    version = v.data() as Version;
  }
  const file = version ? fileOf(version, input.role) : null;
  if (!file) throw errors.notFound('File');
  actor.assertDecided();
  const countFor = await countsFor(actor, input.kit, input.orgId);
  if (file.slotId) {
    await passRef(actor.uid, file.slotId).set({ uid: actor.uid, slotId: file.slotId, expireAt: Timestamp.fromMillis(Date.now() + PASS_MINUTES * 60_000) });
    await countUse(input.kit, input.orgId, countFor, input.printItemId, 'downloads');
    return { path: file.path, fileName: file.fileName, contentType: file.contentType, size: file.size };
  }
  const out = await readStored(file);
  await countUse(input.kit, input.orgId, countFor, input.printItemId, 'downloads');
  return out;
});
