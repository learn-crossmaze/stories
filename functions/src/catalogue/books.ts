import { type DocumentSnapshot, FieldPath, FieldValue, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { bookPattern, existingCodes, reserveCodes } from '../core/numbering.js';
import { inOrder } from '../core/reads.js';
import { RetryLater } from '../core/retry.js';
import { id, name, reason } from '../core/schemas.js';
import { bucket } from './covers.js';
import { normalizeIsbn } from './isbn.js';
import { AGE_GROUPS, GENRES, LANGUAGES, money, READING_LEVELS } from './model.js';
import { normalizeText, searchTokens } from './search.js';

type RefKind = 'authors' | 'publishers' | 'categories';
const LABEL: Record<RefKind, string> = { authors: 'Author', publishers: 'Publisher', categories: 'Category' };

// ------------------------------------------------------------------ reference data

function refCommands(kind: RefKind) {
  const create = command(`${kind}-create`, z.strictObject({ name }), async ({ actor, input, requestId }, tx) => {
    // Adding a book may need a new author or publisher, so book creators can add them (renaming and archiving stay with editors).
    await actor.requireCatalog('books.create', tx);
    const normalized = normalizeText(input.name);
    const dup = await tx.get(db.collection(kind).where('nameNormalized', '==', normalized).where('status', '==', 'ACTIVE').limit(1));
    if (!dup.empty) throw errors.conflict('DUPLICATE_NAME', `${LABEL[kind]} "${input.name}" already exists.`);
    const ref = db.collection(kind).doc();
    const doc = { name: input.name, nameNormalized: normalized, searchTokens: searchTokens(input.name), status: 'ACTIVE' };
    tx.create(ref, { ...doc, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
      action: `${kind}.create`,
      entityType: kind,
      entityId: ref.id,
      after: { name: input.name },
    });
    return { id: ref.id };
  });

  const rename = command(
    `${kind}-rename`,
    z.strictObject({ id, name }),
    async ({ actor, input, requestId }, tx) => {
      await actor.requireCatalog('books.edit', tx);
      const ref = db.doc(`${kind}/${input.id}`);
      const snap = await tx.get(ref);
      if (!snap.exists) throw errors.notFound(LABEL[kind]);
      tx.update(ref, { name: input.name, nameNormalized: normalizeText(input.name), searchTokens: searchTokens(input.name), updatedAt: FieldValue.serverTimestamp() });
      recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
        action: `${kind}.rename`,
        entityType: kind,
        entityId: input.id,
        before: { name: snap.get('name') },
        after: { name: input.name },
      });
      return { id: input.id };
    },
    // Denormalized names on books are refreshed after commit (display + search only); the caller doesn't wait for a
    // refresh that failed, the after-step sweep runs it again.
    async ({ id: refId }) => refreshBooksReferencing(kind, refId),
  );

  const archive = command(`${kind}-archive`, z.strictObject({ id, reason }), async ({ actor, input, requestId }, tx) => {
    await actor.requireCatalog('books.edit', tx);
    const ref = db.doc(`${kind}/${input.id}`);
    const snap = await tx.get(ref);
    if (!snap.exists) throw errors.notFound(LABEL[kind]);
    tx.update(ref, { status: 'ARCHIVED', updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
      action: `${kind}.archive`,
      entityType: kind,
      entityId: input.id,
      reason: input.reason,
    });
    return { id: input.id };
  });
  return { create, rename, archive };
}

export const authors = refCommands('authors');
export const publishers = refCommands('publishers');
export const categories = refCommands('categories');

// ------------------------------------------------------------------ books

const bookFields = {
  title: z.string().trim().min(1).max(200),
  subtitle: z.string().trim().max(200).default(''),
  isbn: z.string().trim().max(20).default(''),
  authorIds: z.array(id).min(1, 'needs at least one author').max(5),
  publisherId: id.nullable().default(null),
  categoryIds: z.array(id).max(5).default([]),
  language: z.enum(LANGUAGES),
  genres: z.array(z.enum(GENRES)).min(1, 'needs at least one genre').max(3),
  ageGroup: z.enum(AGE_GROUPS),
  minAge: z.number().int().min(0).max(18).nullable().default(null),
  readingLevel: z.enum(READING_LEVELS),
  contentTags: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
  synopsis: z.string().trim().max(2000).default(''),
  edition: z.string().trim().max(60).default(''),
  publicationYear: z
    .number()
    .int()
    .min(1450)
    .max(new Date().getFullYear() + 1)
    .nullable()
    .default(null),
  keywords: z.array(z.string().trim().min(1).max(40)).max(15).default([]),
  replacementPriceMinor: money.default(0),
};
const bookSchema = z.strictObject(bookFields);
type BookInput = z.infer<typeof bookSchema>;

