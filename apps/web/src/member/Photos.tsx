// The member area's event photos (docs/ALBUMS.md): the albums the branch published to the member, an album's photos
// (read from Cloud Storage as the member, with the pass the server gives when the album is opened), and the member's
// (or a parent's) answer about appearing in photos. Server: functions/src/albums/member.ts.
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { errorText } from '../data/api';
import type { Membership } from '../data/me';
import { myAlbum, myAlbums, setMyPhotoConsent } from '../data/albums';
import { paths } from '../paths';
import { day } from '../shared/format';
import { Dialog } from '../shared/Dialog';
import { PrivateImage } from '../shared/PrivateImage';
import { EmptyState, ErrorState, SkeletonRows } from '../shared/ui';
import { useAsync } from '../shared/useAsync';
import { t } from '../strings';
import { alm } from '../strings/albums';
import { Page, WithMembership } from './common';
import { useMemberData } from './memberData';

export const photosOn = (m: Membership) => !!m.branch.modules?.albums;

/** The member's answer about photos, which they (or the parent of a child) can change here. */
function PhotoConsent({ m, allowed, onChanged }: { m: Membership; allowed: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const change = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await setMyPhotoConsent(m.orgId, m.memberId, !allowed);
      setMsg({ tone: 'ok', text: alm.saved });
      onChanged();
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const name = m.member.fullName;
  return (
    <section className="card section" aria-labelledby="photo-consent">
      <h2 id="photo-consent">{alm.consentTitle}</h2>
      <p>{m.self ? (allowed ? alm.consentYes : alm.consentNo) : allowed ? alm.consentYesChild(name) : alm.consentNoChild(name)}</p>
      <button type="button" className="btn btn-outlined" disabled={busy} onClick={() => void change()}>
        {busy ? t.saving : allowed ? alm.sayNo : alm.sayYes}
      </button>
      {msg && (
        <p className={msg.tone === 'ok' ? 'muted' : 'field-error'} role="status">
          {msg.text}
        </p>
      )}
    </section>
  );
}

function AlbumList({ m }: { m: Membership }) {
  const { overview } = useMemberData();
  const list = useAsync(() => myAlbums(m.orgId, m.memberId), [m.orgId, m.memberId]);
  if (list.loading && !list.data) return <SkeletonRows rows={3} />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  const albums = list.data?.albums ?? [];
  return (
    <>
      {!albums.length ? (
        <EmptyState icon="camera" title={alm.none} message={alm.noneHint} />
      ) : (
        <ul className="plain-list">
          {albums.map((a) => (
            <li key={a.id}>
              <span>
                <Link to={paths.photoAlbum(a.id)} aria-label={alm.open(a.title)}>
                  {a.title}
                </Link>
                <span className="muted small">
                  {' '}
                  · {day(a.eventDate)} · {alm.photos(a.photoCount)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <PhotoConsent
        m={m}
        allowed={list.data?.photosAllowed ?? m.member.photosAllowed !== false}
        onChanged={() => {
          list.reload();
          overview.reload();
        }}
      />
    </>
  );
}

export function PhotosPage() {
  return (
    <Page title={alm.title} lead={<p className="muted">{alm.intro}</p>}>
      <WithMembership>{(m) => (photosOn(m) ? <AlbumList m={m} /> : <EmptyState icon="camera" title={alm.none} message={alm.noneHint} />)}</WithMembership>
    </Page>
  );
}

function AlbumBody({ m, albumId }: { m: Membership; albumId: string }) {
  const album = useAsync(() => myAlbum(m.orgId, m.memberId, albumId), [m.orgId, m.memberId, albumId]);
  const [onlyMine, setOnlyMine] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  if (album.loading && !album.data) return <SkeletonRows rows={3} />;
  if (album.error || !album.data) return <ErrorState message={album.error ?? alm.none} onRetry={album.reload} />;
  const { album: a, photos } = album.data;
  const shown = onlyMine ? photos.filter((p) => p.you) : photos;
  const big = open === null ? null : shown[open];
  return (
    <>
      <h2>{a.title}</h2>
      <p className="muted">
        {day(a.eventDate)} · {alm.photos(a.photoCount)}
      </p>
      {a.description && <p>{a.description}</p>}
      {photos.some((p) => p.you) && (
        <label className="check">
          <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} /> {alm.youOnly}
        </label>
      )}
      <ul className="album-grid">
        {shown.map((p, i) => (
          <li key={p.id}>
            {/* Named by what it shows (its caption, else the photo's alt text), then what it does, for voice control. */}
            <button type="button" className="album-tile" onClick={() => setOpen(i)} disabled={!p.path}>
              <PrivateImage path={p.thumbPath} alt={p.caption ? '' : alm.full(a.title, i + 1)} width={240} height={240} />
              {p.caption && <span className="album-caption">{p.caption}</span>}
              {p.you && <span className="badge badge-info">{alm.you}</span>}
              <span className="sr-only">{alm.openFull(i + 1)}</span>
            </button>
          </li>
        ))}
      </ul>
      {big?.path && open !== null && (
        <Dialog title={alm.full(a.title, open + 1)} onClose={() => setOpen(null)} wide>
          <PrivateImage path={big.path} alt={big.caption || alm.full(a.title, open + 1)} className="album-full" width={big.width} height={big.height} />
          {big.caption && <p>{big.caption}</p>}
        </Dialog>
      )}
    </>
  );
}

export function PhotoAlbumPage() {
  const { albumId = '' } = useParams();
  return (
    <Page title={alm.title} lead={<Link to={paths.photos}>{alm.back}</Link>}>
      <WithMembership>{(m) => <AlbumBody m={m} albumId={albumId} />}</WithMembership>
    </Page>
  );
}
