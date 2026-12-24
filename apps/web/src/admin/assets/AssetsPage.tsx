// Branch work → Assets (docs/BRANCH_OPS.md §4): a branch's assets by status with how many are where and how many
// warranties and AMCs end soon; adding one (tagged in the organization's series on saving) or changing its details.
// Server: functions/src/assets.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { type Asset, type AssetFilter, type AssetStatus, assetVendors, CATEGORIES, type Category, type Condition, CONDITIONS, FILTERS, listAssets, saveAsset } from '../../data/assets';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ar } from '../../strings/assets';
import { Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useSubmit } from '../components/Dialog';
import { BranchOrAll, OneBranchOnly, Stat } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords, paiseOf, rupeeText } from '../cash/parts';

export const AssetBadge = makeStatusBadge<AssetStatus>({ IN_STORE: 'ok', ASSIGNED: 'info', IN_REPAIR: 'warn', DISPOSED: 'muted' }, ar.status);

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const NONE = '';

/** When its warranty and AMC end, in words. */
export const coverText = (a: Pick<Asset, 'warrantyUntil' | 'amcUntil'>) =>
  [a.warrantyUntil && `${ar.endingWhat.WARRANTY} ${dayWords(a.warrantyUntil)}`, a.amcUntil && `${ar.endingWhat.AMC} ${dayWords(a.amcUntil)}`].filter(Boolean).join(' · ') || '—';

