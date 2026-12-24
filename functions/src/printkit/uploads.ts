// The print & brand kit's files (docs/PRINT_KIT.md §2, D160): a version's print file (a PDF, or a PNG or JPEG
// picture) and the designer's CorelDRAW (.cdr) and Illustrator (.ai) files, each up to 30 MB. Too large to send
// through a function (a call carries about 10 MB), so the browser uploads each one straight to Storage, resumable:
//   1. `printkit-startUpload` (by someone who keeps the item) opens a slot per file (`printKitFiles/{slotId}`): who may
//      upload, the exact name, size and type, for two hours. storage.rules lets only that person create only that
//      file there, once.
//   2. The browser uploads to the slot's path.
//   3. `printkit-addVersion` (or `-addSource`, a CorelDRAW or Illustrator file added to a version later) checks each
//      file is there, its size and its first bytes, then records it: the slot becomes the file's record (it holds the
//      path from then on, file register `printKitUpload`). A slot never kept leaves a file no record owns, which the
//      leftover-files tools remove.
// The version's preview is drawn after the commit (thumbs.ts); those who take the kit are told (items.ts `announce`).
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { type Actor } from '../core/rbac.js';
import { type AfterContext, command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { id } from '../core/schemas.js';
import { staffOf } from '../core/staff.js';
import { bucket } from '../core/storage.js';
import { type Announce, announce, doer, logOf } from './items.js';
import {
  FILE_ROLES,
  type FileRole,
  fillSized,
  itemRef,
  type Kit,
  type KitFile,
  loadItem,
  MAX_FILL_BYTES,
  MAX_KIT_BYTES,
  MAX_VERSIONS,
  opensForFill,
  type PrintItem,
  requireKeeper,
  slotsCol,
  SOURCE_ROLES,
  type Version,
  versionsCol,
} from './model.js';
import { dropTokens } from './passes.js';
import { keepThumb, type ThumbJob } from './thumbs.js';

/** Why a PDF can't be the file of an item that takes the branch's details. */
export const NOT_FILLABLE = 'This PDF can’t be filled in (it is locked or damaged). Save it again without a password.';

/** How long a slot stays open for its upload. */
export const SLOT_HOURS = 2;

/** The types a print file may be, with the extension it is kept under. */
const PRINT_TYPES: Record<string, string> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' };
/** The type each designer's file is kept as (browsers give none for them). */
const SOURCE_TYPES: Record<'CDR' | 'AI', { type: string; ext: string; words: string }> = {
  CDR: { type: 'application/vnd.corel-draw', ext: 'cdr', words: 'a CorelDRAW (.cdr) file' },
  AI: { type: 'application/illustrator', ext: 'ai', words: 'an Illustrator (.ai) file' },
};

/** An upload slot, which becomes the record of the file once kept. */
export interface Slot {
  uid: string;
  orgId: string;
  kit: Kit;
  itemId: string;
  role: FileRole;
  /** The file's name in its folder (`print.pdf`, `source.cdr`): storage.rules lets only this one be created. */
  name: string;
  /** Its name on the designer's computer, given back with a download. */
  fileName: string;
  contentType: string;
  size: number;
  status: 'OPEN' | 'KEPT';
  expiresAt: Timestamp;
  /** Set once the file is checked and kept (the file register reads it). */
  path: string | null;
  versionId?: string;
}

/** Whether a file's first bytes are what its slot says it is (never the name or type the browser sent). */
export function looksLike(role: FileRole, contentType: string, head: Buffer): boolean {
  const ascii = (from: number, to: number) => head.subarray(from, to).toString('latin1');
  if (role === 'CDR') {
    // CorelDRAW: a RIFF file of type CDR (up to version X3), or a ZIP package (X4 on).
    return (ascii(0, 4) === 'RIFF' && ascii(8, 11) === 'CDR') || head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  }
  if (role === 'AI') return ascii(0, 5) === '%PDF-' || ascii(0, 10) === '%!PS-Adobe';
  if (contentType === 'application/pdf') return ascii(0, 5) === '%PDF-';
  if (contentType === 'image/png') return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (contentType === 'image/jpeg') return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  return false;
}

const fileSchema = z.strictObject({
  role: z.enum(FILE_ROLES),
  fileName: z.string().trim().min(1).max(120),
  size: z.number().int().min(1).max(MAX_KIT_BYTES, 'A file can be 30 MB at most.'),
  /** What the browser says the file is (only a print file's is used: a PDF, PNG or JPEG). */
  contentType: z.string().trim().max(100).default(''),
});

const startSchema = z.strictObject({
  ...itemRef,
  files: z
    .array(fileSchema)
    .min(1)
    .max(3)
    .refine((f) => new Set(f.map((x) => x.role)).size === f.length, 'Send each kind of file once.'),
});

const extOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');

/**
 * Opens an upload slot for each file someone who keeps the item is about to upload, after checking what each may be:
 * the print file a PDF, PNG or JPEG (a PDF of 7 MB at most for an item branches fill in), the others a .cdr and an
 * .ai file, each 30 MB at most. Answers with where each goes and the type to upload it as.
 */
export const startUpload = command('printkit-startUpload', startSchema, async ({ actor, input }, tx) => {
  const { item } = await loadItem(tx, input.kit, input.orgId, input.printItemId);
  await requireKeeper(actor, input.kit, input.orgId, item, tx);
  if (item.status !== 'ACTIVE') throw errors.conflict('PRINT_ITEM_ARCHIVED');
  const expiresAt = Timestamp.fromMillis(Date.now() + SLOT_HOURS * 3_600_000);
  const uploads = input.files.map((f, i) => {
    let contentType: string;
    let ext: string;
    if (f.role === 'PRINT') {
      contentType = f.contentType;
      ext = PRINT_TYPES[contentType] ?? '';
      if (!ext) throw errors.invalid('The file to print must be a PDF, PNG or JPEG.', `files.${i}`);
      if (item.fill && (contentType !== 'application/pdf' || f.size > MAX_FILL_BYTES)) {
        throw errors.invalid('This item takes the branch’s details: upload a PDF of 7 MB at most.', `files.${i}`);
      }
    } else {
      ({ type: contentType, ext } = SOURCE_TYPES[f.role]);
      if (extOf(f.fileName) !== ext) throw errors.invalid(`Choose ${SOURCE_TYPES[f.role].words}.`, `files.${i}`);
    }
    const ref = slotsCol().doc();
    const name = `${f.role === 'PRINT' ? 'print' : 'source'}.${ext}`;
    const slot: Slot = {
      uid: actor.uid,
      orgId: input.orgId,
      kit: input.kit,
      itemId: input.printItemId,
      role: f.role,
      name,
      fileName: f.fileName,
      contentType,
      size: f.size,
      status: 'OPEN',
      expiresAt,
      path: null,
    };
    // A slot never kept is deleted a week on (Firestore TTL on `expireAt`, removed when it is kept); its file, if any,
    // then has no record and the leftover-files tools remove it.
    tx.create(ref, { ...slot, expireAt: Timestamp.fromMillis(expiresAt.toMillis() + 7 * 86_400_000), createdAt: FieldValue.serverTimestamp() });
    return { role: f.role, slotId: ref.id, path: filePath('printKitUpload', { slotId: ref.id, file: name }), contentType };
  });
  return { uploads };
});

/**
 * Checks an uploaded file before it is recorded: its slot is the caller's, for this item and this kind of file, still
 * open; the file is in Storage at the slot's path, of the size the slot says; its first bytes are what it should be.
 * Then takes away its download token.
 */
async function checkUpload(actor: Actor, input: { orgId: string; kit: Kit; printItemId: string }, slotId: string, role: FileRole, field: string): Promise<KitFile> {
  const snap = await slotsCol().doc(slotId).get();
  const slot = snap.data() as Slot | undefined;
  if (!slot || slot.uid !== actor.uid || slot.kit !== input.kit || slot.orgId !== input.orgId || slot.itemId !== input.printItemId || slot.role !== role) {
    throw errors.invalid('This upload belongs to something else. Upload the file again.', field);
  }
  if (slot.status !== 'OPEN') throw errors.conflict('PRINT_UPLOAD_MISSING', undefined, field);
  const path = filePath('printKitUpload', { slotId, file: slot.name });
  const file = bucket().file(path);
  const [exists] = await file.exists();
  if (!exists) throw errors.conflict('PRINT_UPLOAD_MISSING', undefined, field);
  const [meta] = await file.getMetadata();
  if (Number(meta.size) !== slot.size || slot.size > MAX_KIT_BYTES) throw errors.conflict('PRINT_UPLOAD_MISSING', 'A file did not upload whole. Upload it again.', field);
  const [head] = await file.download({ start: 0, end: 15 });
  if (!looksLike(role, slot.contentType, head)) {
    throw errors.invalid(
      role === 'PRINT' ? 'This file isn’t the PDF, PNG or JPEG it says it is. Save it again and upload it.' : `This file isn’t ${SOURCE_TYPES[role].words}. Save it again and upload it.`,
      field,
    );
  }
  // The token Storage gave the upload (the uploader has it): no address may open a kit file without a pass (passes.ts).
  await dropTokens(file);
  return { path, bucket: bucket().name, contentType: slot.contentType, size: slot.size, fileName: slot.fileName, slotId };
}

/** In the transaction: the slots are still open (a replay or a second tab has not kept them), then marked kept. */
async function keepSlots(tx: Transaction, files: KitFile[], versionId: string) {
  const snaps = await Promise.all(files.map((f) => tx.get(slotsCol().doc(f.slotId))));
  if (snaps.some((s) => s.get('status') !== 'OPEN')) throw errors.conflict('PRINT_UPLOAD_MISSING');
  return () => {
    for (const f of files) tx.update(slotsCol().doc(f.slotId), { status: 'KEPT', path: f.path, versionId, expireAt: FieldValue.delete(), keptAt: FieldValue.serverTimestamp() });
  };
}

const versionSchema = z.strictObject({
  ...itemRef,
  note: z.string().trim().max(300).default(''),
  /** The slots of the files uploaded: the print file, and the CorelDRAW and Illustrator files if any. */
  print: id,
  cdr: id.nullable().default(null),
  ai: id.nullable().default(null),
});

interface Staged {
  versionId: string;
  print: KitFile;
  cdr: KitFile | null;
  ai: KitFile | null;
  /** Whether the print file can be filled in (model.ts `Version.fillable`). */
  fillable: boolean;
}

interface VersionAdded {
  printItemId: string;
  versionId: string;
  number: number;
  announce: Announce;
  thumb: ThumbJob;
}

/**
 * Adds a new version of an item from files uploaded to its slots: it becomes the one to print, earlier ones are
 * kept. An item that takes the branch's details needs a PDF that opens. After the commit, those who take the kit are
 * told (once) and the preview is drawn.
 */
export const addVersion = command<typeof versionSchema, VersionAdded, Staged>(
  'printkit-addVersion',
  versionSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const { ref, item } = await loadItem(tx, input.kit, input.orgId, input.printItemId);
    await requireKeeper(actor, input.kit, input.orgId, item, tx);
    if (item.status !== 'ACTIVE') throw errors.conflict('PRINT_ITEM_ARCHIVED');
    if (item.version >= MAX_VERSIONS) throw errors.invalid(`An item keeps ${MAX_VERSIONS} versions at most. Add a new item instead.`, 'print');
    const staged = prepared!;
    const files = [staged.print, staged.cdr, staged.ai].filter((f): f is KitFile => f !== null);
    const keep = await keepSlots(tx, files, staged.versionId);
    // Read again here: the item may have been set to take the branch's details since the files were checked.
    if (item.fill && !fillSized(staged.print)) throw errors.invalid('This item takes the branch’s details: upload a PDF of 7 MB at most.', 'print');
    if (item.fill && !staged.fillable) throw errors.invalid(NOT_FILLABLE, 'print');
    const number = item.version + 1;
    const { slotId, ...printFile } = staged.print;
    const version: Version = {
      ...printFile,
      slotId,
      versionId: staged.versionId,
      number,
      note: input.note,
      by: staffOf(actor),
      at: Timestamp.now(),
      cdr: staged.cdr,
      ai: staged.ai,
      thumb: null,
      fillable: staged.fillable,
    };
    keep();
    tx.create(versionsCol(input.kit, input.orgId, input.printItemId).doc(staged.versionId), version);
    tx.update(ref, { version: number, current: version, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), logOf(input.kit, input.orgId), {
      action: 'printkit.addVersion',
      entityType: 'printItem',
      entityId: input.printItemId,
      branchId: item.branchId ?? null,
      before: item.current ? { number: item.current.number, file: item.current.fileName } : null,
      after: { number, file: version.fileName, cdr: staged.cdr?.fileName ?? null, ai: staged.ai?.fileName ?? null, note: input.note },
    });
    return {
      printItemId: input.printItemId,
      versionId: staged.versionId,
      number,
      announce: { kit: input.kit, orgId: input.orgId, branchId: item.branchId ?? null, itemId: input.printItemId, title: item.title, first: number === 1 },
      thumb: { kit: input.kit, orgId: input.orgId, itemId: input.printItemId, versionId: staged.versionId, file: staged.print },
    };
  },
  versionAdded,
  {
    prepare: async ({ actor, input }) => {
      const { item } = await loadItem(null, input.kit, input.orgId, input.printItemId);
      await requireKeeper(actor, input.kit, input.orgId, item);
      const [print, cdr, ai] = await Promise.all([
        checkUpload(actor, input, input.print, 'PRINT', 'print'),
        input.cdr ? checkUpload(actor, input, input.cdr, 'CDR', 'cdr') : null,
        input.ai ? checkUpload(actor, input, input.ai, 'AI', 'ai') : null,
      ]);
      if (item.fill && !fillSized(print)) throw errors.invalid('This item takes the branch’s details: upload a PDF of 7 MB at most.', 'print');
      // Checked now for every PDF small enough, not when a branch first asks for a copy: a PDF that pdf-lib can't open
      // (or is locked) can't be filled, and the item may be set to take the branch's details later (items.ts `save`).
      const fillable = fillSized(print) && (await opensForFill(print));
      if (item.fill && !fillable) throw errors.invalid(NOT_FILLABLE, 'print');
      return { versionId: versionsCol(input.kit, input.orgId, input.printItemId).doc().id, print, cdr, ai, fillable };
    },
  },
);