/** Reads (inside the transaction) and checks every referenced author/publisher/category. */
async function resolveRefs(tx: Transaction, input: Pick<BookInput, 'authorIds' | 'publisherId' | 'categoryIds'>) {
  const load = async (kind: RefKind, ids: string[]) => {
    const snaps = await Promise.all(ids.map((i) => tx.get(db.doc(`${kind}/${i}`))));
    const missing = snaps.find((s) => !s.exists || s.get('status') !== 'ACTIVE');
    if (missing) throw errors.invalid(`${LABEL[kind]} ${missing.id} doesn't exist or is archived.`);
    return snaps.map((s) => s.get('name') as string);
  };
  const [authorNames, publisherNames, categoryNames] = await Promise.all([
    load('authors', [...new Set(input.authorIds)]),
    load('publishers', input.publisherId ? [input.publisherId] : []),
    load('categories', [...new Set(input.categoryIds)]),
  ]);
  return { authorNames, publisherName: (publisherNames[0] ?? null) as string | null, categoryNames };
}

type NamedKind = 'authors' | 'publishers';
interface NamedRef {
  id: string;
  name: string;
  isNew: boolean;
}

/**
 * Authors or publishers given by name (a read, inside the transaction): the
 * active one with the same normalized name, as `${kind}-create` checks, or a
 * new id for `writeNewRefs` to create. Keyed by normalized name, in the order
 * first seen; a name spelt two ways is looked up once and keeps its first spelling.
 */
async function resolveByName(tx: Transaction, kind: NamedKind, names: Iterable<string>): Promise<Map<string, NamedRef>> {
  const wanted = new Map<string, string>();
  for (const n of names) if (!wanted.has(normalizeText(n))) wanted.set(normalizeText(n), n);
  const found = await Promise.all(
    [...wanted.keys()].map(async (key) => {
      const hit = await tx.get(db.collection(kind).where('nameNormalized', '==', key).where('status', '==', 'ACTIVE').limit(1));
      return [key, hit.empty ? null : hit.docs[0]] as const;
    }),
  );
  const refs = new Map<string, NamedRef>();
  for (const [key, doc] of found) {
    refs.set(key, doc ? { id: doc.id, name: doc.get('name') as string, isNew: false } : { id: db.collection(kind).doc().id, name: wanted.get(key)!, isNew: true });
  }
  return refs;
}

/** Creates the authors or publishers `resolveByName` did not find (the same document `${kind}-create` writes). */
function writeNewRefs(tx: Transaction, kind: NamedKind, refs: Iterable<NamedRef>) {
  const now = FieldValue.serverTimestamp();
  for (const r of refs) {
    if (!r.isNew) continue;
    tx.create(db.doc(`${kind}/${r.id}`), { name: r.name, nameNormalized: normalizeText(r.name), searchTokens: searchTokens(r.name), status: 'ACTIVE', createdAt: now, updatedAt: now });
  }
}

function derived(input: BookInput, code: string, isbn13: string | null, names: Awaited<ReturnType<typeof resolveRefs>>) {
  return {
    ...input,
    authorIds: [...new Set(input.authorIds)],
    categoryIds: [...new Set(input.categoryIds)],
    isbn: isbn13,
    authorNames: names.authorNames,
    publisherName: names.publisherName,
    categoryNames: names.categoryNames,
    titleNormalized: normalizeText(input.title),
    searchTokens: bookTokens(input, names.authorNames, isbn13, code),
  };
}

/** A title's search tokens: title, subtitle, author names, ISBN, code and keywords. */
const bookTokens = (b: Pick<BookInput, 'title' | 'subtitle' | 'keywords'>, authorNames: string[], isbn13: string | null, code: string) =>
  searchTokens(b.title, b.subtitle, ...authorNames, isbn13, code, ...(b.keywords ?? []));

