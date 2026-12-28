// Branch work → Assets → one asset (docs/BRANCH_OPS.md §4): its details, who holds it, its documents and its history,
// and what the person may do now: change it, hand it out or take it back (with its condition), move it to another
// branch, send it for repair and have it back, log a repair, or dispose of it with a reason. Server: functions/src/assets.
import { Fragment, type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can as allowedTo } from '../../auth/claims';
import {
  addAssetDocument,
  type Asset,
  type AssetDocument,
  assetEmployees,
  type Condition,
  CONDITIONS,
  disposeAsset,
  DOCUMENT_KINDS,
  type DocumentKind,
  fetchAssetDocument,
  getAsset,
  handOutAsset,
  moveAsset,
  removeAssetDocument,
  repairAsset,
  takeBackAsset,
} from '../../data/assets';
import { inUse, moduleStateAt } from '../../data/modules';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { viewFiles } from '../../shared/fileView';
import { money, when } from '../../shared/format';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { ar } from '../../strings/assets';
import { Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords, FileField, fileTypeOk, paiseOf } from '../cash/parts';
import { AssetTasks } from '../upkeep/AssetTasks';
import { AssetBadge, AssetDialog } from './AssetsPage';

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const conditionOptions = CONDITIONS.map((c) => ({ value: c, label: ar.condition[c] }));

