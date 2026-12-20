// The print and brand kit's items (docs/PRINT_KIT.md, D84): head office adds and describes them, adds each new
// version's file (branches are told), archives and brings them back; branch managers browse and download them, and
// every download is counted. Filling an item in with a branch's details is fill.ts.
import { randomUUID } from 'node:crypto';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type AfterContext, command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { db } from '../core/firebase.js';
import { LINKS, notifyNew } from '../core/notify.js';
import { holds, type Membership } from '../core/rbac.js';
import { id, reason } from '../core/schemas.js';
import { staffOf } from '../core/staff.js';
import { saveFile } from '../core/storage.js';
import { discardFile, FILE_TYPES, placeIsFree, readStored, readUpload, savedAs, type StoredFile, storedFile, uploadOf } from '../core/uploads.js';
import { printItemMachine } from '../machines/printkit.js';
import {
  CATEGORIES,
  countsFor,
  FILL_PLACES,
  itemRow,
  itemsCol,
  keepsKit,
  loadItem,
  MAX_PRINT_BYTES,
  MAX_VERSIONS,
  mayUse,
  type PrintItem,
  QR_TARGETS,
  useRef,
  type Version,
  versionsCol,
} from './model.js';

const doer = (actor: { uid: string; email: string | null }, requestId?: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

const fill = z
  .strictObject({ place: z.enum(FILL_PLACES), qr: z.enum(QR_TARGETS) })
  .nullable()
  .default(null);

/**
 * The kit's items for someone who may take them for their organization (`printkit.use`), or who keeps the kit; head
 * office also sees archived items (`show: ARCHIVED`). Newest version first within each category.
 */
export const list = query('printkit-list', z.strictObject({ orgId: id, show: z.enum(['ACTIVE', 'ARCHIVED']).default('ACTIVE') }), async ({ actor, input }) => {
  const keeps = await keepsKit(actor);
  if (input.show === 'ARCHIVED' && !keeps) throw errors.forbidden('Only head office sees archived items.');
  if (!keeps && !(await actor.can('printkit.use', input.orgId))) throw errors.forbidden();
  const snap = await itemsCol().where('status', '==', input.show).limit(500).get();
  const items = snap.docs.map((d) => itemRow(d)).filter((i) => keeps || i.current !== null);
  items.sort((a, b) => a.category.localeCompare(b.category) || (b.current?.at ?? '').localeCompare(a.current?.at ?? '') || a.title.localeCompare(b.title));
  return { items, canManage: keeps };
});

const saveSchema = z.strictObject({
  /** null: a new item. */
  printItemId: id.nullable().default(null),
  title: z.string().trim().min(2, 'Give it a title.').max(100),
  category: z.enum(CATEGORIES),
  size: z.string().trim().min(2, 'Say its size as printed.').max(60),
  description: z.string().trim().max(1000).default(''),
  fill,
});

/**
 * Adds an item to the kit, or changes what it says (not while archived), by head office. An item that takes the
 * branch's details needs a PDF: it can't be set on one whose current file is an image.
 */
export const save = command('printkit-save', saveSchema, async ({ actor, input, requestId }, tx) => {
  if (!(await keepsKit(actor, tx))) throw errors.forbidden('Only head office changes the print kit.');
  const ref = input.printItemId ? itemsCol().doc(input.printItemId) : itemsCol().doc();
  const snap = input.printItemId ? await tx.get(ref) : null;
  const was = snap?.exists ? (snap.data() as PrintItem) : null;
  if (snap && !was) throw errors.notFound('Item');
  if (was && was.status !== 'ACTIVE') throw errors.conflict('PRINT_ITEM_ARCHIVED');
  if (input.fill && was?.current && was.current.contentType !== 'application/pdf') throw errors.invalid('Only a PDF can take the branch’s details. Add a PDF version first.', 'fill');
  const fields = { title: input.title, category: input.category, size: input.size, description: input.description, fill: input.fill };
  if (was) tx.update(ref, { ...fields, updatedAt: FieldValue.serverTimestamp() });
  else {
    const item: PrintItem = { ...fields, status: printItemMachine.start('ACTIVE'), version: 0, current: null, downloads: 0, fills: 0, createdBy: staffOf(actor) };
    tx.create(ref, { ...item, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  }
  recordAudit(tx, doer(actor, requestId), null, {
    action: was ? 'printkit.update' : 'printkit.create',
    entityType: 'printItem',
    entityId: ref.id,
    before: was ? { title: was.title, category: was.category, size: was.size, fill: was.fill } : null,
    after: { title: fields.title, category: fields.category, size: fields.size, fill: fields.fill },
  });
  return { printItemId: ref.id };
});

const versionSchema = z.strictObject({ printItemId: id, note: z.string().trim().max(300).default(''), file: uploadOf(MAX_PRINT_BYTES) });

interface Staged {
  versionId: string;
  file: StoredFile;
}

interface Announce {
  itemId: string;
  title: string;
  first: boolean;
}

/**
 * Adds a new version of an item's file (a PDF, PNG or JPEG; a PDF that opens, for an item that takes the branch's
 * details), which becomes the one branches download. Earlier versions are kept. Branch managers in every organization
 * are told (in the app), once.
 */
export const addVersion = command<typeof versionSchema, { printItemId: string; versionId: string; number: number; announce: Announce }, Staged>(
  'printkit-addVersion',
  versionSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    if (!(await keepsKit(actor, tx))) throw errors.forbidden('Only head office changes the print kit.');
    const { ref, item } = await loadItem(tx, input.printItemId);
    if (item.status !== 'ACTIVE') throw errors.conflict('PRINT_ITEM_ARCHIVED');
    if (item.version >= MAX_VERSIONS) throw errors.invalid(`An item keeps ${MAX_VERSIONS} versions at most. Add a new item instead.`, 'file');
    const staged = prepared!;
    if (item.fill && staged.file.contentType !== 'application/pdf') throw errors.invalid('This item takes the branch’s details: upload a PDF.', 'file');
    const number = item.version + 1;
    const version: Version = { ...staged.file, versionId: staged.versionId, number, note: input.note, by: staffOf(actor), at: Timestamp.now() };
    tx.create(versionsCol(input.printItemId).doc(staged.versionId), version);
    tx.update(ref, { version: number, current: version, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), null, {
      action: 'printkit.addVersion',
      entityType: 'printItem',
      entityId: input.printItemId,
      before: item.current ? { number: item.current.number, file: item.current.fileName } : null,
      after: { number, file: version.fileName, note: input.note },
    });
    return { printItemId: input.printItemId, versionId: staged.versionId, number, announce: { itemId: input.printItemId, title: item.title, first: number === 1 } };
  },
  announce,
  {
    prepare: async ({ actor, input }) => {
      if (!(await keepsKit(actor))) throw errors.forbidden('Only head office changes the print kit.');
      const read = readUpload(input.file, MAX_PRINT_BYTES, FILE_TYPES);
      const { item } = await loadItem(null, input.printItemId);
      if (item.fill) {
        if (read.type !== 'application/pdf') throw errors.invalid('This item takes the branch’s details: upload a PDF.', 'file');
        // Checked now, not when a branch first asks for a copy: a PDF that pdf-lib can't open (or is locked) can't be filled.
        await PDFDocument.load(read.bytes).catch(() => {
          throw errors.invalid('This PDF can’t be filled in (it is locked or damaged). Save it again without a password.', 'file');
        });
      }
      const versionId = versionsCol(input.printItemId).doc().id;
      const path = filePath('printKitFile', { itemId: input.printItemId, file: `${versionId}-${randomUUID().slice(0, 8)}.${read.ext}` });
      await placeIsFree(path);
      const saved = await saveFile(path, read.bytes, savedAs(read));
      return { versionId, file: storedFile(saved, input.file, read) };
    },
    discard: (staged) => discardFile(staged.file),
  },
);

/** Tells those who take items for each organization of a new item or version (in the app), keyed by the request. */
async function announce(r: { announce: Announce }, ctx: AfterContext<unknown>) {
  const { itemId, title, first } = r.announce;
  const orgs = await db.collection('orgs').where('status', '==', 'ACTIVE').select().get();
  const lists = await Promise.all(
    orgs.docs.map(async (o) => {
      const held = await db.collectionGroup('memberships').where('orgId', '==', o.id).where('status', '==', 'ACTIVE').get();
      return held.docs
        .map((d) => d.data() as Membership)
        .filter((m) => holds(m, 'printkit.use'))
        .map((m) => ({
          uid: m.uid,
          notice: {
            orgId: o.id,
            kind: 'printkit.new' as const,
            title: first ? 'New in the print kit' : 'A new version in the print kit',
            body: title,
            link: `${LINKS.printKit}?item=${itemId}`,
            key: ctx.requestId,
            whatsapp: false,
          },
        }));
    }),
  );
  await notifyNew(lists.flat(), ctx.uid);
}

const statusSchema = z.strictObject({ printItemId: id, reason });

/** Takes an item out of the kit (out of date): branches no longer see it. Its files are kept. */
export const archive = command('printkit-archive', statusSchema, async ({ actor, input, requestId }, tx) => {
  if (!(await keepsKit(actor, tx))) throw errors.forbidden('Only head office changes the print kit.');
  const { ref, item } = await loadItem(tx, input.printItemId);
  if (item.status === 'ARCHIVED') throw errors.conflict('PRINT_ITEM_ARCHIVED');
  const status = printItemMachine.assert(item.status, 'ARCHIVED');
  tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), null, {
    action: 'printkit.archive',
    entityType: 'printItem',
    entityId: input.printItemId,
    reason: input.reason,
    before: { status: item.status },
    after: { status },
  });
  return { printItemId: input.printItemId, status };
});