function canonicalIsbn(raw: string): string | null {
  if (!raw) return null;
  const isbn = normalizeIsbn(raw);
  if (!isbn) throw errors.invalid('That ISBN is not valid. Check the digits (ISBN-10 or ISBN-13).');
  return isbn;
}

/**
 * books-create takes authors and the publisher by id, by name, or both: names
 * (`newAuthors`, `newPublisher`) are matched to the active author or publisher
 * of that name, or added in the same transaction, so the New book form needs
 * no command of its own for them. Not called authorNames/publisherName: those
 * are the stored copies of the names on the book.
 */
const createSchema = z.strictObject({
  ...bookFields,
  authorIds: z.array(id).max(5).default([]),
  newAuthors: z.array(z.string().trim().min(1).max(100)).max(5).default([]),
  newPublisher: z.string().trim().max(100).nullable().default(null),
});

/** Adds a title to the shared catalogue. ISBNs are unique (isbnIndex); codes follow the catalogue pattern (default BOOK-000001). */
export const create = command('books-create', createSchema, async ({ actor, input: { newAuthors, newPublisher, ...input }, requestId }, tx) => {
  await actor.requireCatalog('books.create', tx);
  // A name of punctuation only normalizes to nothing: it names nobody.
  const authorsNamed = newAuthors.filter((n) => normalizeText(n));
  const publisherNamed = newPublisher && normalizeText(newPublisher) ? newPublisher : null;
  if (!input.authorIds.length && !authorsNamed.length) throw errors.invalid('Please check authorIds: needs at least one author.');
  if (input.publisherId && publisherNamed) throw errors.invalid('Choose a publisher from the list or name a new one, not both.');
  const isbn = canonicalIsbn(input.isbn);
  const isbnRef = isbn ? db.doc(`isbnIndex/${isbn}`) : null;
  // Read together; refused for the first reason listed, as when these ran one after another.
  const [, listed, authorsByName, publishersByName, pattern] = await inOrder([
    isbnRef
      ? tx.get(isbnRef).then((known) => {
          if (known.exists) throw errors.conflict('DUPLICATE_ISBN', 'A book with this ISBN is already in the catalogue.');
        })
      : null,
    resolveRefs(tx, input),
    resolveByName(tx, 'authors', authorsNamed),
    resolveByName(tx, 'publishers', publisherNamed ? [publisherNamed] : []),
    bookPattern(tx),
  ]);
  // Authors chosen by id first, then the named ones; a name that is one of the chosen authors counts once.
  const authors = new Map([...new Set(input.authorIds)].map((authorId, i) => [authorId, listed.authorNames[i]]));
  for (const a of authorsByName.values()) if (!authors.has(a.id)) authors.set(a.id, a.name);
  if (authors.size > 5) throw errors.invalid('Please check authorIds: a book can have at most 5 authors.');
  const [publisher] = publishersByName.values();
  const fields: BookInput = { ...input, authorIds: [...authors.keys()], publisherId: input.publisherId ?? publisher?.id ?? null };
  const names = { authorNames: [...authors.values()], publisherName: listed.publisherName ?? publisher?.name ?? null, categoryNames: listed.categoryNames };
  const counter = await reserveCodes(tx, {
    kind: 'book',
    pattern,
    values: {},
    base: 'counters',
    taken: (c) => existingCodes(tx, 'books', c),
  });
  const [code] = counter.codes;
  const ref = db.collection('books').doc();
  const book = { ...derived(fields, code, isbn, names), code, number: counter.number, status: 'ACTIVE' };
  const added = [...authorsByName.values(), ...publishersByName.values()].filter((r) => r.isNew).map((r) => r.name);

  writeNewRefs(tx, 'authors', authorsByName.values());
  writeNewRefs(tx, 'publishers', publishersByName.values());
  counter.commit();
  if (isbnRef) tx.create(isbnRef, { bookId: ref.id });
  tx.create(ref, { ...book, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  // The authors and publisher added here get no audit entry of their own, so they are named in this one.
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
    action: 'book.create',
    entityType: 'book',
    entityId: ref.id,
    after: { code, title: input.title, isbn, newAuthorsAndPublishers: added },
  });
  return { bookId: ref.id, code };
});

