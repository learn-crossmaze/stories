// The Training hub's progress (docs/HELP.md, functions/src/training): the hash each slide had when the person saw it,
// per deck. Progress is worked out here against the decks as they are now (help/decks.ts `progressOf`).
import { call, command } from './api';

/** Slide id → the hash it had when seen, per deck key. */
export type DeckMarks = Record<string, Record<string, string>>;

export interface MyTraining {
  decks: DeckMarks;
  updatedAt: string | null;
}

export interface TeamMember {
  uid: string;
  name: string;
  roles: string[];
  perms: string[];
  allBranches: boolean;
  decks: DeckMarks;
  updatedAt: string | null;
}

export const myTraining = (orgId: string) => call<MyTraining>('training-mine', { orgId });

/** Marks slides seen (only what changed is written). */
export const markSeen = (orgId: string, deck: string, slides: { id: string; hash: string }[]) =>
  command<{ deck: string; marked: number; slides: Record<string, string> }>('training-seen', { orgId, deck, slides });

/** A branch's staff and their progress (`branchId: null`: those with every branch), for those who see its staff. */
export const teamTraining = (orgId: string, branchId: string | null) => call<{ branchId: string | null; people: TeamMember[] }>('training-team', { orgId, branchId });
