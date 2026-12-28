// Event photo albums (docs/ALBUMS.md): a branch's albums, an album's photos and tags, the check of members' answers
// about photos before publishing, and the member area's published albums. The photos themselves are read from Cloud
// Storage as the person signed in (shared/PrivateImage.tsx), with the pass the server gives when an album is opened.
// Server: functions/src/albums.
import { shrinkToJpeg } from '../shared/image';
import { call, command } from './api';

export type AlbumStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

export interface Album {
  id: string;
  branchId: string;
  title: string;
  eventDate: string;
  description: string;
  status: AlbumStatus;
  planIds: string[];
  photoCount: number;
  coverPhotoId: string | null;
  coverThumbPath: string | null;
  publishedAt: string | null;
  archivedAt: string | null;
  createdAt: string | null;
}

export interface AlbumPhoto {
  id: string;
  /** The full-size photo (null once the album is archived) and its small copy. */
  path: string | null;
  thumbPath: string;
  width: number;
  height: number;
  caption: string;
  memberIds: string[];
}

export interface TaggedMember {
  memberId: string;
  name: string;
  code: string;
  saidNo: boolean;
}

export interface AlbumDetail {
  album: Album;
  photos: AlbumPhoto[];
  tagged: TaggedMember[];
  passExpiresAt: string;
}

export interface ConsentCheck {
  tagged: { count: number; members: { memberId: string; name: string; code: string; photos: number }[] };
  saidNoAtBranch: number;
}

/** The largest side of a photo and of its small copy, made in the browser before sending (functions/src/albums/model.ts). */
export const PHOTO_SIDE = 1600;
export const THUMB_SIDE = 480;
/** Photos one album holds. */
export const MAX_PHOTOS = 300;

/** `branchId` null: every branch's ("All branches", D181). */
export const listAlbums = (orgId: string, branchId: string | null) => call<{ albums: Album[] }>('albums-list', { orgId, branchId }).then((r) => r.albums);
export const getAlbum = (orgId: string, albumId: string) => call<AlbumDetail>('albums-get', { orgId, albumId });
export const saveAlbum = (orgId: string, a: { albumId?: string; branchId?: string; title: string; eventDate: string; description: string }) =>
  command<{ albumId: string }>('albums-save', { orgId, ...a });
export const consentCheck = (orgId: string, albumId: string) => call<ConsentCheck>('albums-consent', { orgId, albumId });
export const publishAlbum = (orgId: string, albumId: string, planIds: string[], confirmNoConsent: boolean) => command('albums-publish', { orgId, albumId, planIds, confirmNoConsent });
export const unpublishAlbum = (orgId: string, albumId: string, reason: string) => command('albums-unpublish', { orgId, albumId, reason });
export const deleteAlbum = (orgId: string, albumId: string, reason: string) => command('albums-delete', { orgId, albumId, reason });
export const albumSettings = (orgId: string) => call<{ archiveAfterMonths: number; standard: number }>('albums-settings', { orgId });
export const saveAlbumSettings = (orgId: string, archiveAfterMonths: number) => command('albums-saveSettings', { orgId, archiveAfterMonths });

/** The size of an image file, read in the browser. */
async function sizeOf(file: File): Promise<{ width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, PHOTO_SIDE / Math.max(bitmap.width, bitmap.height));
  const out = { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) };
  bitmap.close();
  return out;
}

/** Adds a photo: made smaller in the browser (a photo and a small copy for the grid) and sent with its size. */
export async function addPhoto(orgId: string, albumId: string, file: File) {
  const [image, thumb, size] = await Promise.all([shrinkToJpeg(file, PHOTO_SIDE), shrinkToJpeg(file, THUMB_SIDE), sizeOf(file)]);
  return command<{ photoId: string; photoCount: number }>('albums-addPhoto', { orgId, albumId, image, thumb, ...size, caption: '' });
}
export const updatePhoto = (orgId: string, photoId: string, caption: string, memberIds: string[]) =>
  command<{ photoId: string; saidNo: { memberId: string; name: string }[] }>('albums-updatePhoto', { orgId, photoId, caption, memberIds });
export const removePhoto = (orgId: string, photoId: string) => command('albums-removePhoto', { orgId, photoId });
/** Staff record a member's answer about photos (given at the counter or on a form). */
export const setMemberConsent = (orgId: string, memberId: string, allowed: boolean, reason: string) =>
  command<{ photosAllowed: boolean; changed: boolean }>('albums-setConsent', { orgId, memberId, allowed, ...(reason ? { reason } : {}) });

// ---- the member area

export interface MyAlbum {
  id: string;
  title: string;
  eventDate: string;
  description: string;
  photoCount: number;
  publishedAt: string | null;
}

export interface MyAlbumPhoto {
  id: string;
  path: string | null;
  thumbPath: string;
  width: number;
  height: number;
  caption: string;
  /** The member is tagged in it. */
  you: boolean;
}

export const myAlbums = (orgId: string, memberId: string) => call<{ photosAllowed: boolean; albums: MyAlbum[] }>('me-albums', { orgId, memberId });
export const myAlbum = (orgId: string, memberId: string, albumId: string) => call<{ album: MyAlbum; photos: MyAlbumPhoto[]; passExpiresAt: string }>('me-album', { orgId, memberId, albumId });
export const setMyPhotoConsent = (orgId: string, memberId: string, allowed: boolean) => command<{ photosAllowed: boolean; changed: boolean }>('me-photoConsent', { orgId, memberId, allowed });