const BULK_MAX = 25;

const bulkItem = z.strictObject({
  isbn: z.string().trim().min(10).max(20),
  title: z.string().trim().min(1).max(200),
  subtitle: z.string().trim().max(200).default(''),
  /** Names, reused when an author or publisher with the same name exists, otherwise added. */
  authors: z.array(z.string().trim().min(1).max(100)).min(1, 'needs at least one author').max(5),
  publisher: z.string().trim().max(100).nullable().default(null),
  language: z.enum(LANGUAGES),
  genres: z.array(z.enum(GENRES)).min(1, 'needs at least one genre').max(3),
  ageGroup: z.enum(AGE_GROUPS),
  readingLevel: z.enum(READING_LEVELS),
  publicationYear: z
    .number()
    .int()
    .min(1450)
    .max(new Date().getFullYear() + 1)
    .nullable()
    .default(null),
  synopsis: z.string().trim().max(2000).default(''),
  keywords: z.array(z.string().trim().min(1).max(40)).max(15).default([]),
});

export type BulkBook = z.infer<typeof bulkItem>;
export const bulkBookSchema = bulkItem;

/**
 * Plans adding titles by ISBN (reads first: ISBNs already in the catalogue,
 * authors and publishers by name, the next book codes), with a `write()` for
 * the write phase. Used by "Add by ISBN" (books-bulkCreate) and by receiving
 * stock (copies-receive), which adds copies of the new titles in the same
 * transaction. ISBNs already in the catalogue are returned as `existing`.
 */
export async function planNewBooks(tx: Transaction, input: BulkBook[]) {
  const items = input.map((item) => {
    const isbn = normalizeIsbn(item.isbn);
    if (!isbn) throw errors.invalid(`${item.isbn} is not a valid ISBN.`);
    return { ...item, isbn };
  });
  const isbns = items.map((i) => i.isbn);
  const repeated = isbns.find((isbn, i) => isbns.indexOf(isbn) !== i);
  if (repeated) throw errors.invalid(`ISBN ${repeated} is listed twice.`);

  const known = await Promise.all(isbns.map((isbn) => tx.get(db.doc(`isbnIndex/${isbn}`))));
  const fresh = items.filter((_, i) => !known[i].exists);
  const existing = items.flatMap((it, i) => (known[i].exists ? [{ isbn: it.isbn, title: it.title, bookId: known[i].get('bookId') as string }] : []));
  const [authorIds, publisherIds, pattern] = await Promise.all([
    resolveByName(
      tx,
      'authors',
      fresh.flatMap((it) => it.authors),
    ),
    resolveByName(
      tx,
      'publishers',
      fresh.flatMap((it) => (it.publisher ? [it.publisher] : [])),
    ),
    fresh.length ? bookPattern(tx) : null,
  ]);
  const counter = pattern === null ? null : await reserveCodes(tx, { kind: 'book', pattern, values: {}, base: 'counters', count: fresh.length, taken: (c) => existingCodes(tx, 'books', c) });
  const created = fresh.map((it, i) => ({ isbn: it.isbn, bookId: db.collection('books').doc().id, code: counter!.codes[i], number: counter!.number + i, title: it.title }));
  const newRefs = [...authorIds.values(), ...publisherIds.values()].filter((r) => r.isNew).map((r) => r.name);
  /** The title each input ends up as (new or already in the catalogue), in input order. */
  const bookIds = items.map((it) => (created.find((c) => c.isbn === it.isbn) ?? existing.find((e) => e.isbn === it.isbn))!.bookId);

  function write() {
    const now = FieldValue.serverTimestamp();
    writeNewRefs(tx, 'authors', authorIds.values());
    writeNewRefs(tx, 'publishers', publisherIds.values());
    counter?.commit();
    fresh.forEach((it, i) => {
      const { bookId, code, number } = created[i];
      const authors = [...new Map(it.authors.map((n) => [authorIds.get(normalizeText(n))!.id, authorIds.get(normalizeText(n))!])).values()];
      const publisher = it.publisher ? publisherIds.get(normalizeText(it.publisher))! : null;
      const fields: BookInput = {
        title: it.title,
        subtitle: it.subtitle,
        isbn: it.isbn,
        authorIds: authors.map((a) => a.id),
        publisherId: publisher?.id ?? null,
        categoryIds: [],
        language: it.language,
        genres: [...new Set(it.genres)],
        ageGroup: it.ageGroup,
        minAge: null,
        readingLevel: it.readingLevel,
        contentTags: [],
        synopsis: it.synopsis,
        edition: '',
        publicationYear: it.publicationYear,
        keywords: it.keywords,
        replacementPriceMinor: 0,
      };
      const names = { authorNames: authors.map((a) => a.name), publisherName: publisher?.name ?? null, categoryNames: [] };
      tx.create(db.doc(`isbnIndex/${it.isbn}`), { bookId });
      tx.create(db.doc(`books/${bookId}`), { ...derived(fields, code, it.isbn, names), code, number, status: 'ACTIVE', createdAt: now, updatedAt: now });
    });
  }
  /** Documents `write()` writes: new authors/publishers, the code counter, and each new title with its ISBN index entry. */
  const writes = newRefs.length + (counter ? 1 : 0) + created.length * 2;
  return { created, existing, bookIds, newRefs, writes, write };
}

