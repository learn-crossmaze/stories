// Members → Event photos → an album (docs/ALBUMS.md): adding photos (made smaller in this browser), tagging the
// members in them with a warning for those who said no to photos, publishing to the branch's members (or chosen plans)
// after the check of their answers, taking it back, and deleting it. Server: functions/src/albums.
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { addPhoto, type AlbumDetail, type AlbumPhoto, consentCheck, deleteAlbum, getAlbum, MAX_PHOTOS, publishAlbum, removePhoto, unpublishAlbum, updatePhoto } from '../../data/albums';
import { errorText } from '../../data/api';
import { listPlans } from '../../data/billing';
import { type Member, searchMembers } from '../../data/members';
import { paths } from '../../paths';
import { confirmAsk } from '../../shared/askHost';
import { day } from '../../shared/format';
import { PrivateImage } from '../../shared/PrivateImage';
import { EmptyState, ErrorState, Icon, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { useDebounced } from '../../shared/useDebounced';
import { al } from '../../strings/albums';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, MultiPick, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { AlbumBadge, AlbumDialog } from './AlbumsPage';

interface Tag {
  memberId: string;
  name: string;
  code: string;
  saidNo: boolean;
}

/** A photo's caption and the members in it. Removing the photo is here too. */
function PhotoDialog({
  orgId,
  branchId,
  photo,
  index,
  known,
  onClose,
  onChanged,
}: {
  orgId: string;
  branchId: string;
  photo: AlbumPhoto;
  index: number;
  known: Map<string, Tag>;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [caption, setCaption] = useState(photo.caption);
  const [tags, setTags] = useState<Tag[]>(() => photo.memberIds.map((id) => known.get(id) ?? { memberId: id, name: id, code: '', saidNo: false }));
  const [q, setQ] = useState('');
  const query = useDebounced(q.trim());
  const found = useAsync(() => (query.length >= 2 ? searchMembers(orgId, branchId, query) : Promise.resolve([] as Member[])), [orgId, branchId, query]);
  const remove = useAction();
  const saidNo = tags.filter((x) => x.saidNo);
  const { busy, error, issues, submit } = useSubmit(async () => {
    await updatePhoto(
      orgId,
      photo.id,
      caption.trim(),
      tags.map((x) => x.memberId),
    );
    onChanged();
    onClose();
  });
  const tag = (m: Member) => {
    setTags((list) => (list.some((x) => x.memberId === m.id) ? list : [...list, { memberId: m.id, name: m.fullName, code: m.code, saidNo: m.photosAllowed === false }]));
    setQ('');
  };
  const dropPhoto = async () => {
    if (!(await confirmAsk({ title: al.removePhotoTitle, message: al.removePhotoBody, confirmLabel: al.removePhoto, danger: true }))) return;
    if (
      await remove.run(async () => {
        await removePhoto(orgId, photo.id);
      })
    ) {
      onChanged();
      onClose();
    }
  };
  return (
    <Dialog title={al.photoTitle(index)} onClose={onClose} busy={busy || remove.busy} wide>
      <div className="album-photo-edit">
        <PrivateImage path={photo.thumbPath} alt={photo.caption || al.photoTitle(index)} className="album-photo-preview" />
        <Form onSubmit={submit} issues={issues}>
          <TextField name="caption" label={al.caption} hint={al.captionHint} value={caption} onChange={setCaption} />
          <fieldset className="choices">
            <legend>{al.tagged}</legend>
            <p className="muted small">{al.taggedHint}</p>
            {saidNo.length > 0 && <Notice tone="warn">{al.saidNoWarning(saidNo.map((x) => x.name).join(', '))}</Notice>}
            {tags.length === 0 ? (
              <p className="muted">{al.tagNone}</p>
            ) : (
              <ul className="chip-list">
                {tags.map((x) => (
                  <li key={x.memberId} className="chip">
                    {x.name} {x.code && <span className="muted small">{x.code}</span>} {x.saidNo && <span className="badge badge-warn">{al.saidNoBadge}</span>}
                    <button type="button" className="btn btn-text btn-small" aria-label={al.tagRemove(x.name)} onClick={() => setTags((list) => list.filter((y) => y.memberId !== x.memberId))}>
                      <Icon name="close" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <TextField label={al.tagFind} value={q} onChange={setQ} type="search" />
            {(found.data ?? []).length > 0 && (
              <ul className="plain-list">
                {(found.data ?? []).slice(0, 8).map((m) => (
                  <li key={m.id}>
                    <button type="button" className="btn btn-text" aria-label={al.tagAdd(m.fullName, m.code)} onClick={() => tag(m)} disabled={tags.some((x) => x.memberId === m.id)}>
                      <Icon name="plus" /> {m.fullName} <span className="muted small">{m.code}</span>
                    </button>
                    {m.photosAllowed === false && <span className="badge badge-warn">{al.saidNoBadge}</span>}
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
          <FormError error={error ?? remove.error} />
          <div className="row">
            <button type="button" className="btn btn-outlined btn-danger" onClick={() => void dropPhoto()} disabled={busy || remove.busy}>
              {al.removePhoto}
            </button>
          </div>
          <DialogActions busy={busy} submitLabel={al.savePhoto} onCancel={onClose} />
        </Form>
      </div>
    </Dialog>
  );
}

/** Publishing: the members' answers first, then the plans it is shown to, and the tick when someone said no. */
function PublishDialog({ orgId, detail, onClose, onDone }: { orgId: string; detail: AlbumDetail; onClose: () => void; onDone: () => void }) {
  const check = useAsync(() => consentCheck(orgId, detail.album.id), [orgId, detail.album.id]);
  const plans = useAsync(() => listPlans(orgId), [orgId]);
  const [planIds, setPlanIds] = useState<string[]>(detail.album.planIds);
  const [confirmed, setConfirmed] = useState(false);
  const [touched, setTouched] = useState(false);
  const needsTick = !!check.data && check.data.tagged.count > 0;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!check.data || (needsTick && !confirmed)) return;
    await publishAlbum(orgId, detail.album.id, planIds, confirmed);
    onDone();
    onClose();
  });
  return (
    <Dialog title={al.publishTitle} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{al.publishIntro}</p>
        {check.loading && !check.data ? (
          <p className="muted" role="status">
            {al.consentChecking}
          </p>
        ) : check.error ? (
          <ErrorState message={check.error} onRetry={check.reload} />
        ) : check.data ? (
          <>
            {check.data.tagged.count === 0 ? (
              <Notice tone="ok">{al.consentNone}</Notice>
            ) : (
              <Notice tone="warn">
                {al.consentTagged(check.data.tagged.count)}
                <ul>
                  {check.data.tagged.members.map((m) => (
                    <li key={m.memberId}>
                      {m.name} ({m.code}): {al.consentPhotos(m.photos)}
                    </li>
                  ))}
                </ul>
              </Notice>
            )}
            {check.data.saidNoAtBranch > 0 && <p className="muted small">{al.consentBranch(check.data.saidNoAtBranch)}</p>}
            {needsTick && (
              <label className="check">
                <input type="checkbox" name="confirmNoConsent" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> {al.consentConfirm}
              </label>
            )}
            {touched && needsTick && !confirmed && <p className="field-error">{al.consentConfirmNeeded}</p>}
          </>
        ) : null}
        {plans.data && plans.data.length > 0 && (
          <>
            <MultiPick name="planIds" legend={al.publishPlans} options={plans.data.map((p) => ({ value: p.id, label: p.name }))} value={planIds} onChange={setPlanIds} max={20} />
            <p className="muted small">{al.publishPlansHint}</p>
          </>
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={al.publish} onCancel={onClose} disabled={!check.data} />
      </Form>
    </Dialog>
  );
}

/** Photos picked from this device, made smaller and added one after another. */
function AddPhotos({ orgId, albumId, room, onAdded }: { orgId: string; albumId: string; room: number; onAdded: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [report, setReport] = useState<{ added: number; failed: string[] } | null>(null);
  const pick = async (files: FileList | null) => {
    const list = Array.from(files ?? []).slice(0, room);
    if (!list.length) return;
    setReport(null);
    const failed: string[] = [];
    let added = 0;
    for (const [i, file] of list.entries()) {
      setProgress({ done: i, total: list.length });
      try {
        await addPhoto(orgId, albumId, file);
        added += 1;
      } catch (err) {
        failed.push(al.addFailed(file.name, errorText(err)));
      }
    }
    setProgress(null);
    setReport({ added, failed });
    onAdded();
  };
  return (
    <div className="album-add">
      <button type="button" className="btn btn-filled" disabled={!!progress || room <= 0} onClick={() => input.current?.click()}>
        <Icon name="upload" /> {al.addPhotos}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        hidden
        aria-label={al.addPhotos}
        onChange={(e) => {
          void pick(e.target.files);
          e.target.value = '';
        }}
      />
      <p className="muted small">{room <= 0 ? al.full(MAX_PHOTOS) : al.addPhotosHint}</p>
      {progress && (
        <p role="status" className="muted">
          {al.adding(progress.done, progress.total)}
        </p>
      )}
      {report && report.added > 0 && <Notice tone="ok">{al.added(report.added)}</Notice>}
      {report && report.failed.length > 0 && (
        <Notice tone="error">
          <ul>
            {report.failed.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </Notice>
      )}
    </div>
  );
}

export function AlbumPage() {
  const { albumId = '' } = useParams();
  const { org } = useWorkspace();
  const { claims } = useAuth();
  const navigate = useNavigate();
  const detail = useAsync(() => (org ? getAlbum(org.id, albumId) : Promise.resolve(null)), [org?.id, albumId]);
  const [editing, setEditing] = useState<{ photo: AlbumPhoto; index: number } | null>(null);
  const [dialog, setDialog] = useState<'details' | 'publish' | 'unpublish' | 'delete' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  if (!org) return <NoOrgState />;
  if (detail.loading && !detail.data) return <SkeletonRows />;
  if (detail.error || !detail.data) {
    return (
      <>
        <h1>{al.nav}</h1>
        <ErrorState message={detail.error ?? al.notFound} onRetry={detail.reload} />
      </>
    );
  }
  const d = detail.data;
  const { album } = d;
  const mayManage = can(claims, 'albums.manage', org.id, album.branchId);
  const mayPublish = can(claims, 'albums.publish', org.id, album.branchId);
  const draft = album.status === 'DRAFT';
  const editable = draft && mayManage;
  const known = new Map(d.tagged.map((x) => [x.memberId, x]));
  const saidNoIn = (p: AlbumPhoto) => p.memberIds.filter((id) => known.get(id)?.saidNo);
  const changed = (text?: string) => {
    setMessage(text ?? null);
    detail.reload();
  };
  return (
    <>
      <p>
        <Link to={paths.adminAlbums}>{al.back}</Link>
      </p>
      <header className="page-header page-header-row">
        <div>
          <h1>{album.title}</h1>
          <p className="muted">
            {day(album.eventDate)} · {al.photos(album.photoCount)} · <AlbumBadge status={album.status} />
          </p>
          {album.description && <p>{album.description}</p>}
        </div>
        <div className="row">
          {mayManage && album.status !== 'ARCHIVED' && (
            <button type="button" className="btn btn-outlined" onClick={() => setDialog('details')}>
              {al.editAlbum}
            </button>
          )}
          {mayPublish && draft && album.photoCount > 0 && (
            <button type="button" className="btn btn-filled" onClick={() => setDialog('publish')}>
              {al.publish}
            </button>
          )}
          {mayPublish && album.status === 'PUBLISHED' && (
            <button type="button" className="btn btn-outlined" onClick={() => setDialog('unpublish')}>
              {al.unpublish}
            </button>
          )}
          {mayPublish && (
            <button type="button" className="btn btn-outlined btn-danger" onClick={() => setDialog('delete')}>
              {al.deleteAlbum}
            </button>
          )}
        </div>
      </header>
      {message && <Notice tone="ok">{message}</Notice>}
      {album.status === 'ARCHIVED' && <Notice tone="warn">{al.archivedNote}</Notice>}
      {!draft && album.status !== 'ARCHIVED' && mayManage && <p className="muted">{al.draftOnly}</p>}
      {editable && <AddPhotos orgId={org.id} albumId={album.id} room={MAX_PHOTOS - album.photoCount} onAdded={() => changed()} />}
      {d.photos.length === 0 ? (
        <EmptyState icon="camera" title={al.noPhotos} message={editable ? al.noPhotosHint : al.noPhotosView} />
      ) : (
        <ul className="album-grid">
          {d.photos.map((p, i) => {
            const alt = p.caption || al.photoAlt(album.title, i + 1);
            const warn = saidNoIn(p);
            const inner = (
              <>
                <PrivateImage path={p.thumbPath} alt={alt} width={240} height={240} />
                {p.caption && <span className="album-caption">{p.caption}</span>}
                {warn.length > 0 && <span className="badge badge-warn">{al.saidNoBadge}</span>}
              </>
            );
            return (
              <li key={p.id}>
                {editable ? (
                  <button
                    type="button"
                    className="album-tile"
                    onClick={() => setEditing({ photo: p, index: i + 1 })}
                    aria-label={al.photoTile(i + 1, [p.caption, warn.length > 0 ? al.saidNoBadge : ''].filter(Boolean))}
                  >
                    {inner}
                  </button>
                ) : (
                  <div className="album-tile">{inner}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="muted small">{al.passNote}</p>
      {editing && <PhotoDialog orgId={org.id} branchId={album.branchId} photo={editing.photo} index={editing.index} known={known} onClose={() => setEditing(null)} onChanged={() => changed()} />}
      {dialog === 'details' && <AlbumDialog orgId={org.id} branchId={album.branchId} existing={album} onClose={() => setDialog(null)} onSaved={() => changed()} />}
      {dialog === 'publish' && <PublishDialog orgId={org.id} detail={d} onClose={() => setDialog(null)} onDone={() => changed(al.publishDone)} />}
      {dialog === 'unpublish' && (
        <ConfirmWithReason
          title={al.unpublishTitle}
          body={al.unpublishBody}
          confirmLabel={al.unpublish}
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            await unpublishAlbum(org.id, album.id, reason);
            setDialog(null);
            changed();
          }}
        />
      )}
      {dialog === 'delete' && (
        <ConfirmWithReason
          title={al.deleteTitle}
          body={al.deleteBody}
          confirmLabel={al.deleteAlbum}
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            await deleteAlbum(org.id, album.id, reason);
            navigate(paths.adminAlbums);
          }}
        />
      )}
    </>
  );
}
