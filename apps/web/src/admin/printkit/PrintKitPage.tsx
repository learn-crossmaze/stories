// Operations → Print kit (docs/PRINT_KIT.md, D84): head office's print-ready files by category, for branch managers
// to download, or to fill in with the branch's name, address, phone and a QR code (a PDF made on the server with the
// organization's logo and colour). Head office adds items and their files (each a new version; branches are told),
// archives what is out of date, and sees what each organization took. Server: functions/src/printkit.
import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import {
  addKitVersion,
  archiveKitItem,
  downloadKitItem,
  type Fill,
  FILL_PLACES,
  type FillPlace,
  fillKitItem,
  type ItemInput,
  kitVersions,
  listKit,
  MAX_PRINT_BYTES,
  PRINT_CATEGORIES,
  type PrintCategory,
  type PrintItem,
  QR_TARGETS,
  type QrTarget,
  restoreKitItem,
  saveKitItem,
} from '../../data/printkit';
import { when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { pk } from '../../strings/printkit';
import { FileField } from '../cash/parts';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

const PRINT_TYPES = ['application/pdf', 'image/png', 'image/jpeg'];

function ItemDialog({ item, onClose, onDone }: { item: PrintItem | null; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState<ItemInput>(() =>
    item ? { title: item.title, category: item.category, size: item.size, description: item.description, fill: item.fill } : { title: '', category: 'POSTER', size: '', description: '', fill: null },
  );
  const [touched, setTouched] = useState(false);
  const set =
    <K extends keyof ItemInput>(k: K) =>
    (v: ItemInput[K]) =>
      setF((s) => ({ ...s, [k]: v }));
  const setFill = (patch: Partial<Fill>) => setF((s) => ({ ...s, fill: s.fill ? { ...s.fill, ...patch } : null }));
  const problems = { title: f.title.trim().length >= 2 ? undefined : pk.titleError, size: f.size.trim().length >= 2 ? undefined : pk.sizeError };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(problems).some(Boolean)) return;
    await saveKitItem(item?.id ?? null, { ...f, title: f.title.trim(), size: f.size.trim(), description: f.description.trim() });
    onDone();
    onClose();
  });
  return (
    <Dialog title={item ? pk.editTitle(item.title) : pk.addTitle} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="title" label={pk.title} value={f.title} onChange={set('title')} error={touched ? problems.title : undefined} />
        <SelectField<PrintCategory>
          name="category"
          label={pk.categoryLabel}
          value={f.category}
          onChange={set('category')}
          options={PRINT_CATEGORIES.map((c) => ({ value: c, label: pk.category[c] }))}
        />
        <TextField name="size" label={pk.sizeLabel} hint={pk.sizeHint} value={f.size} onChange={set('size')} error={touched ? problems.size : undefined} />
        <div className="span-2">
          <TextArea name="description" label={pk.description} value={f.description} onChange={set('description')} rows={2} />
        </div>
        <label className="check span-2">
          <input type="checkbox" checked={!!f.fill} onChange={(e) => set('fill')(e.target.checked ? { place: 'BOTTOM', qr: 'JOIN' } : null)} /> {pk.fillsIn}
        </label>
        {f.fill && (
          <>
            <SelectField<FillPlace>
              name="fill.place"
              label={pk.placeLabel}
              value={f.fill.place}
              onChange={(place) => setFill({ place })}
              options={FILL_PLACES.map((p) => ({ value: p, label: pk.place[p] }))}
            />
            <SelectField<QrTarget> name="fill.qr" label={pk.qrLabel} value={f.fill.qr} onChange={(qr) => setFill({ qr })} options={QR_TARGETS.map((q) => ({ value: q, label: pk.qr[q] }))} />
          </>
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={pk.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function VersionDialog({ item, onClose, onDone }: { item: PrintItem; onClose: () => void; onDone: (n: number) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const bad = !file || !PRINT_TYPES.includes(file.type) || file.size > MAX_PRINT_BYTES || (!!item.fill && file.type !== 'application/pdf');
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (bad || !file) return;
    const r = await addKitVersion(item.id, file, note.trim());
    onDone(r.number);
    onClose();
  });
  return (
    <Dialog title={pk.addVersionTitle(item.title)} subtitle={pk.addVersionIntro} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <FileField name="file.content" label={pk.file} hint={pk.fileHint} file={file} onChange={setFile} error={touched && bad ? pk.fileError : undefined} />
        <TextField name="note" label={pk.note} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={pk.addVersion} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function VersionsDialog({ orgId, item, onClose }: { orgId: string; item: PrintItem; onClose: () => void }) {
  const got = useAsync(() => kitVersions(item.id), [item.id]);
  const act = useAction();
  return (
    <Dialog title={pk.versionsTitle(item.title)} onClose={onClose} wide>
      {act.error && <Notice tone="error">{act.error}</Notice>}
      {got.loading && !got.data ? (
        <SkeletonRows />
      ) : got.error && !got.data ? (
        <ErrorState message={got.error} onRetry={got.reload} />
      ) : (
        <>
          <TableWrap label={pk.versionsLabel}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{pk.colVersion}</th>
                  <th scope="col">{pk.colFile}</th>
                  <th scope="col">{pk.colBy}</th>
                  <th scope="col">{pk.colWhen}</th>
                  <th scope="col">{pk.colNote}</th>
                </tr>
              </thead>
              <tbody>
                {(got.data?.versions ?? []).map((v) => (
                  <tr key={v.versionId}>
                    <td>{v.number}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-text"
                        disabled={act.busy}
                        onClick={() => void act.run(() => downloadKitItem(orgId, item.id, v.versionId), v.versionId)}
                        aria-label={pk.downloadVersion(v.number)}
                      >
                        {v.fileName}
                      </button>
                    </td>
                    <td>{v.by.name}</td>
                    <td className="nowrap">{when(v.at)}</td>
                    <td>{v.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <h3>{pk.useLabel}</h3>
          {!got.data?.use.length ? (
            <p className="muted">{pk.noUse}</p>
          ) : (
            <TableWrap label={pk.useLabel}>
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{pk.colOrg}</th>
                    <th scope="col" className="num">
                      {pk.colDownloads}
                    </th>
                    <th scope="col" className="num">
                      {pk.colFills}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {got.data.use.map((u) => (
                    <tr key={u.orgId}>
                      <td>{u.orgName}</td>
                      <td className="num">{u.downloads}</td>
                      <td className="num">{u.fills}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </>
      )}
      <div className="row">
        <button type="button" className="btn btn-outlined" onClick={onClose}>
          {pk.close}
        </button>
      </div>
    </Dialog>
  );
}

type Open = { kind: 'edit' | 'version' | 'versions' | 'status'; item: PrintItem } | { kind: 'new' } | null;

function Kit({ orgId }: { orgId: string }) {
  const { claims } = useAuth();
  const { branch } = useWorkspace();
  const [archived, setArchived] = useState(false);
  const [category, setCategory] = useState<PrintCategory | ''>('');
  const list = useAsync(() => listKit(orgId, archived ? 'ARCHIVED' : 'ACTIVE'), [orgId, archived]);
  const [open, setOpen] = useState<Open>(null);
  const [message, setMessage] = useState<string | null>(null);
  const act = useAction();
  const manage = list.data?.canManage ?? false;
  const mayFill = !!branch && can(claims, 'printkit.use', orgId, branch.id);
  const done = (text: string) => {
    setMessage(text);
    list.reload();
  };
  const close = () => setOpen(null);
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  const items = (list.data?.items ?? []).filter((i) => !category || i.category === category);
  return (
    <>
      {message && <Notice tone="ok">{message}</Notice>}
      {act.error && <Notice tone="error">{act.error}</Notice>}
      <div className="row">
        {manage && (
          <button type="button" className="btn btn-filled" onClick={() => setOpen({ kind: 'new' })}>
            {pk.add}
          </button>
        )}
        <SelectField<PrintCategory | ''>
          label={pk.filterCategory}
          value={category}
          onChange={setCategory}
          options={[{ value: '', label: pk.allCategories }, ...PRINT_CATEGORIES.map((c) => ({ value: c, label: pk.category[c] }))]}
        />
        {manage && (
          <label className="check">
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> {pk.showArchived}
          </label>
        )}
      </div>
      {!mayFill && !manage && <p className="muted small">{pk.fillNeedsBranch}</p>}
      {!items.length ? (
        <EmptyState icon="print" title={pk.none} message={manage ? pk.noneManage : pk.noneHint} />
      ) : (
        <ul className="plan-grid">
          {items.map((i) => (
            <li key={i.id} className="card">
              <h2>
                {i.title} {i.isNew && <Badge tone="info">{pk.isNew}</Badge>} {i.status === 'ARCHIVED' && <Badge tone="muted">{pk.archived}</Badge>}
              </h2>
              <p className="muted small">
                {pk.category[i.category]} · {pk.size}: {i.size}
                {i.current && <> · {pk.version(i.current.number)}</>}
              </p>
              {i.description && <p className="note-text">{i.description}</p>}
              {i.fill && <p className="small">{pk.fillable}</p>}
              {!i.current && <p className="small badge-warn">{pk.noFileYet}</p>}
              {manage && <p className="muted small">{pk.counts(i.downloads, i.fills)}</p>}
              <div className="row">
                {i.current && i.status === 'ACTIVE' && (
                  <button
                    type="button"
                    className="btn btn-outlined"
                    disabled={act.busy}
                    onClick={() => void act.run(() => downloadKitItem(orgId, i.id), `d:${i.id}`)}
                    aria-label={pk.downloadLabel(i.title)}
                  >
                    {pk.download}
                  </button>
                )}
                {i.current && i.fill && i.status === 'ACTIVE' && mayFill && branch && (
                  <button
                    type="button"
                    className="btn btn-filled"
                    disabled={act.busy}
                    onClick={() => void act.run(() => fillKitItem(orgId, branch.id, i.id), `f:${i.id}`)}
                    aria-label={pk.fillLabel(i.title)}
                  >
                    {pk.fill}
                  </button>
                )}
                {manage && i.status === 'ACTIVE' && (
                  <>
                    <button type="button" className="btn btn-text" onClick={() => setOpen({ kind: 'version', item: i })}>
                      {pk.addVersion}
                    </button>
                    <button type="button" className="btn btn-text" onClick={() => setOpen({ kind: 'edit', item: i })}>
                      {pk.edit}
                    </button>
                  </>
                )}
                {manage && (
                  <>
                    <button type="button" className="btn btn-text" onClick={() => setOpen({ kind: 'versions', item: i })}>
                      {pk.versions}
                    </button>
                    <button type="button" className="btn btn-text" onClick={() => setOpen({ kind: 'status', item: i })}>
                      {i.status === 'ACTIVE' ? pk.archive : pk.restore}
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {(open?.kind === 'new' || open?.kind === 'edit') && <ItemDialog item={open.kind === 'edit' ? open.item : null} onClose={close} onDone={() => done(pk.saved)} />}
      {open?.kind === 'version' && <VersionDialog item={open.item} onClose={close} onDone={(n) => done(pk.versionAdded(n))} />}
      {open?.kind === 'versions' && <VersionsDialog orgId={orgId} item={open.item} onClose={close} />}
      {open?.kind === 'status' && (
        <ConfirmWithReason
          title={open.item.status === 'ACTIVE' ? pk.archive : pk.restore}
          body={open.item.status === 'ACTIVE' ? pk.archiveBody : pk.restoreBody}
          confirmLabel={open.item.status === 'ACTIVE' ? pk.archive : pk.restore}
          onClose={close}
          onConfirm={async (reason) => {
            await (open.item.status === 'ACTIVE' ? archiveKitItem(open.item.id, reason) : restoreKitItem(open.item.id, reason));
            close();
            done(pk.saved);
          }}
        />
      )}
    </>
  );
}

export function PrintKitPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <h1>{pk.nav}</h1>
        <p className="muted">{pk.intro}</p>
      </header>
      <Kit key={org.id} orgId={org.id} />
    </>
  );
}
