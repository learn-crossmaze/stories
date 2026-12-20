// Petty cash (docs/CASHBOOK.md §4): a float kept apart from the drawer for small spends. It is topped up from the
// drawer or with cash from head office, and each spend is entered with what it was for, who was paid and a photo or
// PDF of its receipt (or why there is none). It never goes below nothing; a spend entered wrongly is corrected with
// a new entry, like any other.
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { filePath } from '../core/files.js';
import { id, reason } from '../core/schemas.js';
import { saveFile } from '../core/storage.js';
import { discardFile, placeIsFree, readStored, readUpload, savedAs, storedFile, upload } from './files.js';
import { amount, doerOf, entriesCol, type NewEntry, openBook, readActiveBranch, type Receipt } from './model.js';

/** Tops the petty cash up: from the drawer (two entries, one in each book) or with cash brought from head office. */
export const topUp = command(
  'cash-topUpPetty',
  z.strictObject({ orgId: id, branchId: id, amountMinor: amount, from: z.enum(['DRAWER', 'OFFICE']), note: z.string().trim().max(300).default('') }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('cash.manage', input.orgId, input.branchId, tx);
    await readActiveBranch(tx, input.orgId, input.branchId);
    const book = await openBook(tx, input.orgId, input.branchId);
    const note = input.note || (input.from === 'DRAWER' ? 'Petty cash top-up from the drawer' : 'Petty cash top-up from head office');
    const entries: NewEntry[] = [
      ...(input.from === 'DRAWER' ? [{ book: 'DRAWER', kind: 'TO_PETTY', direction: 'OUT', amountMinor: input.amountMinor, note } as const] : []),
      { book: 'PETTY', kind: 'TOPUP', direction: 'IN', amountMinor: input.amountMinor, note, links: { from: input.from } },
    ];
    const posted = book.post(entries, doerOf(actor));
    const topUpEntry = posted[posted.length - 1];
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'cash.pettyTopUp',
      entityType: 'cashEntry',
      entityId: topUpEntry.entryId,
      branchId: input.branchId,
      after: { from: input.from, amountMinor: input.amountMinor, day: topUpEntry.day, pettyMinor: book.state.pettyMinor, drawerMinor: book.state.drawerMinor },
    });
    return { entryId: topUpEntry.entryId, day: topUpEntry.day, pettyMinor: book.state.pettyMinor, drawerMinor: book.state.drawerMinor };
  },
);

const spendSchema = z
  .strictObject({
    orgId: id,
    branchId: id,
    amountMinor: amount,
    paidTo: z.string().trim().min(2, 'Say who was paid.').max(80),
    reason,
    receipt: upload.nullable().default(null),
    noReceiptReason: z.string().trim().max(200).default(''),
  })
  .refine((s) => s.receipt || s.noReceiptReason.length >= 3, { message: 'Attach the receipt, or say why there is none.', path: ['noReceiptReason'] });

interface Staged {
  entryId: string;
  receipt: Receipt | null;
}

/**
 * Spends from the petty cash, with the receipt (a photo or PDF, kept private in Storage under the new entry) or a
 * reason why there is none. The receipt is stored before the transaction and removed if the spend is not entered.
 */
export const spend = command<typeof spendSchema, { entryId: string; number: number; day: string; pettyMinor: number }, Staged>(
  'cash-spendPetty',
  spendSchema,
  async ({ actor, input, requestId, prepared }, tx) => {
    await actor.require('cash.manage', input.orgId, input.branchId, tx);
    await readActiveBranch(tx, input.orgId, input.branchId);
    const book = await openBook(tx, input.orgId, input.branchId);
    const [posted] = book.post(
      [
        {
          id: prepared!.entryId,
          book: 'PETTY',
          kind: 'SPEND',
          direction: 'OUT',
          amountMinor: input.amountMinor,
          note: input.reason,
          paidTo: input.paidTo,
          receipt: prepared!.receipt,
          ...(prepared!.receipt ? {} : { noReceiptReason: input.noReceiptReason }),
        },
      ],
      doerOf(actor),
    );
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: 'cash.pettySpend',
      entityType: 'cashEntry',
      entityId: posted.entryId,
      branchId: input.branchId,
      reason: input.reason,
      after: { amountMinor: input.amountMinor, paidTo: input.paidTo, receipt: prepared!.receipt?.fileName ?? null, noReceiptReason: prepared!.receipt ? null : input.noReceiptReason, day: posted.day },
    });
    return { entryId: posted.entryId, number: posted.number, day: posted.day, pettyMinor: book.state.pettyMinor };
  },
  null,
  {
    prepare: async ({ actor, input }) => {
      await actor.require('cash.manage', input.orgId, input.branchId);
      const entryId = entriesCol(input.orgId).doc().id;
      if (!input.receipt) return { entryId, receipt: null };
      const file = readUpload(input.receipt);
      const path = filePath('cashReceipt', { orgId: input.orgId, entryId, file: `receipt.${file.ext}` });
      await placeIsFree(path);
      const saved = await saveFile(path, file.bytes, savedAs(file));
      return { entryId, receipt: storedFile(saved, input.receipt, file) };
    },
    discard: (staged) => discardFile(staged.receipt),
  },
);

/** A spend's receipt (base64), for someone who sees the branch's cash book. */
export const receipt = query('cash-receipt', z.strictObject({ orgId: id, entryId: id }), async ({ actor, input }) => {
  const entry = await entriesCol(input.orgId).doc(input.entryId).get();
  if (!entry.exists) throw errors.notFound('Cash book entry');
  await actor.require('cash.view', input.orgId, entry.get('branchId') as string);
  const stored = entry.get('receipt') as Receipt | null;
  if (!stored) throw errors.notFound('Receipt');
  actor.assertDecided();
  return readStored(stored);
});
