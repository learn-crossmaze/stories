// Event photo albums (docs/ALBUMS.md): albums for events at a branch, their photos, the photo consent check,
// publishing to members, the member area's view and the archive job.
import { inModule } from '../core/modules.js';
import * as albums from './albums.js';
import * as member from './member.js';
import * as photos from './photos.js';

export { runAlbumsJob } from './job.js';

/** Staff actions (albums router), all of Event photo albums (core/modules.ts). */
export const routes = inModule('albums', {
  'albums-list': albums.list,
  'albums-get': albums.get,
  'albums-save': albums.save,
  'albums-consent': albums.consent,
  'albums-publish': albums.publish,
  'albums-unpublish': albums.unpublish,
  'albums-delete': albums.remove,
  'albums-settings': albums.settings,
  'albums-saveSettings': albums.saveSettings,
  'albums-addPhoto': photos.add,
  'albums-updatePhoto': photos.update,
  'albums-removePhoto': photos.remove,
  'albums-setConsent': member.setForMember,
});

/** Member self-service (members router). */
export const memberRoutes = inModule('albums', {
  'me-albums': member.mine,
  'me-album': member.one,
  'me-photoConsent': member.setMine,
});