/** Brings an archived item back into the kit. */
export const restore = command('printkit-restore', statusSchema, async ({ actor, input, requestId }, tx) => {
  if (!(await keepsKit(actor, tx))) throw errors.forbidden('Only head office changes the print kit.');
  const { ref, item } = await loadItem(tx, input.printItemId);
  if (item.status === 'ACTIVE') throw errors.conflict('NOT_ARCHIVED', 'This item is in the kit already.');
  const status = printItemMachine.assert(item.status, 'ACTIVE');
  tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), null, {
    action: 'printkit.restore',
    entityType: 'printItem',
    entityId: input.printItemId,
    reason: input.reason,
    before: { status: item.status },
    after: { status },
  });
  return { printItemId: input.printItemId, status };
});

/** Every version of an item, newest first, and how many each organization took of it: for head office. */
export const versions = query('printkit-versions', z.strictObject({ printItemId: id }), async ({ actor, input }) => {
  if (!(await keepsKit(actor))) throw errors.forbidden('Only head office sees an item’s versions.');
  await loadItem(null, input.printItemId);
  const [snap, orgs] = await Promise.all([versionsCol(input.printItemId).orderBy('number', 'desc').limit(MAX_VERSIONS).get(), db.collection('orgs').select('name').get()]);
  const uses = orgs.empty ? [] : await db.getAll(...orgs.docs.map((o) => useRef(o.id, input.printItemId)));
  return {
    versions: snap.docs.map((d) => {
      const v = d.data() as Version;
      return { versionId: d.id, number: v.number, fileName: v.fileName, contentType: v.contentType, size: v.size, note: v.note, by: v.by, at: v.at.toDate().toISOString() };
    }),
    use: uses
      .map((u, i) => ({
        orgId: orgs.docs[i].id,
        orgName: (orgs.docs[i].get('name') as string | undefined) ?? orgs.docs[i].id,
        downloads: (u.get('downloads') as number | undefined) ?? 0,
        fills: (u.get('fills') as number | undefined) ?? 0,
      }))
      .filter((u) => u.downloads || u.fills),
  };
});