/**
 * Adds several titles by ISBN at once (the "Add by ISBN" page), in one
 * transaction. Titles whose ISBN is already in the catalogue are skipped and
 * reported; authors and publishers are matched by name or added.
 */
export const bulkCreate = command(
  'books-bulkCreate',
  z.strictObject({ items: z.array(bulkItem).min(1).max(BULK_MAX, `add at most ${BULK_MAX} books at a time`) }),
  async ({ actor, input, requestId }, tx) => {
    await actor.requireCatalog('books.create', tx);
    const plan = await planNewBooks(tx, input.items);
    plan.write();
    const created = plan.created.map(({ isbn, bookId, code, title }) => ({ isbn, bookId, code, title }));
    const skipped = plan.existing.map((e) => ({ isbn: e.isbn, title: e.title, reason: 'Already in the catalogue.' }));
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
      action: 'book.bulkCreate',
      entityType: 'book',
      entityId: created[0]?.bookId ?? 'none',
      after: { books: created.map((c) => `${c.code} ${c.isbn}`), skipped: skipped.map((s) => s.isbn), newAuthorsAndPublishers: plan.newRefs },
    });
    return { created, skipped };
  },
);

export const update = command('books-update', z.strictObject({ bookId: id, ...bookFields }), async ({ actor, input, requestId }, tx) => {
  await actor.requireCatalog('books.edit', tx);
  const { bookId, ...fields } = input;
  const ref = db.doc(`books/${bookId}`);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Book');
  const isbn = canonicalIsbn(fields.isbn);
  const oldIsbn = snap.get('isbn') as string | null;
  const newIsbnRef = isbn && isbn !== oldIsbn ? db.doc(`isbnIndex/${isbn}`) : null;
  if (newIsbnRef && (await tx.get(newIsbnRef)).exists) {
    throw errors.conflict('DUPLICATE_ISBN', 'A book with this ISBN is already in the catalogue.');
  }
  const names = await resolveRefs(tx, fields);
  const code = snap.get('code') as string;
  const book = derived(fields, code, isbn, names);

  if (oldIsbn && oldIsbn !== isbn) tx.delete(db.doc(`isbnIndex/${oldIsbn}`));
  if (newIsbnRef) tx.create(newIsbnRef, { bookId });
  tx.update(ref, { ...book, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
    action: 'book.update',
    entityType: 'book',
    entityId: bookId,
    before: { title: snap.get('title'), isbn: oldIsbn },
    after: { title: fields.title, isbn },
  });
  return { bookId };
});

/** Hides a title from new acquisitions and discovery. Existing copies and history remain. */
export const archive = command('books-archive', z.strictObject({ bookId: id, reason }), async ({ actor, input, requestId }, tx) => {
  await actor.requireCatalog('books.edit', tx);
  const ref = db.doc(`books/${input.bookId}`);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Book');
  tx.update(ref, { status: 'ARCHIVED', updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
    action: 'book.archive',
    entityType: 'book',
    entityId: input.bookId,
    reason: input.reason,
  });
  return { bookId: input.bookId };
});