/** A new asset at a branch, or changes to one's details (its branch changes by a move). */
export function AssetDialog({
  orgId,
  branchId,
  existing,
  onClose,
  onSaved,
}: {
  orgId: string;
  branchId: string;
  existing?: Asset;
  onClose: () => void;
  onSaved: (r: { assetId: string; tag: string }) => void;
}) {
  const vendors = useAsync(() => assetVendors(orgId, branchId).catch(() => []), [orgId, branchId]);
  const [name, setName] = useState(existing?.name ?? '');
  const [category, setCategory] = useState<Category>(existing?.category ?? 'SCANNER');
  const [make, setMake] = useState(existing?.make ?? '');
  const [model, setModel] = useState(existing?.model ?? '');
  const [serial, setSerial] = useState(existing?.serial ?? '');
  const [bought, setBought] = useState(existing?.purchase.date ?? '');
  const [price, setPrice] = useState(rupeeText(existing?.purchase.priceMinor));
  const [vendorId, setVendorId] = useState(existing?.purchase.vendorId ?? NONE);
  const [vendorName, setVendorName] = useState(existing?.purchase.vendorName ?? '');
  const [invoice, setInvoice] = useState(existing?.purchase.invoiceNumber ?? '');
  const [warranty, setWarranty] = useState(existing?.warrantyUntil ?? '');
  const [amc, setAmc] = useState(existing?.amcUntil ?? '');
  const [condition, setCondition] = useState<Condition>(existing?.condition ?? 'GOOD');
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [touched, setTouched] = useState(false);
  const priceMinor = price.trim() ? paiseOf(price) : null;
  const errors = {
    name: name.trim().length >= 2 ? undefined : ar.nameError,
    bought: bought && !(isDay(bought) && bought <= todayIST()) ? ar.purchaseDateError : undefined,
    price: price.trim() && priceMinor === null ? ar.priceError : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const r = await saveAsset(orgId, branchId, existing?.assetId ?? null, {
      name: name.trim(),
      category,
      make: make.trim(),
      model: model.trim(),
      serial: serial.trim(),
      purchase: { date: bought || null, priceMinor, vendorId: vendorId || null, vendorName: vendorId ? '' : vendorName.trim(), invoiceNumber: invoice.trim() },
      warrantyUntil: warranty || null,
      amcUntil: amc || null,
      condition,
      notes: notes.trim(),
    });
    onSaved(r);
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  const vendorOptions = [{ value: NONE, label: ar.vendorNone }, ...(vendors.data ?? []).map((v) => ({ value: v.vendorId, label: v.name }))];
  return (
    <Dialog title={existing ? ar.editTitle(existing.tag) : ar.newTitle} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <div className="span-2">
          <TextField name="name" label={ar.name} hint={ar.nameHint} value={name} onChange={setName} error={err('name')} />
        </div>
        <SelectField name="category" label={ar.categoryLabel} value={category} onChange={setCategory} options={CATEGORIES.map((c) => ({ value: c, label: ar.category[c] }))} />
        <SelectField name="condition" label={ar.conditionLabel} value={condition} onChange={setCondition} options={CONDITIONS.map((c) => ({ value: c, label: ar.condition[c] }))} />
        <TextField name="make" label={ar.make} value={make} onChange={setMake} />
        <TextField name="model" label={ar.model} value={model} onChange={setModel} />
        <TextField name="serial" label={ar.serial} value={serial} onChange={setSerial} />
        <TextField name="purchase.date" label={ar.purchaseDate} type="date" value={bought} onChange={setBought} error={err('bought')} />
        <TextField name="purchase.priceMinor" label={ar.price} value={price} onChange={setPrice} error={err('price')} />
        {(vendors.data?.length ?? 0) > 0 && <SelectField name="purchase.vendorId" label={ar.vendor} value={vendorId} onChange={setVendorId} options={vendorOptions} />}
        {!vendorId && <TextField name="purchase.vendorName" label={ar.vendorName} value={vendorName} onChange={setVendorName} />}
        <TextField name="purchase.invoiceNumber" label={ar.invoiceNumber} value={invoice} onChange={setInvoice} />
        <TextField name="warrantyUntil" label={ar.warrantyUntil} type="date" value={warranty} onChange={setWarranty} />
        <TextField name="amcUntil" label={ar.amcUntil} hint={ar.amcHint} type="date" value={amc} onChange={setAmc} />
        <div className="span-2">
          <TextArea name="notes" label={ar.notes} value={notes} onChange={setNotes} />
        </div>
        <div className="span-2">
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
        </div>
      </Form>
    </Dialog>
  );
}

function AssetTable({ list, branch }: { list: Asset[]; branch?: boolean }) {
  const { branchName } = useWorkspace();
  return (
    <TableWrap label={ar.listLabel}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{ar.colTag}</th>
            <th scope="col">{ar.colName}</th>
            {branch && <th scope="col">{t.branchColumn}</th>}
            <th scope="col">{ar.colStatus}</th>
            <th scope="col">{ar.colHolder}</th>
            <th scope="col">{ar.colWarranty}</th>
          </tr>
        </thead>
        <tbody>
          {list.map((a) => (
            <tr key={a.assetId}>
              <td className="nowrap mono">
                <Link to={paths.opsAsset(a.assetId)} aria-label={ar.open(a.tag)}>
                  {a.tag}
                </Link>
              </td>
              <td>
                {a.name}
                <div className="small muted">{[ar.category[a.category], a.make, a.model].filter(Boolean).join(' · ')}</div>
              </td>
              {branch && <td>{branchName(a.branchId)}</td>}
              <td>
                <AssetBadge status={a.status} />
              </td>
              <td>{a.holder?.name ?? '—'}</td>
              <td className="small">
                {coverText(a)}
                {(a.warrantyEndingSoon || a.amcEndingSoon) && <div className="field-error">{ar.endingSoon}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

/** One branch's assets, or (`branchId` null, "All branches", D181) every branch's, each with its branch. */
function BranchAssets({ orgId, branchId }: { orgId: string; branchId: string | null }) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<AssetFilter>('LIVE');
  const [adding, setAdding] = useState(false);
  const list = useAsync(() => listAssets(orgId, branchId, filter), [orgId, branchId, filter]);
  const rows = list.data?.assets ?? [];
  const counts = list.data?.counts;
  return (
    <section className="section" aria-labelledby="asset-list">
      <div className="page-header-row">
        <h2 id="asset-list">{ar.listLabel}</h2>
        <div className="toolbar">
          <Link className="btn btn-outlined" to={paths.opsAssetReport}>
            {ar.navReport}
          </Link>
          {list.data?.manager &&
            (branchId ? (
              <button type="button" className="btn btn-filled" onClick={() => setAdding(true)}>
                <Icon name="plus" /> {ar.add}
              </button>
            ) : (
              <OneBranchOnly>
                <Icon name="plus" /> {ar.add}
              </OneBranchOnly>
            ))}
        </div>
      </div>
      {counts && (
        <div className="stats">
          <Stat label={ar.countsInStore} value={counts.inStore} />
          <Stat label={ar.countsAssigned} value={counts.assigned} />
          <Stat label={ar.countsRepair} value={counts.inRepair} tone={counts.inRepair ? 'warn' : undefined} />
          <Stat label={ar.countsEnding} value={counts.endingSoon} tone={counts.endingSoon ? 'warn' : undefined} />
        </div>
      )}
      <div className="toolbar">
        <SelectField label={ar.show} value={filter} onChange={setFilter} options={FILTERS.map((f) => ({ value: f, label: ar.filter[f] }))} />
      </div>
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !rows.length ? (
        filter === 'LIVE' || filter === 'ALL' ? (
          <EmptyState icon="laptop" title={ar.empty} message={ar.emptyHint} />
        ) : (
          <p className="muted">{ar.emptyView}</p>
        )
      ) : (
        <AssetTable list={rows} branch={!branchId} />
      )}
      {adding && branchId && <AssetDialog orgId={orgId} branchId={branchId} onClose={() => setAdding(false)} onSaved={(r) => navigate(paths.opsAsset(r.assetId))} />}
    </section>
  );
}

export function AssetsPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{ar.nav}</PageTitle>
        <p className="muted">{ar.intro}</p>
      </header>
      <BranchOrAll>{(branchId) => <BranchAssets key={branchId ?? '*'} orgId={org.id} branchId={branchId} />}</BranchOrAll>
    </>
  );
}
