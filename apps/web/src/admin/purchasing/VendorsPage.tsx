// Purchasing → Vendors (docs/PURCHASING.md §2): the organisation's vendors, for every branch, with their phone,
// GSTIN, payment terms and bank account by its last digits only. Those who manage purchasing for all branches add and
// change them; those who see purchasing for all branches read every detail here, everyone else their names, terms and
// status (D52). Server: functions/src/purchasing/vendors.ts.
import { PageTitle } from '../../shared/pageTitle';
import { useState } from 'react';

import { type Address, listVendors, saveVendor, setVendorStatus, type Vendor, type VendorSummary } from '../../data/purchasing';
import { PhoneLink } from '../../shared/PhoneLink';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { pu } from '../../strings/purchasing';
import { Dialog, Form, FormError, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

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
  const [touched, setTouched] = useState(false);
  const days = Number(terms);
  const problems = {
    name: name.trim().length >= 2 ? undefined : pu.nameError,
    phone: phone.replace(/\D/g, '').length >= 8 ? undefined : pu.phoneError,
    terms: Number.isInteger(days) && days >= 0 && days <= 180 ? undefined : pu.paymentTermsHint,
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
        <TextField name="gstin" label={pu.gstin} hint={pu.gstinHint} value={gstin} onChange={setGstin} />
        <TextField name="paymentTermsDays" label={pu.paymentTerms} hint={pu.paymentTermsHint} value={terms} onChange={setTerms} error={err('terms')} />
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

export function VendorsPage() {
  const { org } = useWorkspace();
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState<Vendor | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const list = useAsync(() => (org ? listVendors(org.id, all) : Promise.resolve(null)), [org?.id, all]);
  const status = useAction();
  if (!org) return <NoOrgState />;
  const vendors: (Vendor | VendorSummary)[] = list.data?.vendors ?? [];
  const canManage = !!list.data?.canManage;
  // Contact, GSTIN and bank details only for those who see purchasing for all branches.
  const details = !!list.data?.details;
  const toggle = (v: VendorSummary) =>
    status.run(async () => {
      await setVendorStatus(org.id, v.vendorId, v.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE');
      list.reload();
    });
  return (
    <>
      <header className="page-header">
        <PageTitle>{pu.navVendors}</PageTitle>
        <p className="muted">{pu.vendorsIntro}</p>
      </header>
      <div className="toolbar">
        <label className="check">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {pu.showInactive}
        </label>
        {canManage && (
          <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
            <Icon name="plus" /> {pu.newVendor}
          </button>
        )}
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
                {details && <th scope="col">{pu.colGstin}</th>}
                <th scope="col">{pu.colTerms}</th>
                {details && <th scope="col">{pu.colBank}</th>}
                <th scope="col">{pu.colStatus}</th>
                {canManage && (
                  <th scope="col">
                    <span className="sr-only">{pu.colActions}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {vendors.map((v) => {
                const full = 'phone' in v ? v : null;
                return (
                  <tr key={v.vendorId}>
                    <td>
                      {v.name}
                      {full?.contactName && <div className="small muted">{full.contactName}</div>}
                    </td>
                    {full && (
                      <td>
                        <PhoneLink number={full.phone} name={full.contactName || full.name} />
                        {full.email && <div className="small">{full.email}</div>}
                      </td>
                    )}
                    {full && <td className="nowrap">{full.gstin ?? '—'}</td>}
                    <td>{pu.termsDays(v.paymentTermsDays)}</td>
                    {full && <td className="nowrap">{full.bank ? pu.bankMasked(full.bank.bankName, full.bank.last4) : '—'}</td>}
                    <td>
                      <VendorBadge status={v.status} />
                    </td>
                    {canManage && full && (
                      <td className="row">
                        <button type="button" className="btn btn-text" onClick={() => setEditing(full)}>
                          {pu.edit}
                          <span className="sr-only"> {v.name}</span>
                        </button>
                        <button type="button" className="btn btn-text" disabled={status.busy} onClick={() => toggle(v)}>
                          {v.status === 'ACTIVE' ? pu.deactivate : pu.activate}
                          <span className="sr-only"> {v.name}</span>
                        </button>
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
          orgId={org.id}
          existing={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setNotice(pu.vendorSaved(name));
            list.reload();
          }}
        />
      )}
    </>
  );
}