/** Brings an archived title back into the catalogue. */
export const restore = command('books-restore', z.strictObject({ bookId: id }), async ({ actor, input, requestId }, tx) => {
  await actor.requireCatalog('books.edit', tx);
  const ref = db.doc(`books/${input.bookId}`);
  const snap = await tx.get(ref);
  if (!snap.exists) throw errors.notFound('Book');
  if (snap.get('status') !== 'ARCHIVED') throw errors.conflict('BOOK_NOT_ARCHIVED', 'Only an archived title can be restored.');
  tx.update(ref, { status: 'ACTIVE', updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
    action: 'book.restore',
    entityType: 'book',
    entityId: input.bookId,
    before: { status: 'ARCHIVED' },
    after: { status: 'ACTIVE' },
  });
  return { bookId: input.bookId };
});

const USAGE_LIMIT = 500;
type Tally = { total: number; byStatus: Record<string, number> };
export interface BookUsage {
  copies: Tally;
  reservations: Tally;
}

/**
 * Everything in any library that still points at a title: copies in every
 * status (retired and lost ones too) and reservations in every status, across
 * all branches and organizations (the catalogue is shared). Counts stop at USAGE_LIMIT.
 */
async function bookUsage(bookId: string, get: (q: FirebaseFirestore.Query) => Promise<FirebaseFirestore.QuerySnapshot>): Promise<BookUsage> {
  const tally = (s: FirebaseFirestore.QuerySnapshot): Tally => {
    const byStatus: Record<string, number> = {};
    for (const d of s.docs) byStatus[d.get('status')] = (byStatus[d.get('status')] ?? 0) + 1;
    return { total: s.size, byStatus };
  };
  const [copies, reservations] = await Promise.all([
    get(db.collectionGroup('copies').where('bookId', '==', bookId).select('status').limit(USAGE_LIMIT)),
    get(db.collectionGroup('reservations').where('bookId', '==', bookId).select('status').limit(USAGE_LIMIT)),
  ]);
  return { copies: tally(copies), reservations: tally(reservations) };
}

/** "2 copies (1 retired, 1 lost) and 1 reservation (1 collected)". */
function describeUsage(u: BookUsage): string {
  const words: Record<string, string> = { UNDER_INSPECTION: 'under inspection', IN_TRANSIT: 'in transit', FULFILLED: 'collected', ALLOCATED: 'on hold' };
  const part = (t: Tally, one: string, many: string) => {
    if (!t.total) return null;
    const detail = Object.entries(t.byStatus)
      .map(([s, n]) => `${n} ${words[s] ?? s.toLowerCase()}`)
      .join(', ');
    return `${t.total} ${t.total === 1 ? one : many} (${detail})`;
  };
  return [part(u.copies, 'copy', 'copies'), part(u.reservations, 'reservation', 'reservations')].filter(Boolean).join(' and ');
}

/** What still refers to a title (for the book page before offering "Delete permanently"). */
export const usage = query('books-usage', z.strictObject({ bookId: id }), async ({ actor, input }) => {
  await actor.requireCatalog('books.edit');
  const u = await bookUsage(input.bookId, (q) => q.get());
  return { ...u, summary: u.copies.total || u.reservations.total ? describeUsage(u) : null };
});

/**
 * Permanently deletes an archived title that no organization ever stocked or
 * reserved (history must stay intact, so a title with copies or reservations
 * can only stay archived). Frees its ISBN; the cover file is removed after commit.
 */
