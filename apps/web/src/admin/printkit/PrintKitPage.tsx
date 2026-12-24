// Operations → Print & brand kit (docs/PRINT_KIT.md, D84, D160): a gallery of print-ready items, each with a picture of
// its first page, found by name or category. Head office's items are seen by every organisation; an organisation's
// own only by it, a branch's only at that branch. Opening one shows its details (size, material, colours, finish,
// notes), its files (the PDF to print, the designer's CorelDRAW and Illustrator files) and, for whoever keeps it,
// its versions and what each organisation took. Branch managers download files or fill an item in with the branch's
// name, address, phone and a QR code (a PDF made on the server with the organisation's logo and colour). Files go
// straight from the browser to Storage, up to 30 MB. The window of an item opens from the address (?item=), so a
// card is a real link. Server: functions/src/printkit.
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import {
  addKitSource,
  addKitVersion,
  ALL_BRANCHES,
  archiveKitItem,
  type Choice,
  downloadKitFile,
  type Fill,
  type FileRole,
  FILL_PLACES,
  type FillPlace,
  fillKitItem,
  type ItemInput,
  type Kit,
  type KitList,
  kitVersions,
  listKit,
  MAX_FILL_BYTES,
  MAX_KIT_BYTES,
  PRINT_TYPES,
  type PrintItem,
  printTypeOf,
  QR_TARGETS,
  type QrTarget,
  restoreKitItem,
  saveKitItem,
  type SourceRole,
  type Version,
} from '../../data/printkit';
import { paths } from '../../paths';
import { day } from '../../shared/format';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { pk } from '../../strings/printkit';
import { FileField } from '../cash/parts';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

/** A choice's words: the console's for a standard category, the organisation's for one it added. */
const categoryWords = (key: string, label: string) => (Object.hasOwn(pk.category, key) ? pk.category[key as keyof typeof pk.category] : label || key);

/** The address of an item's window. */
const itemLink = (item: Pick<PrintItem, 'id' | 'kit'>) => `?item=${encodeURIComponent(item.id)}${item.kit === 'OWN' ? '&kit=own' : ''}`;

/** Whose an item is, in words. */
function useWhose() {
  const { branchName } = useWorkspace();
  return (item: Pick<PrintItem, 'kit' | 'branchId'>) => (item.kit === 'HEAD_OFFICE' ? pk.headOffice : item.branchId ? branchName(item.branchId) : pk.wholeOrg);
}

/** The kinds of file an item's current version has. */
const kindsOf = (v: Version | null): FileRole[] => (v ? (['PRINT', 'CDR', 'AI'] as const).filter((r) => (r === 'PRINT' ? v.print : r === 'CDR' ? v.cdr : v.ai)) : []);

const kindWords = (role: FileRole, v: Version | null) => (role === 'PRINT' && v?.print && v.print.contentType !== 'application/pdf' ? pk.picture : pk.kinds[role]);

function Preview({ item, large }: { item: PrintItem; large?: boolean }) {
  const url = item.current?.thumbUrl;
  return (
    <div className={`pk-thumb${large ? ' pk-thumb-large' : ''}`}>
      {url ? <img src={url} alt={pk.previewOf(item.title)} loading="lazy" decoding="async" /> : <span className="muted small">{pk.noPreview}</span>}
    </div>
  );
}

// ---- forms

interface Where {
  kit: Kit;
  branchId: string | null;
}