/** After a version is kept: those who take the kit are told, then its preview is drawn (both safe to run again). */
async function versionAdded(r: VersionAdded, ctx: AfterContext<unknown>) {
  await announce(r.announce, ctx);
  await keepThumb(r.thumb);
}

const sourceSchema = z.strictObject({ ...itemRef, versionId: id, role: z.enum(SOURCE_ROLES), slotId: id });

/**
 * Adds a CorelDRAW or Illustrator file to a version that has none (the designer sends it after the PDF), by those who
 * keep the item. Not while archived.
 */
export const addSource = command<typeof sourceSchema, { versionId: string; role: string }, KitFile>(
  'printkit-addSource',
  sourceSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    const { ref, item } = await loadItem(tx, input.kit, input.orgId, input.printItemId);
    await requireKeeper(actor, input.kit, input.orgId, item, tx);
    const versionRef = versionsCol(input.kit, input.orgId, input.printItemId).doc(input.versionId);
    const v = await tx.get(versionRef);
    if (!v.exists) throw errors.notFound('Version');
    const field = input.role === 'CDR' ? 'cdr' : 'ai';
    const file = prepared!;
    const keep = await keepSlots(tx, [file], input.versionId);
    if (item.status !== 'ACTIVE') throw errors.conflict('PRINT_ITEM_ARCHIVED');
    if (v.get(field)) throw errors.invalid(`This version has its ${input.role === 'CDR' ? 'CorelDRAW' : 'Illustrator'} file already. Upload a new version to change it.`, 'slotId');
    keep();
    tx.update(versionRef, { [field]: file });
    if ((item as PrintItem).current?.versionId === input.versionId) tx.update(ref, { [`current.${field}`]: file, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), logOf(input.kit, input.orgId), {
      action: 'printkit.addSource',
      entityType: 'printItem',
      entityId: input.printItemId,
      branchId: item.branchId ?? null,
      before: null,
      after: { number: v.get('number') as number, [field]: file.fileName },
    });
    return { versionId: input.versionId, role: input.role };
  },
  null,
  {
    prepare: async ({ actor, input }) => {
      const { item } = await loadItem(null, input.kit, input.orgId, input.printItemId);
      await requireKeeper(actor, input.kit, input.orgId, item);
      return checkUpload(actor, input, input.slotId, input.role, 'slotId');
    },
  },
);