export const remove = command(
  'books-delete',
  z.strictObject({ bookId: id, reason }),
  async ({ actor, input, requestId }, tx) => {
    await actor.requireCatalog('books.delete', tx);
    const ref = db.doc(`books/${input.bookId}`);
    const snap = await tx.get(ref);
    if (!snap.exists) throw errors.notFound('Book');
    if (snap.get('status') !== 'ARCHIVED') throw errors.conflict('BOOK_NOT_ARCHIVED', 'Archive the title before deleting it.');
    const found = await bookUsage(input.bookId, (q) => tx.get(q));
    if (found.copies.total || found.reservations.total) {
      throw errors.conflict('BOOK_IN_USE', `${describeUsage(found)} still refer to this title, so it stays archived to keep their history.`);
    }
    const isbn = snap.get('isbn') as string | null;
    if (isbn) tx.delete(db.doc(`isbnIndex/${isbn}`));
    tx.delete(ref);
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
      action: 'book.delete',
      entityType: 'book',
      entityId: input.bookId,
      reason: input.reason,
      before: { code: snap.get('code'), title: snap.get('title'), isbn },
    });
    return { bookId: input.bookId, coverPath: (snap.get('coverPath') as string | undefined) ?? null };
  },
  async ({ coverPath }) => {
    // A failed delete must not fail the call (an orphaned image is harmless meanwhile): the after-step sweep tries again.
    if (!coverPath) return;
    try {
      await bucket().file(coverPath).delete({ ignoreNotFound: true });
    } catch (e) {
      throw new RetryLater(`Could not delete the cover ${coverPath}: ${e instanceof Error ? e.message : String(e)}`);
    }
  },
);

/** Books per page (and per write batch) when names are refreshed after a rename. */
export const REFRESH_PAGE = 400;

/**
 * Refreshes denormalized author/publisher/category names and search tokens
 * on every book that refers to a renamed reference (after the rename
 * commits). These are display and search copies, so no transaction is
 * needed: books are read a page at a time and written in batches of up to
 * REFRESH_PAGE, each write conditional on the book not having changed since
 * it was read (an edit in between already computed fresh names; such a page
 * is redone book by book). Safe to run again (it writes the names as they
 * are then). A failure is logged and thrown as `RetryLater`: the rename has
 * committed, and the after-step sweep runs the refresh again.
 */
async function refreshBooksReferencing(kind: RefKind, refId: string) {
  const field = kind === 'authors' ? 'authorIds' : kind === 'categories' ? 'categoryIds' : 'publisherId';
  const base = (kind === 'publishers' ? db.collection('books').where(field, '==', refId) : db.collection('books').where(field, 'array-contains', refId)).orderBy(FieldPath.documentId());
  const known = new Map<string, string>();
  const namesOf = async (k: RefKind, ids: string[]) => {
    const missing = [...new Set(ids)].filter((i) => !known.has(`${k}/${i}`));
    if (missing.length) for (const s of await db.getAll(...missing.map((i) => db.doc(`${k}/${i}`)))) known.set(`${k}/${s.id}`, (s.get('name') as string | undefined) ?? '');
    return ids.map((i) => known.get(`${k}/${i}`) ?? '');
  };
  const fieldsFor = async (doc: DocumentSnapshot) => {
    const b = doc.data() as BookInput & { code: string; isbn: string | null };
    const authorNames = await namesOf('authors', b.authorIds ?? []);
    const [publisherName] = b.publisherId ? await namesOf('publishers', [b.publisherId]) : [null];
    const categoryNames = await namesOf('categories', b.categoryIds ?? []);
    return { authorNames, publisherName, categoryNames, searchTokens: bookTokens(b, authorNames, b.isbn ?? null, b.code) };
  };

  let last: DocumentSnapshot | undefined;
  let refreshed = 0;
  try {
    for (;;) {
      const page = await (last ? base.startAfter(last) : base).limit(REFRESH_PAGE).get();
      if (page.empty) break;
      const batch = db.batch();
      for (const doc of page.docs) batch.update(doc.ref, await fieldsFor(doc), { lastUpdateTime: doc.updateTime });
      try {
        await batch.commit();
      } catch {
        // Some book changed after it was read: redo this page one book at a time, from fresh reads.
        for (const doc of page.docs) {
          const fresh = await doc.ref.get();
          if (fresh.exists) await fresh.ref.update(await fieldsFor(fresh), { lastUpdateTime: fresh.updateTime }).catch(() => undefined);
        }
      }
      refreshed += page.size;
      if (page.size < REFRESH_PAGE) break;
      last = page.docs[page.docs.length - 1];
    }
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    logger.error(`${kind}-rename: refreshing names on books failed`, { kind, refId, refreshed, error });
    throw new RetryLater(`Refreshing the ${LABEL[kind].toLowerCase()} name on books failed: ${error}`);
  }
}
