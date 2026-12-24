// Members → Event photos (docs/ALBUMS.md): a branch's albums, making one, and the organization's archive setting.
// The album itself (its photos, tags and publishing) is AlbumPage.tsx. Server: functions/src/albums.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { type Album, albumSettings, type AlbumStatus, listAlbums, saveAlbum, saveAlbumSettings } from '../../data/albums';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { day } from '../../shared/format';
import { EmptyState, ErrorState, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { al } from '../../strings/albums';
import { Dialog, DialogActions, Form, FormError, TextArea, TextField, useSubmit } from '../components/Dialog';
import { BranchOrAll, Notice, OneBranchOnly } from '../components/kit';
import { useWorkspace } from '../Workspace';

export const AlbumBadge = makeStatusBadge<AlbumStatus>({ DRAFT: 'muted', PUBLISHED: 'ok', ARCHIVED: 'info' }, al.status);

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** A new album at a branch, or an album's title, day and description. */
export function AlbumDialog({ orgId, branchId, existing, onClose, onSaved }: { orgId: string; branchId: string; existing?: Album; onClose: () => void; onSaved: (albumId: string) => void }) {
  const [title, setTitle] = useState(existing?.title ?? '');
  const [eventDate, setEventDate] = useState(existing?.eventDate ?? todayIST());
  const [description, setDescription] = useState(existing?.description ?? '');
  const [touched, setTouched] = useState(false);
  const errors = {
    title: title.trim().length >= 3 ? undefined : al.titleError,
    eventDate: isDay(eventDate) ? undefined : al.eventDateError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const fields = { title: title.trim(), eventDate, description: description.trim() };
    const r = await saveAlbum(orgId, existing ? { albumId: existing.id, ...fields } : { branchId, ...fields });
    onSaved(r.albumId);
    onClose();
  });
  return (
    <Dialog title={existing ? al.editTitle : al.newTitle} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="title" label={al.title} hint={al.titleHint} value={title} onChange={setTitle} error={touched ? errors.title : undefined} />
        <TextField name="eventDate" type="date" label={al.eventDate} value={eventDate} onChange={setEventDate} error={touched ? errors.eventDate : undefined} />
        <TextArea name="description" label={al.description} hint={al.descriptionHint} value={description} onChange={setDescription} rows={3} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={existing ? al.save : al.create} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** One branch's albums, or (`branchId` null, "All branches", D181) every branch's, each with its branch. */
function BranchAlbums({ orgId, branchId }: { orgId: string; branchId: string | null }) {
  const { claims } = useAuth();
  const { branchName } = useWorkspace();
  const navigate = useNavigate();
  const list = useAsync(() => listAlbums(orgId, branchId), [orgId, branchId]);
  const [making, setMaking] = useState(false);
  const mayMake = !!claims && can(claims, 'albums.manage', orgId, branchId ?? '*');
  return (
    <>
      {mayMake && (
        <p className="row">
          {branchId ? (
            <button type="button" className="btn btn-filled" onClick={() => setMaking(true)}>
              {al.newAlbum}
            </button>
          ) : (
            <OneBranchOnly>{al.newAlbum}</OneBranchOnly>
          )}
        </p>
      )}
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !list.data?.length ? (
        <EmptyState icon="camera" title={al.empty} message={al.emptyHint} />
      ) : (
        <TableWrap label={al.listLabel}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{al.colAlbum}</th>
                {!branchId && <th scope="col">{t.branchColumn}</th>}
                <th scope="col">{al.colDate}</th>
                <th scope="col" className="num">
                  {al.colPhotos}
                </th>
                <th scope="col">{al.colStatus}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link to={paths.adminAlbum(a.id)} aria-label={al.open(a.title)}>
                      {a.title}
                    </Link>
                    {a.description && <div className="small muted">{a.description}</div>}
                  </td>
                  {!branchId && <td>{branchName(a.branchId)}</td>}
                  <td className="nowrap">{day(a.eventDate)}</td>
                  <td className="num">{a.photoCount}</td>
                  <td>
                    <AlbumBadge status={a.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {making && branchId && <AlbumDialog orgId={orgId} branchId={branchId} onClose={() => setMaking(false)} onSaved={(id) => navigate(paths.adminAlbum(id))} />}
    </>
  );
}

/** How many months after its event an album is archived: the organization's, for those who publish at every branch. */
function ArchiveSettings({ orgId }: { orgId: string }) {
  const settings = useAsync(() => albumSettings(orgId), [orgId]);
  const [months, setMonths] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const value = months ?? (settings.data ? String(settings.data.archiveAfterMonths) : '');
  const valid = /^\d{1,3}$/.test(value.trim()) && Number(value) <= 120;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setSaved(false);
    if (!valid) return;
    await saveAlbumSettings(orgId, Number(value));
    setSaved(true);
    settings.reload();
  });
  if (!settings.data) return null;
  return (
    <section className="section" aria-labelledby="album-archive">
      <h2 id="album-archive">{al.settingsTitle}</h2>
      <p className="muted">{al.settingsIntro}</p>
      <Form onSubmit={submit} issues={issues} className="form-inline">
        <TextField
          name="archiveAfterMonths"
          type="number"
          label={al.archiveMonths}
          hint={al.archiveMonthsHint(settings.data.standard)}
          value={value}
          onChange={(v) => {
            setSaved(false);
            setMonths(v);
          }}
          error={!valid && months !== null ? al.archiveMonthsError : undefined}
        />
        <button type="submit" className="btn btn-outlined" disabled={busy}>
          {al.saveSettings}
        </button>
      </Form>
      <FormError error={error} />
      {saved && <Notice tone="ok">{al.settingsSaved}</Notice>}
    </section>
  );
}

export function AlbumsPage() {
  const { org } = useWorkspace();
  const { claims } = useAuth();
  if (!org) return <NoOrgState />;
  // The setting is the organization's: for those who publish at every branch.
  const setsArchive = !!claims && can(claims, 'albums.publish', org.id, '*');
  return (
    <>
      <header className="page-header">
        <h1>{al.nav}</h1>
        <p className="muted">{al.intro}</p>
      </header>
      <BranchOrAll>{(branchId) => <BranchAlbums key={branchId ?? '*'} orgId={org.id} branchId={branchId} />}</BranchOrAll>
      {setsArchive && <ArchiveSettings orgId={org.id} />}
    </>
  );
}