function ItemDialog({ orgId, list, item, onClose, onDone }: { orgId: string; list: KitList; item: PrintItem | null; onClose: () => void; onDone: () => void }) {
  const { branchName, branches } = useWorkspace();
  // Where a new item may go: head office's kit, the organisation's own, or one branch's own.
  const places = useMemo(() => {
    const out: { value: string; label: string; where: Where }[] = [];
    if (list.canManage) out.push({ value: 'HO', label: pk.forHeadOffice, where: { kit: 'HEAD_OFFICE', branchId: null } });
    const all = list.ownBranches.includes(ALL_BRANCHES);
    if (all) out.push({ value: 'ORG', label: pk.forOrg, where: { kit: 'OWN', branchId: null } });
    const ids = all ? branches.filter((b) => b.status !== 'ARCHIVED').map((b) => b.id) : list.ownBranches;
    for (const b of ids) out.push({ value: `B:${b}`, label: pk.forBranchOwn(branchName(b)), where: { kit: 'OWN', branchId: b } });
    return out;
  }, [list, branches, branchName]);
  const [place, setPlace] = useState(() => places[0]?.value ?? 'HO');
  const where: Where = item ? { kit: item.kit, branchId: item.branchId } : (places.find((p) => p.value === place)?.where ?? { kit: 'HEAD_OFFICE', branchId: null });
  const categories: Choice[] = where.kit === 'HEAD_OFFICE' ? list.headOfficeCategories : list.categories;
  const offered = categories.filter((c) => !c.off || c.key === item?.category);
  const [f, setF] = useState<ItemInput>(() =>
    item
      ? { title: item.title, category: item.category, size: item.size, material: item.material, colours: item.colours, finish: item.finish, description: item.description, fill: item.fill }
      : { title: '', category: offered[0]?.key ?? 'POSTER', size: '', material: '', colours: '', finish: '', description: '', fill: null },
  );
  const [touched, setTouched] = useState(false);
  const set =
    <K extends keyof ItemInput>(k: K) =>
    (v: ItemInput[K]) =>
      setF((s) => ({ ...s, [k]: v }));
  const setFill = (patch: Partial<Fill>) => setF((s) => ({ ...s, fill: s.fill ? { ...s.fill, ...patch } : null }));
  const category = offered.some((c) => c.key === f.category) ? f.category : (offered[0]?.key ?? f.category);
  const problems = { title: f.title.trim().length >= 2 ? undefined : pk.titleError, size: f.size.trim().length >= 2 ? undefined : pk.sizeError };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(problems).some(Boolean)) return;
    await saveKitItem(
      { orgId, kit: where.kit, printItemId: item?.id ?? null, branchId: where.branchId },
      {
        ...f,
        category,
        title: f.title.trim(),
        size: f.size.trim(),
        material: f.material.trim(),
        colours: f.colours.trim(),
        finish: f.finish.trim(),
        description: f.description.trim(),
      },
    );
    onDone();
    onClose();
  });
  return (
    <Dialog title={item ? pk.editTitle(item.title) : pk.addTitle} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        {!item && places.length > 1 && (
          <div className="span-2">
            <SelectField<string> name="branchId" label={pk.forLabel} hint={pk.forHint} value={place} onChange={setPlace} options={places.map((p) => ({ value: p.value, label: p.label }))} />
          </div>
        )}
        <TextField name="title" label={pk.title} hint={pk.titleHint} value={f.title} onChange={set('title')} error={touched ? problems.title : undefined} />
        <SelectField<string>
          name="category"
          label={pk.categoryLabel}
          value={category}
          onChange={set('category')}
          options={offered.map((c) => ({ value: c.key, label: categoryWords(c.key, c.label) }))}
        />
        <TextField name="size" label={pk.sizeLabel} hint={pk.sizeHint} value={f.size} onChange={set('size')} error={touched ? problems.size : undefined} />
        <TextField name="material" label={pk.materialLabel} hint={pk.materialHint} value={f.material} onChange={set('material')} />
        <TextField name="colours" label={pk.coloursLabel} hint={pk.coloursHint} value={f.colours} onChange={set('colours')} />
        <TextField name="finish" label={pk.finishLabel} hint={pk.finishHint} value={f.finish} onChange={set('finish')} />
        <div className="span-2">
          <TextArea name="description" label={pk.description} hint={pk.descriptionHint} value={f.description} onChange={set('description')} rows={2} />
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
              onChange={(p) => setFill({ place: p })}
              options={FILL_PLACES.map((p) => ({ value: p, label: pk.place[p] }))}
            />
            <SelectField<QrTarget> name="fill.qr" label={pk.qrLabel} value={f.fill.qr} onChange={(qr) => setFill({ qr })} options={QR_TARGETS.map((q) => ({ value: q, label: pk.qr[q] }))} />
          </>
        )}
        <p className="span-2 small">
          <Link to={paths.adminSettingsPrintKit}>{pk.categoriesSetting}</Link>
        </p>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={pk.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

const extOf = (f: File) => f.name.slice(f.name.lastIndexOf('.') + 1).toLowerCase();

/** How far each file has gone up, as a bar people (and screen readers) can follow. */
function Progress({ shares }: { shares: Partial<Record<FileRole, number>> }) {
  const shown = (Object.entries(shares) as [FileRole, number][]).filter(([, s]) => s !== undefined);
  if (!shown.length) return null;
  return (
    <div className="pk-progress">
      {shown.map(([role, share]) => (
        <label key={role} className="small">
          {pk.uploading(pk.kinds[role])}
          <progress max={100} value={Math.round(share * 100)} />
        </label>
      ))}
    </div>
  );
}

function VersionDialog({ orgId, item, onClose, onDone }: { orgId: string; item: PrintItem; onClose: () => void; onDone: (n: number) => void }) {
  const [print, setPrint] = useState<File | null>(null);
  const [cdr, setCdr] = useState<File | null>(null);
  const [ai, setAi] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const [shares, setShares] = useState<Partial<Record<FileRole, number>>>({});
  const limit = item.fill ? MAX_FILL_BYTES : MAX_KIT_BYTES;
  const printType = print ? printTypeOf(print) : '';
  const badPrint = !print || !PRINT_TYPES.includes(printType) || print.size > limit || (!!item.fill && printType !== 'application/pdf');
  const badCdr = !!cdr && (extOf(cdr) !== 'cdr' || cdr.size > MAX_KIT_BYTES);
  const badAi = !!ai && (extOf(ai) !== 'ai' || ai.size > MAX_KIT_BYTES);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (badPrint || badCdr || badAi || !print) return;
    const r = await addKitVersion(orgId, item, { print, cdr, ai }, note.trim(), (role, share) => setShares((s) => ({ ...s, [role]: share })));
    onDone(r.number);
    onClose();
  });
  return (
    <Dialog title={pk.addVersionTitle(item.title)} subtitle={pk.addVersionIntro} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <FileField
          name="print"
          label={pk.printFile}
          hint={item.fill ? pk.printFileFillHint : pk.printFileHint}
          accept={item.fill ? 'application/pdf,.pdf' : 'application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg'}
          file={print}
          onChange={setPrint}
          error={touched && badPrint ? (item.fill ? pk.printFileFillError : pk.printFileError) : undefined}
        />
        <FileField name="cdr" label={pk.cdrFile} hint={pk.cdrFileHint} accept=".cdr" file={cdr} onChange={setCdr} error={touched && badCdr ? pk.cdrError : undefined} />
        <FileField name="ai" label={pk.aiFile} hint={pk.aiFileHint} accept=".ai" file={ai} onChange={setAi} error={touched && badAi ? pk.aiError : undefined} />
        <TextField name="note" label={pk.note} value={note} onChange={setNote} />
        <Progress shares={shares} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={pk.upload} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function SourceDialog({ orgId, item, version, role, onClose, onDone }: { orgId: string; item: PrintItem; version: Version; role: SourceRole; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const [share, setShare] = useState<number | undefined>(undefined);
  const want = role === 'CDR' ? 'cdr' : 'ai';
  const bad = !file || extOf(file) !== want || file.size > MAX_KIT_BYTES;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (bad || !file) return;
    await addKitSource(orgId, item, version.versionId, role, file, setShare);
    onDone();
    onClose();
  });
  return (
    <Dialog title={pk.addSourceTitle(pk.kinds[role], version.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <FileField
          name="slotId"
          label={role === 'CDR' ? pk.cdrFile : pk.aiFile}
          hint={role === 'CDR' ? pk.cdrFileHint : pk.aiFileHint}
          accept={`.${want}`}
          file={file}
          onChange={setFile}
          error={touched && bad ? (role === 'CDR' ? pk.cdrError : pk.aiError) : undefined}
        />
        <Progress shares={{ [role]: share }} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={pk.upload} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

// ---- an item's window

type Sub = { kind: 'edit' | 'version' | 'status' } | { kind: 'source'; version: Version; role: SourceRole } | null;

function ItemWindow({ orgId, list, item, onClose, onChanged }: { orgId: string; list: KitList; item: PrintItem; onClose: () => void; onChanged: (message: string) => void }) {
  const { claims } = useAuth();
  const { branch } = useWorkspace();
  const whose = useWhose();
  const act = useAction();
  const [sub, setSub] = useState<Sub>(null);
  const keeps = item.canManage;
  const versions = useAsync(() => (keeps ? kitVersions(orgId, item) : Promise.resolve(null)), [orgId, item.id, item.kit, keeps, item.version]);
  const mayFill = !!branch && can(claims, 'printkit.use', orgId, branch.id) && (item.kit === 'HEAD_OFFICE' || !item.branchId || item.branchId === branch.id);
  const v = item.current;
  const active = item.status === 'ACTIVE';
  const specs: [string, string][] = (
    [
      [pk.whose, whose(item)],
      [pk.categoryLabel, categoryWords(item.category, item.categoryLabel)],
      [pk.size, item.size],
      [pk.material, item.material],
      [pk.colours, item.colours],
      [pk.finish, item.finish],
    ] as [string, string][]
  ).filter(([, value]) => value);
  const done = (message: string) => {
    onChanged(message);
    versions.reload();
  };
  return (
    <>
      <Dialog title={item.title} subtitle={v ? pk.currentLine(v.number, day(v.at), v.by.name) : pk.noFileYet} onClose={onClose} wide>
        {act.error && <Notice tone="error">{act.error}</Notice>}
        <div className="pk-detail">
          <Preview item={item} large />
          <div>
            <h3>{pk.specs}</h3>
            <dl className="pk-specs">
              {specs.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {item.description && (
              <>
                <h3>{pk.notes}</h3>
                <p className="note-text">{item.description}</p>
              </>
            )}
            {item.fill && <p className="small">{pk.fillable}</p>}
            {v && active && (
              <>
                <h3>{pk.files}</h3>
                <div className="row">
                  {kindsOf(v).map((role) => (
                    <button
                      key={role}
                      type="button"
                      className={role === 'PRINT' ? 'btn btn-filled' : 'btn btn-outlined'}
                      disabled={act.busy}
                      onClick={() => void act.run(() => downloadKitFile(orgId, item, null, role), `${role}:${item.id}`)}
                      aria-label={pk.fileLabel(kindWords(role, v), item.title)}
                    >
                      {kindWords(role, v)}
                    </button>
                  ))}
                  {item.fill && mayFill && branch && (
                    <button type="button" className="btn btn-filled" disabled={act.busy} onClick={() => void act.run(() => fillKitItem(orgId, branch.id, item), `f:${item.id}`)}>
                      {pk.fill}
                    </button>
                  )}
                </div>
                {item.fill && !mayFill && <p className="muted small">{pk.fillNeedsBranch}</p>}
              </>
            )}
            {keeps && (
              <div className="row">
                {active && (
                  <>
                    <button type="button" className="btn btn-outlined" onClick={() => setSub({ kind: 'version' })}>
                      {pk.addVersion}
                    </button>
                    <button type="button" className="btn btn-text" onClick={() => setSub({ kind: 'edit' })}>
                      {pk.edit}
                    </button>
                  </>
                )}
                <button type="button" className="btn btn-text" onClick={() => setSub({ kind: 'status' })}>
                  {active ? pk.archive : pk.restore}
                </button>
              </div>
            )}
            {keeps && <p className="muted small">{pk.counts(item.downloads, item.fills)}</p>}
          </div>
        </div>
        {keeps &&
          (versions.loading && !versions.data ? (
            <SkeletonRows />
          ) : versions.error && !versions.data ? (
            <ErrorState message={versions.error} onRetry={versions.reload} />
          ) : (
            versions.data && (
              <>
                <h3>{pk.versions}</h3>
                <TableWrap label={pk.versionsLabel}>
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">{pk.colVersion}</th>
                        <th scope="col">{pk.colNote}</th>
                        <th scope="col">{pk.colUploaded}</th>
                        <th scope="col">{pk.colFiles}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {versions.data.versions.map((ver) => (
                        <tr key={ver.versionId}>
                          <td>{ver.number}</td>
                          <td>{ver.note}</td>
                          <td className="nowrap">{pk.uploadedBy(day(ver.at), ver.by.name)}</td>
                          <td>
                            <div className="row">
                              {kindsOf(ver).map((role) => (
                                <button
                                  key={role}
                                  type="button"
                                  className="btn btn-text"
                                  disabled={act.busy}
                                  onClick={() => void act.run(() => downloadKitFile(orgId, item, ver.versionId, role), `${role}:${ver.versionId}`)}
                                  aria-label={pk.downloadVersion(kindWords(role, ver), ver.number)}
                                >
                                  {kindWords(role, ver)}
                                </button>
                              ))}
                              {active &&
                                (['CDR', 'AI'] as const)
                                  .filter((role) => !(role === 'CDR' ? ver.cdr : ver.ai))
                                  .map((role) => (
                                    <button key={role} type="button" className="btn btn-text" onClick={() => setSub({ kind: 'source', version: ver, role })}>
                                      {pk.addSource(pk.kinds[role])}
                                    </button>
                                  ))}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
                {item.kit === 'HEAD_OFFICE' && (
                  <>
                    <h3>{pk.useLabel}</h3>
                    {!versions.data.use.length ? (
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
                            {versions.data.use.map((u) => (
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
              </>
            )
          ))}
        <div className="row">
          <button type="button" className="btn btn-outlined" onClick={onClose}>
            {pk.close}
          </button>
        </div>
      </Dialog>
      {sub?.kind === 'edit' && <ItemDialog orgId={orgId} list={list} item={item} onClose={() => setSub(null)} onDone={() => done(pk.saved)} />}
      {sub?.kind === 'version' && <VersionDialog orgId={orgId} item={item} onClose={() => setSub(null)} onDone={(n) => done(pk.versionAdded(n))} />}
      {sub?.kind === 'source' && <SourceDialog orgId={orgId} item={item} version={sub.version} role={sub.role} onClose={() => setSub(null)} onDone={() => done(pk.sourceAdded(pk.kinds[sub.role]))} />}
      {sub?.kind === 'status' && (
        <ConfirmWithReason
          title={active ? pk.archive : pk.restore}
          body={active ? pk.archiveBody : pk.restoreBody}
          confirmLabel={active ? pk.archive : pk.restore}
          onClose={() => setSub(null)}
          onConfirm={async (reason) => {
            await (active ? archiveKitItem(orgId, item, reason) : restoreKitItem(orgId, item, reason));
            setSub(null);
            onChanged(pk.saved);
            onClose();
          }}
        />
      )}
    </>
  );
}

// ---- the gallery

const matches = (item: PrintItem, words: string) => {
  if (!words) return true;
  const text = [item.title, categoryWords(item.category, item.categoryLabel), item.size, item.material, item.colours, item.finish, item.description].join(' ').toLowerCase();
  return words
    .toLowerCase()
    .split(' ')
    .filter(Boolean)
    .every((w) => text.includes(w));
};

function Card({ orgId, item }: { orgId: string; item: PrintItem }) {
  const whose = useWhose();
  const act = useAction();
  const v = item.current;
  const href = itemLink(item);
  return (
    <li className="pk-card">
      <Link to={href} className="pk-card-thumb" tabIndex={-1} aria-hidden="true">
        <Preview item={item} />
      </Link>
      <div className="pk-badges">
        {item.isNew && <Badge tone="info">{pk.isNew}</Badge>}
        {v && <span className="pk-badge">{pk.version(v.number)}</span>}
        {kindsOf(v).map((role) => (
          <span key={role} className={`pk-badge pk-badge-${role.toLowerCase()}`}>
            {kindWords(role, v)}
          </span>
        ))}
        {item.status === 'ARCHIVED' && <Badge tone="muted">{pk.archived}</Badge>}
      </div>
      <div className="pk-card-body">
        <h2>
          <Link to={href} aria-label={pk.open(item.title)}>
            {item.title}
          </Link>
        </h2>
        <p className="muted small">
          {categoryWords(item.category, item.categoryLabel)} · {whose(item)}
        </p>
        <p className="small">{[item.size, item.material].filter(Boolean).join(' · ')}</p>
        {v?.at ? <p className="muted small">{pk.updated(day(v.at))}</p> : <p className="small badge-warn">{pk.noFileYet}</p>}
        {act.error && <p className="small field-error">{act.error}</p>}
        {v && item.status === 'ACTIVE' && (
          <div className="row">
            <button
              type="button"
              className="btn btn-outlined"
              disabled={act.busy}
              onClick={() => void act.run(() => downloadKitFile(orgId, item), `d:${item.id}`)}
              aria-label={pk.downloadLabel(item.title)}
            >
              {pk.download}
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

function Gallery({ orgId }: { orgId: string }) {
  const [params, setParams] = useSearchParams();
  const [archived, setArchived] = useState(false);
  const [category, setCategory] = useState('');
  const [words, setWords] = useState('');
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const list = useAsync(() => listKit(orgId, archived ? 'ARCHIVED' : 'ACTIVE'), [orgId, archived]);
  const data = list.data;
  const keepsSome = !!data && (data.canManage || data.ownBranches.length > 0);
  const found = useMemo(() => (data?.items ?? []).filter((i) => matches(i, words.trim())), [data, words]);
  const counts = useMemo(() => {
    const c = new Map<string, { label: string; n: number }>();
    for (const i of found) c.set(i.category, { label: categoryWords(i.category, i.categoryLabel), n: (c.get(i.category)?.n ?? 0) + 1 });
    return [...c.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label));
  }, [found]);
  const shown = found.filter((i) => !category || i.category === category);
  const openId = params.get('item');
  const openKit: Kit = params.get('kit') === 'own' ? 'OWN' : 'HEAD_OFFICE';
  const open = openId ? (data?.items.find((i) => i.id === openId && i.kit === openKit) ?? null) : null;
  const closeItem = () => {
    params.delete('item');
    params.delete('kit');
    setParams(params, { replace: true });
  };
  const changed = (text: string) => {
    setMessage(text);
    list.reload();
  };
  if (list.loading && !data) return <SkeletonRows />;
  if (list.error && !data) return <ErrorState message={list.error} onRetry={list.reload} />;
  return (
    <>
      {message && <Notice tone="ok">{message}</Notice>}
      <div className="toolbar pk-toolbar">
        {keepsSome && (
          <button type="button" className="btn btn-filled" onClick={() => setAdding(true)}>
            {pk.add}
          </button>
        )}
        <TextField name="search" type="search" label={pk.search} hint={pk.searchHint} value={words} onChange={setWords} />
        {keepsSome && (
          <label className="check">
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> {pk.showArchived}
          </label>
        )}
      </div>
      {counts.length > 1 && (
        <div className="filter-chips" role="group" aria-label={pk.categoriesLabel}>
          <button type="button" className="chip" aria-pressed={!category} onClick={() => setCategory('')}>
            {pk.allCategories}
            <span className="chip-count">{found.length}</span>
          </button>
          {counts.map(([key, c]) => (
            <button key={key} type="button" className="chip" aria-pressed={category === key} onClick={() => setCategory(key)}>
              {c.label}
              <span className="chip-count">{c.n}</span>
            </button>
          ))}
        </div>
      )}
      {!data?.items.length ? (
        <EmptyState icon="print" title={pk.none} message={keepsSome ? pk.noneManage : pk.noneHint} />
      ) : !shown.length ? (
        <EmptyState icon="print" title={pk.noneFound} message={pk.noneFoundHint} />
      ) : (
        <ul className="pk-grid">
          {shown.map((i) => (
            <Card key={`${i.kit}:${i.id}`} orgId={orgId} item={i} />
          ))}
        </ul>
      )}
      {adding && data && <ItemDialog orgId={orgId} list={data} item={null} onClose={() => setAdding(false)} onDone={() => changed(pk.saved)} />}
      {open && data && <ItemWindow key={`${open.kit}:${open.id}`} orgId={orgId} list={data} item={open} onClose={closeItem} onChanged={changed} />}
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
      <Gallery key={org.id} orgId={org.id} />
    </>
  );
}