/**
 * Counts a download or a filled copy for the item and, when the caller took it as its staff (`countsFor`), the
 * organization, once the file is on its way.
 */
export async function countUse(orgId: string | null, itemId: string, what: 'downloads' | 'fills') {
  const batch = db.batch();
  batch.update(itemsCol().doc(itemId), { [what]: FieldValue.increment(1) });
  if (orgId) batch.set(useRef(orgId, itemId), { itemId, [what]: FieldValue.increment(1), lastAt: FieldValue.serverTimestamp() }, { merge: true });
  await batch.commit();
}

/**
 * An item's current file (base64) for someone who may take it for the organization, counted; head office may also
 * take an earlier version, or an archived item's.
 */
export const download = query('printkit-download', z.strictObject({ orgId: id, printItemId: id, versionId: id.nullable().default(null) }), async ({ actor, input }) => {
  if (!(await mayUse(actor, input.orgId))) throw errors.forbidden();
  const { item } = await loadItem(null, input.printItemId);
  const keeps = input.versionId || item.status !== 'ACTIVE' ? await keepsKit(actor) : false;
  if (item.status !== 'ACTIVE' && !keeps) throw errors.notFound('Item');
  let file: StoredFile | null = item.current;
  if (input.versionId && input.versionId !== item.current?.versionId) {
    if (!keeps) throw errors.forbidden('Only head office takes an earlier version.');
    const v = await versionsCol(input.printItemId).doc(input.versionId).get();
    if (!v.exists) throw errors.notFound('Version');
    file = v.data() as Version;
  }
  if (!file) throw errors.notFound('File');
  actor.assertDecided();
  const out = await readStored(file);
  await countUse(await countsFor(actor, input.orgId), input.printItemId, 'downloads');
  return out;
});
