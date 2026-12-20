import { StateMachine } from '../core/stateMachine.js';

export const ALBUM_STATUSES = ['DRAFT', 'PUBLISHED', 'ARCHIVED'] as const;
export type AlbumStatus = (typeof ALBUM_STATUSES)[number];

/**
 * An event photo album (albums/; docs/ALBUMS.md). Made as a draft at a branch, published to its members (or members of
 * chosen plans) once the photo consent check is passed, taken back to a draft to change it, and archived by the
 * monthly job once it is older than the organization keeps albums for: the full-size photos go, the small copies stay
 * for staff. Deleting an album removes it and its photos altogether (not a move).
 */
export const albumMachine = new StateMachine<AlbumStatus>({
  name: 'album',
  title: 'photo album',
  collection: 'orgs/{orgId}/albums',
  summary:
    "An event's photos at a branch. Staff add photos and tag members while it is a draft; publishing shows it to the branch's members " +
    'in the member app (all of them, or those on chosen plans), after a check of tagged members who said no to photos. Unpublishing ' +
    'takes it back to a draft. Albums older than the organization keeps them for are archived by a job: their full-size photos are ' +
    'deleted to save space, and members no longer see them.',
  states: { DRAFT: 'a draft (staff only)', PUBLISHED: 'published to members', ARCHIVED: 'archived (small copies only, staff only)' },
  initial: ['DRAFT'],
  transitions: [
    { from: 'DRAFT', to: 'PUBLISHED', note: 'Published to members, after the consent check.', permission: 'albums.publish', action: 'album.publish' },
    { from: 'PUBLISHED', to: 'DRAFT', note: 'Taken back from members (to change it, or for good).', permission: 'albums.publish', action: 'album.unpublish' },
    { from: 'DRAFT', to: 'ARCHIVED', note: 'Older than the organization keeps albums for (the albums job).', by: ['system'], action: 'album.archive' },
    { from: 'PUBLISHED', to: 'ARCHIVED', note: 'Older than the organization keeps albums for (the albums job).', by: ['system'], action: 'album.archive' },
  ],
});