function HandOutDialog({ orgId, asset, onClose, onDone }: { orgId: string; asset: Asset; onClose: () => void; onDone: () => void }) {
  const staff = useAsync(() => assetEmployees(orgId, asset.branchId), [orgId, asset.branchId]);
  const [employeeId, setEmployeeId] = useState('');
  const [condition, setCondition] = useState<Condition>(asset.condition);
  const [note, setNote] = useState('');
  const list = staff.data ?? [];
  const chosen = employeeId || list[0]?.employeeId || '';
  const { busy, error, issues, submit } = useSubmit(async () => {
    if (!chosen) return;
    await handOutAsset(orgId, asset.assetId, chosen, condition, note.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={ar.handOutTitle(asset.tag)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        {staff.loading && !staff.data ? (
          <SkeletonRows rows={2} />
        ) : staff.error && !staff.data ? (
          <ErrorState message={staff.error} onRetry={staff.reload} />
        ) : !list.length ? (
          <p className="muted">{ar.employeeNone}</p>
        ) : (
          <SelectField
            name="employeeId"
            label={ar.employee}
            value={chosen}
            onChange={setEmployeeId}
            options={list.map((e) => ({ value: e.employeeId, label: e.code ? `${e.name} (${e.code})` : e.name }))}
          />
        )}
        <SelectField name="condition" label={ar.conditionNow} value={condition} onChange={setCondition} options={conditionOptions} />
        <TextArea name="note" label={ar.note} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ar.handOut} onCancel={onClose} disabled={!chosen} />
      </Form>
    </Dialog>
  );
}

function TakeBackDialog({ orgId, asset, onClose, onDone }: { orgId: string; asset: Asset; onClose: () => void; onDone: () => void }) {
  const [condition, setCondition] = useState<Condition>(asset.condition);
  const [note, setNote] = useState('');
  const { busy, error, issues, submit } = useSubmit(async () => {
    await takeBackAsset(orgId, asset.assetId, condition, note.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={ar.takeBackTitle(asset.tag)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        {asset.holder && <p className="muted">{ar.holder(asset.holder.name, dayWords(asset.holder.since))}</p>}
        <SelectField name="condition" label={ar.conditionNow} value={condition} onChange={setCondition} options={conditionOptions} />
        <TextArea name="note" label={ar.note} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ar.takeBack} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function MoveDialog({ orgId, asset, targets, onClose, onDone }: { orgId: string; asset: Asset; targets: { id: string; name: string }[]; onClose: () => void; onDone: () => void }) {
  const [to, setTo] = useState(targets[0]?.id ?? '');
  const [note, setNote] = useState('');
  const { busy, error, issues, submit } = useSubmit(async () => {
    if (!to) return;
    await moveAsset(orgId, asset.assetId, to, note.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={ar.moveTitle(asset.tag)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        {targets.length ? (
          <SelectField name="toBranchId" label={ar.toBranch} value={to} onChange={setTo} options={targets.map((b) => ({ value: b.id, label: b.name }))} />
        ) : (
          <p className="muted">{ar.noOtherBranch}</p>
        )}
        <TextArea name="note" label={ar.note} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ar.move} onCancel={onClose} disabled={!to} />
      </Form>
    </Dialog>
  );
}

/** SENT: off for repair (where and why); BACK: returned from it; FIXED: a repair done where it stands. */
function RepairDialog({ orgId, asset, step, onClose, onDone }: { orgId: string; asset: Asset; step: 'SENT' | 'BACK' | 'FIXED'; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [cost, setCost] = useState('');
  const [condition, setCondition] = useState<Condition>(asset.condition);
  const [touched, setTouched] = useState(false);
  const costMinor = cost.trim() ? paiseOf(cost) : null;
  const errors = {
    note: step === 'BACK' || note.trim().length >= 3 ? undefined : step === 'SENT' ? ar.repairNoteError : ar.repairFixedError,
    cost: cost.trim() && costMinor === null ? ar.priceError : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await repairAsset(orgId, asset.assetId, { step, note: note.trim(), costMinor: step === 'SENT' ? null : costMinor, condition: step === 'SENT' ? null : condition });
    onDone();
    onClose();
  });
  const label = step === 'SENT' ? ar.sendRepair : step === 'BACK' ? ar.backRepair : ar.logRepair;
  return (
    <Dialog title={ar.repairTitle(asset.tag)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <TextArea
          name="note"
          label={step === 'SENT' ? ar.repairSentNote : step === 'BACK' ? ar.repairBackNote : ar.repairNote}
          value={note}
          onChange={setNote}
          error={touched ? errors.note : undefined}
        />
        {step !== 'SENT' && (
          <>
            <TextField name="costMinor" label={ar.repairCost} value={cost} onChange={setCost} error={touched ? errors.cost : undefined} />
            <SelectField name="condition" label={ar.conditionNow} value={condition} onChange={setCondition} options={conditionOptions} />
          </>
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={label} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function DisposeDialog({ orgId, asset, onClose, onDone }: { orgId: string; asset: Asset; onClose: () => void; onDone: () => void }) {
  const [on, setOn] = useState(todayIST());
  const [reason, setReason] = useState('');
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState(false);
  const valueMinor = value.trim() ? paiseOf(value) : null;
  const errors = {
    on: isDay(on) && on <= todayIST() ? undefined : ar.purchaseDateError,
    reason: reason.trim().length >= 3 ? undefined : ar.disposeReasonError,
    value: value.trim() && valueMinor === null ? ar.priceError : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await disposeAsset(orgId, asset.assetId, { on, reason: reason.trim(), valueMinor });
    onDone();
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={ar.disposeTitle(asset.tag)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{ar.disposeBody}</p>
        <TextField name="on" label={ar.disposeOn} type="date" value={on} onChange={setOn} error={err('on')} />
        <TextArea name="reason" label={ar.disposeReason} value={reason} onChange={setReason} error={err('reason')} />
        <TextField name="valueMinor" label={ar.disposeValue} value={value} onChange={setValue} error={err('value')} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ar.dispose} onCancel={onClose} danger />
      </Form>
    </Dialog>
  );
}

function DocumentDialog({ orgId, asset, onClose, onDone }: { orgId: string; asset: Asset; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState<DocumentKind>('INVOICE');
  const [file, setFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const problem = !file || !fileTypeOk(file) ? ar.documentNeeded : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (problem || !file) return;
    await addAssetDocument(orgId, asset.assetId, kind, file);
    onDone();
    onClose();
  });
  return (
    <Dialog title={ar.documentTitle} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <SelectField name="kind" label={ar.documentKindLabel} value={kind} onChange={setKind} options={DOCUMENT_KINDS.map((k) => ({ value: k, label: ar.documentKind[k] }))} />
        <FileField name="file.content" label={ar.documentFile} hint={ar.documentHint} file={file} onChange={setFile} error={touched ? problem : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ar.addDocument} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function RemoveDocumentDialog({ orgId, asset, doc, onClose, onDone }: { orgId: string; asset: Asset; doc: AssetDocument; onClose: () => void; onDone: () => void }) {
  const { busy, error, submit } = useSubmit(async () => {
    await removeAssetDocument(orgId, asset.assetId, doc.documentId);
    onDone();
    onClose();
  });
  return (
    <Dialog title={ar.removeTitle(doc.fileName)} onClose={onClose} busy={busy} narrow>
      <form onSubmit={submit} noValidate>
        <p className="muted">{ar.removeBody}</p>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ar.remove} onCancel={onClose} danger />
      </form>
    </Dialog>
  );
}

type Open = 'edit' | 'handOut' | 'takeBack' | 'move' | 'SENT' | 'BACK' | 'FIXED' | 'dispose' | 'document' | null;

export function AssetPage() {
  const { assetId = '' } = useParams();
  const { claims } = useAuth();
  const { org, branchName, myBranches, modules } = useWorkspace();
  const one = useAsync(() => (org ? getAsset(org.id, assetId) : Promise.resolve(null)), [org?.id, assetId]);
  const [open, setOpen] = useState<Open>(null);
  const [removing, setRemoving] = useState<AssetDocument | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const opening = useAction();
  if (!org) return <NoOrgState />;
  if (one.loading && !one.data) return <SkeletonRows />;
  const data = one.data;
  if (!data) return <ErrorState message={one.error ?? ar.notFound} onRetry={one.reload} />;
  const { asset, can } = data;
  const after = (note: string) => {
    setDone(note);
    one.reload();
  };
  const close = () => setOpen(null);
  const targets = myBranches.filter((b) => b.id !== asset.branchId && allowedTo(claims, 'assets.manage', org.id, b.id)).map((b) => ({ id: b.id, name: b.name }));
  const p = asset.purchase;
  // One of the organization's vendors links to Purchasing's vendor list, for those who see it at the asset's branch.
  // Its facility tasks, for those who work on the branch's tasks where they are on (docs/FACILITY.md).
  const facilityTasks =
    inUse(moduleStateAt(modules, 'upkeep', asset.branchId)) && (allowedTo(claims, 'upkeep.work', org.id, asset.branchId) || allowedTo(claims, 'upkeep.manage', org.id, asset.branchId));
  const vendorSeen = !!p.vendorId && inUse(moduleStateAt(modules, 'purchasing', asset.branchId)) && allowedTo(claims, 'purchasing.view', org.id, asset.branchId);
  const fields: [string, ReactNode][] = [
    [ar.categoryLabel, ar.category[asset.category]],
    [ar.make, [asset.make, asset.model].filter(Boolean).join(' ') || null],
    [ar.serial, asset.serial || null],
    [ar.colBranch, branchName(asset.branchId)],
    [ar.colHolder, asset.holder ? ar.holder(asset.holder.name, dayWords(asset.holder.since)) : null],
    [ar.conditionLabel, ar.condition[asset.condition]],
    [ar.purchaseDate, p.date ? dayWords(p.date) : null],
    [ar.pricePaid, p.priceMinor ? money(p.priceMinor) : null],
    [ar.vendor, p.vendorName ? vendorSeen ? <Link to={`${paths.adminFinance}?tab=vendors&vendor=${encodeURIComponent(p.vendorId ?? '')}`}>{p.vendorName}</Link> : p.vendorName : null],
    [ar.invoiceNumber, p.invoiceNumber || null],
    [ar.warrantyUntil, asset.warrantyUntil ? `${dayWords(asset.warrantyUntil)}${asset.warrantyEndingSoon ? ` · ${ar.endingSoon}` : ''}` : null],
    [ar.amcUntil, asset.amcUntil ? `${dayWords(asset.amcUntil)}${asset.amcEndingSoon ? ` · ${ar.endingSoon}` : ''}` : null],
    [ar.notes, asset.notes ? <span className="note-text">{asset.notes}</span> : null],
  ];
  const openDocument = (documentId: string) => {
    const shown = data.documents.map((d) => ({ key: d.documentId, name: `${asset.tag} · ${d.fileName}`, load: () => fetchAssetDocument(org.id, asset.assetId, d.documentId) }));
    const at = shown.findIndex((d) => d.key === documentId);
    void opening.run(() => viewFiles([...shown.slice(at), ...shown.slice(0, at)]), documentId);
  };
  const actions: [Exclude<Open, null>, boolean, string, boolean?][] = [
    ['handOut', can.handOut, ar.handOut, true],
    ['takeBack', can.takeBack, ar.takeBack, true],
    ['BACK', can.backFromRepair, ar.backRepair, true],
    ['edit', can.edit, ar.edit],
    ['move', can.move, ar.move],
    ['SENT', can.sendForRepair, ar.sendRepair],
    ['FIXED', can.logRepair, ar.logRepair],
    ['dispose', can.dispose, ar.dispose],
  ];
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <p className="muted small">
            <Link to={paths.opsAssets}>{ar.back}</Link>
          </p>
          <h1>
            {asset.tag} <AssetBadge status={asset.status} />
          </h1>
          <p className="muted">
            {asset.name} · {branchName(asset.branchId)}
          </p>
        </div>
        <div className="toolbar">
          {actions
            .filter(([, allowed]) => allowed)
            .map(([key, , label, main]) => (
              <button key={key} type="button" className={main ? 'btn btn-filled' : 'btn btn-outlined'} onClick={() => setOpen(key)}>
                {label}
              </button>
            ))}
        </div>
      </header>
      {done && <Notice tone="ok">{done}</Notice>}
      {opening.error && <Notice tone="error">{opening.error}</Notice>}
      {data.writtenOff && !asset.disposal && <Notice tone="warn">{ar.writtenOff(data.writtenOff.name, data.writtenOff.note)}</Notice>}
      {asset.disposal && (
        <Notice tone="warn">
          {ar.disposal(dayWords(asset.disposal.on), asset.disposal.reason)}
          {asset.disposal.valueMinor ? ` · ${ar.disposalValue(money(asset.disposal.valueMinor))}` : ''}
        </Notice>
      )}
      <section className="card" aria-labelledby="asset-details">
        <h2 id="asset-details" className="h3">
          {ar.details}
        </h2>
        <dl className="facts">
          {fields
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <Fragment key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </Fragment>
            ))}
        </dl>
      </section>
      <section className="card" aria-labelledby="asset-documents">
        <div className="page-header-row">
          <h2 id="asset-documents" className="h3">
            {ar.documents}
          </h2>
          {can.documents && (
            <button type="button" className="btn btn-outlined" onClick={() => setOpen('document')}>
              {ar.addDocument}
            </button>
          )}
        </div>
        {data.documents.length ? (
          <ul className="plain-list">
            {data.documents.map((d) => (
              <li key={d.documentId}>
                <button
                  type="button"
                  className="btn btn-text"
                  onClick={() => openDocument(d.documentId)}
                  disabled={opening.pending === d.documentId}
                  aria-label={ar.openDocument(ar.documentKind[d.kind], d.fileName)}
                >
                  {ar.documentKind[d.kind]}: {d.fileName}
                </button>{' '}
                <span className="muted small">{d.by}</span>
                {can.documents && (
                  <>
                    {' '}
                    <button type="button" className="btn btn-text" onClick={() => setRemoving(d)} aria-label={ar.removeDocument(d.fileName)}>
                      {ar.remove}
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">{ar.noDocuments}</p>
        )}
      </section>
      <section className="card" aria-labelledby="asset-history">
        <h2 id="asset-history" className="h3">
          {ar.history}
        </h2>
        {data.events.length ? (
          <ol className="plain-list">
            {data.events.map((e) => (
              <li key={e.eventId}>
                <strong>{ar.event[e.kind]}</strong>
                {e.name && ` · ${e.name}`}
                {e.fromBranchId && e.toBranchId && ` · ${ar.eventMoved(branchName(e.fromBranchId), branchName(e.toBranchId))}`}
                {e.condition && ` · ${ar.condition[e.condition]}`}
                {e.costMinor ? ` · ${ar.eventCost(money(e.costMinor))}` : ''}
                {e.note && <div className="note-text">{e.note}</div>}
                <div className="muted small">{ar.eventBy(e.by, e.at ? when(e.at) : '—')}</div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted">{ar.noHistory}</p>
        )}
      </section>
      {facilityTasks && <AssetTasks orgId={org.id} assetId={asset.assetId} />}
      {open === 'edit' && <AssetDialog orgId={org.id} branchId={asset.branchId} existing={asset} onClose={close} onSaved={(r) => after(ar.saved(r.tag))} />}
      {open === 'handOut' && <HandOutDialog orgId={org.id} asset={asset} onClose={close} onDone={() => after(ar.handedOut)} />}
      {open === 'takeBack' && <TakeBackDialog orgId={org.id} asset={asset} onClose={close} onDone={() => after(ar.takenBack)} />}
      {open === 'move' && <MoveDialog orgId={org.id} asset={asset} targets={targets} onClose={close} onDone={() => after(ar.moved)} />}
      {(open === 'SENT' || open === 'BACK' || open === 'FIXED') && <RepairDialog orgId={org.id} asset={asset} step={open} onClose={close} onDone={() => after(ar.repairSaved)} />}
      {open === 'dispose' && <DisposeDialog orgId={org.id} asset={asset} onClose={close} onDone={() => after(ar.disposed)} />}
      {open === 'document' && <DocumentDialog orgId={org.id} asset={asset} onClose={close} onDone={() => after(ar.documentAdded)} />}
      {removing && <RemoveDocumentDialog orgId={org.id} asset={asset} doc={removing} onClose={() => setRemoving(null)} onDone={() => after(ar.documentRemoved)} />}
    </>
  );
}
