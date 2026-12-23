// Purchases & payments → Vendors (docs/PURCHASING.md §2): the organisation's vendors, for every branch, with their
// phone, PAN and GSTIN, payment terms, bank account by its last digits only, the work they do and their documents
// (cancelled cheque, PAN card, GST certificate). Those who manage purchasing for all branches add and change them;
// those who see purchasing for all branches read every detail here, everyone else their names, terms and status (D52).
// "Only vendors with details missing" lists those still to complete. Server: functions/src/purchasing/vendors.ts.
import { useState } from 'react';

import {
  type Address,
  listVendors,
  openVendorDocument,
  removeVendorDocument,
  saveVendor,
  saveVendorDocument,
  setVendorStatus,
  type Vendor,
  VENDOR_DOC_KINDS,
  type VendorDocKind,
  type VendorSummary,
} from '../../data/purchasing';
import { PhoneLink } from '../../shared/PhoneLink';
import { Badge, EmptyState, ErrorState, Icon, makeStatusBadge, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { fi } from '../../strings/finance';
import { pu } from '../../strings/purchasing';
import { Dialog, Form, FormError, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { dayWords, FileField, fileTypeOk } from '../cash/parts';

/** A PAN: five letters, four digits, a letter. */
const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;

const VendorBadge = makeStatusBadge<Vendor['status']>({ ACTIVE: 'ok', INACTIVE: 'muted' }, pu.vendorStatus as Record<Vendor['status'], string>);

const NO_ADDRESS: Address = { line1: '', line2: '', city: '', state: '', postalCode: '' };

/** A new vendor, or changes to one. The account number is never shown: left empty, the one saved stays. */
export function VendorDialog({ orgId, existing, onClose, onSaved }: { orgId: string; existing?: Vendor; onClose: () => void; onSaved: (name: string) => void }) {
  const [name, setName] = useState(existing?.name ?? '');
  const [contactName, setContactName] = useState(existing?.contactName ?? '');
  const [phone, setPhone] = useState(existing?.phone ?? '');
  const [email, setEmail] = useState(existing?.email ?? '');
  const [gstin, setGstin] = useState(existing?.gstin ?? '');
  const [terms, setTerms] = useState(String(existing?.paymentTermsDays ?? 30));
  const [withAddress, setWithAddress] = useState(!!existing?.address);
  const [address, setAddress] = useState<Address>(existing?.address ?? NO_ADDRESS);
  const [withBank, setWithBank] = useState(!!existing?.bank);
  const [bank, setBank] = useState({ accountName: existing?.bank?.accountName ?? '', bankName: existing?.bank?.bankName ?? '', ifsc: existing?.bank?.ifsc ?? '', accountNumber: '' });
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [pan, setPan] = useState(existing?.pan ?? '');
  const [nri, setNri] = useState(existing?.nri ?? false);
  const [poRequired, setPoRequired] = useState(existing?.poRequired ?? false);
  const [tags, setTags] = useState((existing?.tags ?? []).join(', '));
  const [touched, setTouched] = useState(false);
  const days = Number(terms);
  const tagList = [
    ...new Set(
      tags
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
  const panText = pan.trim().toUpperCase();
  const problems = {
    name: name.trim().length >= 2 ? undefined : pu.nameError,
    phone: phone.replace(/\D/g, '').length >= 8 ? undefined : pu.phoneError,
    terms: Number.isInteger(days) && days >= 0 && days <= 180 ? undefined : pu.paymentTermsHint,
    // Needed for a new vendor (or one that has it): a non-resident may have none.
    pan: panText ? (PAN.test(panText) ? undefined : fi.panError) : !nri && (!existing || existing.pan) ? fi.panError : undefined,
    tags: tagList.length <= 15 && tagList.every((x) => x.length <= 40) ? undefined : fi.tagsError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(problems).some(Boolean)) return;
    await saveVendor(orgId, existing?.vendorId ?? null, {
      name: name.trim(),
      contactName: contactName.trim(),
      phone: phone.trim(),
      email: email.trim(),
      gstin: gstin.trim().toUpperCase(),
      address: withAddress ? address : null,
      paymentTermsDays: days,
      bank: withBank ? bank : null,
      notes: notes.trim(),
      pan: panText,
      nri,
      poRequired,
      tags: tagList,
    });
    onSaved(name.trim());
    onClose();
  });
  const err = (k: keyof typeof problems) => (touched ? problems[k] : undefined);
  const setA = (k: keyof Address) => (v: string) => setAddress((a) => ({ ...a, [k]: v }));
  const setB = (k: keyof typeof bank) => (v: string) => setBank((b) => ({ ...b, [k]: v }));
  return (
    <Dialog title={existing ? pu.editVendor(existing.name) : pu.newVendor} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="name" label={pu.vendorName} value={name} onChange={setName} error={err('name')} />
        <TextField name="contactName" label={pu.contactName} value={contactName} onChange={setContactName} />
        <TextField name="phone" label={pu.phone} hint={pu.phoneHint} type="tel" value={phone} onChange={setPhone} error={err('phone')} />
        <TextField name="email" label={pu.email} hint={pu.emailHint} type="email" value={email} onChange={setEmail} />
        <TextField name="pan" label={fi.pan} hint={fi.panHint} value={pan} onChange={setPan} error={err('pan')} />
        <TextField name="gstin" label={pu.gstin} hint={pu.gstinHint} value={gstin} onChange={setGstin} />
        <TextField name="paymentTermsDays" label={pu.paymentTerms} hint={pu.paymentTermsHint} value={terms} onChange={setTerms} error={err('terms')} />
        <div className="span-2">
          <label className="check">
            <input type="checkbox" checked={nri} onChange={(e) => setNri(e.target.checked)} aria-describedby="vendor-nri-hint" /> {fi.nri}
          </label>
          <p id="vendor-nri-hint" className="small muted">
            {fi.nriHint}
          </p>
        </div>
        <div className="span-2">
          <label className="check">
            <input type="checkbox" checked={poRequired} onChange={(e) => setPoRequired(e.target.checked)} aria-describedby="vendor-po-hint" /> {fi.poRequired}
          </label>
          <p id="vendor-po-hint" className="small muted">
            {fi.poRequiredHint}
          </p>
        </div>
        <div className="span-2">
          <TextField name="tags" label={fi.tags} hint={fi.tagsHint} value={tags} onChange={setTags} error={err('tags')} />
        </div>
        <label className="check span-2">
          <input type="checkbox" checked={withAddress} onChange={(e) => setWithAddress(e.target.checked)} /> {pu.withAddress}
        </label>
        {withAddress && (
          <>
            <TextField name="address.line1" label={pu.addressLine1} value={address.line1} onChange={setA('line1')} />
            <TextField name="address.line2" label={pu.addressLine2} value={address.line2} onChange={setA('line2')} />
            <TextField name="address.city" label={pu.city} value={address.city} onChange={setA('city')} />
            <TextField name="address.state" label={pu.state} value={address.state} onChange={setA('state')} />
            <TextField name="address.postalCode" label={pu.postalCode} value={address.postalCode} onChange={setA('postalCode')} />
          </>
        )}
        <label className="check span-2">
          <input type="checkbox" checked={withBank} onChange={(e) => setWithBank(e.target.checked)} /> {pu.withBank}
        </label>
        {withBank && (
          <>
            <TextField name="bank.accountName" label={pu.accountName} value={bank.accountName} onChange={setB('accountName')} />
            <TextField name="bank.bankName" label={pu.bankName} value={bank.bankName} onChange={setB('bankName')} />
            <TextField name="bank.ifsc" label={pu.ifsc} value={bank.ifsc} onChange={setB('ifsc')} />
            <TextField
              name="bank.accountNumber"
              label={pu.accountNumber}
              hint={existing?.bank ? pu.accountNumberKept(existing.bank.last4) : pu.accountNumberHint}
              value={bank.accountNumber}
              onChange={setB('accountNumber')}
              autoComplete="off"
            />
          </>
        )}
        <div className="span-2">
          <TextArea name="notes" label={pu.notes} value={notes} onChange={setNotes} rows={2} />
        </div>
        <div className="span-2">
          <FormError error={error} />
          <div className="dialog-actions">
            <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
              {t.cancel}
            </button>
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {pu.saveVendor}
            </button>
          </div>
        </div>
      </Form>
    </Dialog>
  );
}

/** A vendor's documents: each kind kept, opened, replaced or removed (those who keep the list change them). */
function VendorDocumentsDialog({ orgId, vendor, canManage, onClose, onChanged }: { orgId: string; vendor: Vendor; canManage: boolean; onClose: () => void; onChanged: (note: string) => void }) {
  const [kind, setKind] = useState<VendorDocKind | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const opening = useAction();
  const fileError = !file || !fileTypeOk(file) ? fi.docFileError : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!kind || fileError) return;
    await saveVendorDocument(orgId, vendor.vendorId, kind, file!);
    setKind(null);
    setFile(null);
    setTouched(false);
    onChanged(fi.docSaved);
  });
  return (
    <Dialog title={fi.documentsTitle(vendor.name)} onClose={onClose} busy={busy || opening.busy}>
      <p className="muted">{fi.documentsHint}</p>
      <ul className="plain-list">
        {VENDOR_DOC_KINDS.map((k) => {
          const kept = vendor.documents[k];
          const what = fi.docKind[k];
          return (
            <li key={k}>
              <strong>{what}</strong>
              <div className="small muted">{kept ? fi.docKept(kept.fileName, dayWords(kept.on)) : fi.docNone}</div>
              <div className="row">
                {kept && (
                  <button type="button" className="btn btn-text" disabled={opening.busy} onClick={() => opening.run(() => openVendorDocument(orgId, vendor.vendorId, k))}>
                    {fi.docOpen(what)}
                  </button>
                )}
                {canManage && (
                  <button type="button" className="btn btn-text" onClick={() => setKind(k)}>
                    {kept ? fi.docReplace(what) : fi.docUpload(what)}
                  </button>
                )}
                {canManage && kept && (
                  <button
                    type="button"
                    className="btn btn-text"
                    disabled={opening.busy}
                    onClick={() =>
                      opening.run(async () => {
                        await removeVendorDocument(orgId, vendor.vendorId, k);
                        onChanged(fi.docRemoved);
                      })
                    }
                  >
                    {fi.docRemove(what)}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <FormError error={opening.error} />
      {kind && (
        <Form onSubmit={submit} issues={issues}>
          <FileField name="file.content" label={`${fi.docKind[kind]}: ${fi.docFile}`} hint={fi.documentsHint} file={file} onChange={setFile} error={touched ? fileError : undefined} />
          <FormError error={error} />
          <div className="dialog-actions">
            <button type="button" className="btn btn-outlined btn-secondary" onClick={() => setKind(null)} disabled={busy}>
              {t.cancel}
            </button>
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {fi.docSave}
            </button>
          </div>
        </Form>
      )}
      {!kind && (
        <div className="dialog-actions">
          <button type="button" className="btn btn-outlined" onClick={onClose}>
            {fi.close}
          </button>
        </div>
      )}
    </Dialog>
  );
}

/** A vendor with every detail (for those who see them), or null for its summary. */
const fullOf = (v: Vendor | VendorSummary): Vendor | null => ('phone' in v ? (v as Vendor) : null);

/** Whether a vendor matches what is typed in the search box: its name, PAN, GSTIN, phone or work. */
function matches(v: Vendor | VendorSummary, q: string) {
  if (!q) return true;
  const full = fullOf(v);
  return [v.name, ...v.tags, full?.pan, full?.gstin, full?.phone, full?.contactName].some((x) => x?.toLowerCase().includes(q));
}

/**
 * The organisation's vendors, as the Vendors tab of Purchases & payments shows them: searched, those with details
 * missing, one vendor when the page's filter names one, and the inactive ones on request.
 */
export function VendorsTab({ orgId, vendorId }: { orgId: string; vendorId: string | null }) {
  const [all, setAll] = useState(false);
  const [search, setSearch] = useState('');
  const [missingOnly, setMissingOnly] = useState(false);
  const [editing, setEditing] = useState<Vendor | 'new' | null>(null);
  const [docsOf, setDocsOf] = useState<Vendor | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const list = useAsync(() => listVendors(orgId, all), [orgId, all]);
  const status = useAction();
  const q = search.trim().toLowerCase();
  const vendors: (Vendor | VendorSummary)[] = (list.data?.vendors ?? []).filter((v) => (!vendorId || v.vendorId === vendorId) && matches(v, q) && (!missingOnly || !!fullOf(v)?.missing.length));
  const canManage = !!list.data?.canManage;
  // Contact, PAN, GSTIN and bank details only for those who see purchasing for all branches.
  const details = !!list.data?.details;
  const toggle = (v: VendorSummary) =>
    status.run(async () => {
      await setVendorStatus(orgId, v.vendorId, v.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE');
      list.reload();
    });
  // The documents dialog follows the list as it reloads (a file added or removed).
  const docsVendor = docsOf ? (((list.data?.vendors ?? []).find((v) => v.vendorId === docsOf.vendorId) as Vendor | undefined) ?? docsOf) : null;
  return (
    <section className="section" aria-labelledby="vendors-heading">
      <div className="page-header-row">
        <h2 id="vendors-heading">{pu.navVendors}</h2>
        <div className="toolbar">
          {canManage && (
            <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
              <Icon name="plus" /> {pu.newVendor}
            </button>
          )}
        </div>
      </div>
      <p className="muted small">{fi.vendorsIntro}</p>
      <div className="toolbar">
        <TextField label={fi.search} hint={fi.searchHint} value={search} onChange={setSearch} type="search" />
        {details && (
          <label className="check">
            <input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} /> {fi.missingOnly}
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {pu.showInactive}
        </label>
      </div>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {list.data && !details && <p className="muted small">{pu.vendorsSummaryOnly}</p>}
      <FormError error={status.error} />
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !vendors.length ? (
        <EmptyState icon="store" title={pu.noVendors} message={pu.noVendorsHint} />
      ) : (
        <TableWrap label={pu.vendorsLabel}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{pu.colVendor}</th>
                {details && <th scope="col">{pu.colContact}</th>}
                {details && <th scope="col">{fi.colPanGstin}</th>}
                <th scope="col">{pu.colTerms}</th>
                {details && <th scope="col">{pu.colBank}</th>}
                <th scope="col">{pu.colStatus}</th>
                {details && (
                  <th scope="col">
                    <span className="sr-only">{pu.colActions}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {vendors.map((v) => {
                const full = fullOf(v);
                return (
                  <tr key={v.vendorId}>
                    <td>
                      {v.name}
                      {full?.contactName && <div className="small muted">{full.contactName}</div>}
                      <div className="row">
                        {v.nri && <Badge tone="info">{fi.nriBadge}</Badge>}
                        {v.poRequired && <Badge tone="muted">{fi.poBadge}</Badge>}
                      </div>
                      {v.tags.length > 0 && <div className="small muted">{v.tags.join(', ')}</div>}
                    </td>
                    {full && (
                      <td>
                        <PhoneLink number={full.phone} name={full.contactName || full.name} />
                        {full.email && <div className="small">{full.email}</div>}
                      </td>
                    )}
                    {full && (
                      <td className="nowrap">
                        {full.pan ?? '—'}
                        {full.gstin && <div className="small muted">{full.gstin}</div>}
                        {full.missing.length > 0 && <div className="small field-error">{fi.missingList(full.missing.map((m) => fi.missing[m]))}</div>}
                      </td>
                    )}
                    <td>{pu.termsDays(v.paymentTermsDays)}</td>
                    {full && <td className="nowrap">{full.bank ? pu.bankMasked(full.bank.bankName, full.bank.last4) : '—'}</td>}
                    <td>
                      <VendorBadge status={v.status} />
                    </td>
                    {full && (
                      <td className="row">
                        {canManage && (
                          <button type="button" className="btn btn-text" onClick={() => setEditing(full)}>
                            {full.missing.length ? fi.completeDetails : pu.edit}
                            <span className="sr-only"> {v.name}</span>
                          </button>
                        )}
                        <button type="button" className="btn btn-text" onClick={() => setDocsOf(full)}>
                          {fi.documents}
                          <span className="sr-only"> {v.name}</span>
                        </button>
                        {canManage && (
                          <button type="button" className="btn btn-text" disabled={status.busy} onClick={() => toggle(v)}>
                            {v.status === 'ACTIVE' ? pu.deactivate : pu.activate}
                            <span className="sr-only"> {v.name}</span>
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && (
        <VendorDialog
          orgId={orgId}
          existing={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setNotice(pu.vendorSaved(name));
            list.reload();
          }}
        />
      )}
      {docsVendor && (
        <VendorDocumentsDialog
          orgId={orgId}
          vendor={docsVendor}
          canManage={canManage}
          onClose={() => setDocsOf(null)}
          onChanged={(note) => {
            setNotice(note);
            list.reload();
          }}
        />
      )}
    </section>
  );
}
