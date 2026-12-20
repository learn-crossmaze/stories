// The Training hub's progress (docs/HELP.md): which slides of which decks each person has seen. The decks are built
// in the web app from the Help guides, so the server does not know them: it keeps, per person, the hash each slide
// had when they saw it, and the console works out progress against the decks as they are now (a slide whose words
// changed has another hash, so it counts as not seen again). A backend deployed before or after a web release keeps
// working, because nothing here depends on what the guides say.
//
// One document per person and organization, `orgs/{o}/trainingProgress/{uid}`. Clients have no access to it
// (firestore.rules denies what it doesn't name): it is read and written through the actions below. Marking slides
// seen is not audited (docs/DECISIONS.md D38): it is a person's own record of what they read, written many times a
// session, and changes nothing anyone else relies on, like putting off the daily summary.
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';

import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { db } from '../core/firebase.js';
import { ALL_BRANCHES, coversBranch, type Membership, permissionsOf } from '../core/rbac.js';
import { id } from '../core/schemas.js';

/** A deck's key: the guide's file name. */
export const deckKey = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'must be a deck of the Training hub');
/** A slide's id within its deck (help/decks.ts): intro, task:<heading>:<part>, flow:<title>, tips:<part>. */
export const slideId = z.string().regex(/^[a-z0-9:~-]{1,80}$/, 'must be a slide of the deck');
/** The hash of what a slide said when it was seen. */
export const slideHash = z.string().regex(/^[0-9a-z]{1,16}$/, 'must be a slide hash');

/** At most this many slides marked in one call (a deck is a few dozen). */
export const MOST_PER_CALL = 100;
/** At most this many decks a person keeps progress in (there is one per Help guide). */
export const MOST_DECKS = 60;
/**
 * At most this many slides kept per deck. Slides whose heading changed leave their old ids behind; a deck that would
 * pass this keeps only the marks of the call that passed it, which the person can earn back by looking again.
 */
export const MOST_SLIDES = 200;

type Marks = Record<string, string>;
type DeckMarks = Record<string, Marks>;

const progressRef = (orgId: string, uid: string) => db.doc(`orgs/${orgId}/trainingProgress/${uid}`);

const iso = (v: unknown) => (v instanceof Timestamp ? v.toDate().toISOString() : null);
const decksOf = (data: FirebaseFirestore.DocumentData | undefined): DeckMarks => (data?.decks as DeckMarks | undefined) ?? {};

/** The caller's own progress: every deck's slides they have seen, with the hash each had then. */
export const mine = query('training-mine', z.strictObject({ orgId: id }), async ({ actor, input }) => {
  await actor.requireMember(input.orgId);
  const snap = await progressRef(input.orgId, actor.uid).get();
  return { decks: decksOf(snap.data()), updatedAt: iso(snap.get('updatedAt')) };
});

const seenInput = z.strictObject({
  orgId: id,
  deck: deckKey,
  slides: z
    .array(z.strictObject({ id: slideId, hash: slideHash }))
    .min(1)
    .max(MOST_PER_CALL),
});

/**
 * Slides the caller has just seen. Merged into what they had seen before (a slide seen again with new words takes
 * the new hash); a call that changes nothing writes nothing. Only the caller's own record: its id is their uid.
 */
export const seen = command('training-seen', seenInput, async ({ actor, input }, tx) => {
  await actor.requireMember(input.orgId, tx);
  const ref = progressRef(input.orgId, actor.uid);
  const snap = await tx.get(ref);
  const decks = decksOf(snap.data());
  const before = decks[input.deck] ?? {};
  if (!decks[input.deck] && Object.keys(decks).length >= MOST_DECKS) {
    throw errors.invalid(`Training progress is kept for at most ${MOST_DECKS} decks.`, 'deck');
  }
  const fresh: Marks = Object.fromEntries(input.slides.map((s) => [s.id, s.hash]));
  const changed = Object.entries(fresh).some(([slide, hash]) => before[slide] !== hash);
  if (!changed) return { deck: input.deck, marked: 0, slides: before };
  const merged = { ...before, ...fresh };
  const kept = Object.keys(merged).length > MOST_SLIDES ? fresh : merged;
  // The deck's map is written whole, so slide ids are never read as field paths (they hold ":" and "~"); the whole
  // document is replaced, so when it was first written is carried over from what was read.
  tx.set(
    ref,
    {
      uid: actor.uid,
      orgId: input.orgId,
      decks: { ...decks, [input.deck]: kept },
      updatedAt: FieldValue.serverTimestamp(),
      createdAt: (snap.get('createdAt') as Timestamp | undefined) ?? FieldValue.serverTimestamp(),
    },
    { merge: false },
  );
  return { deck: input.deck, marked: Object.entries(fresh).filter(([slide, hash]) => before[slide] !== hash).length, slides: kept };
});

/** One person on a manager's list, with what they have seen. */
export interface TeamMember {
  uid: string;
  name: string;
  roles: string[];
  /** What they may do (with roles of the organization's own, the console matches decks by the pages they may open). */
  perms: string[];
  allBranches: boolean;
  decks: DeckMarks;
  updatedAt: string | null;
}

/**
 * The staff at one branch and how far each is through the Training hub, for those who see their branch's staff
 * (`staff.view` there). `branchId: null` lists those with access to every branch (head office), for someone with
 * staff.view across every branch. The caller is not listed.
 */
export const team = query('training-team', z.strictObject({ orgId: id, branchId: id.nullable() }), async ({ actor, input }) => {
  await actor.require('staff.view', input.orgId, input.branchId ?? ALL_BRANCHES);
  const snaps = await db.collectionGroup('memberships').where('orgId', '==', input.orgId).where('status', '==', 'ACTIVE').limit(1000).get();
  const people = snaps.docs
    .map((d) => d.data() as Membership)
    .filter((m) => m.uid !== actor.uid)
    .filter((m) => {
      const all = m.branchIds.includes(ALL_BRANCHES);
      return input.branchId === null ? all : !all && coversBranch(m.branchIds, input.branchId);
    });
  const progress = people.length ? await db.getAll(...people.map((m) => progressRef(input.orgId, m.uid))) : [];
  const list: TeamMember[] = people.map((m, i) => ({
    uid: m.uid,
    name: m.displayName || m.email || m.uid,
    roles: [...(m.roles ?? [])],
    perms: [...permissionsOf(m)].sort(),
    allBranches: m.branchIds.includes(ALL_BRANCHES),
    decks: decksOf(progress[i]?.data()),
    updatedAt: iso(progress[i]?.get('updatedAt')),
  }));
  return { branchId: input.branchId, people: list.sort((a, b) => a.name.localeCompare(b.name)) };
});
