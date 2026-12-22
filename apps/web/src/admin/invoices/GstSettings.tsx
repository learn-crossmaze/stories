// Master control → GST invoices (docs/INVOICES.md §3): the organization's GST registration (legal name, GSTIN, state,
// address, the invoice and credit note series), the SAC and rate of each kind of charge, whether plan prices include
// GST, and the branches registered on a GSTIN of their own. No GSTIN: payments get receipts only. Server:
// functions/src/invoices/settings.ts.
import { useState } from 'react';

import {
  CHARGE_KINDS,
  type ChargeKind,
  type ChargeTax,
  GSTIN_SHAPE,
  invoiceSettings,
  type InvoiceSettings,
  type Registration,
  saveBranchRegistration,
  saveInvoiceSettings,
  SERIES_SHAPE,
} from '../../data/invoices';
import { PageTitle } from '../../shared/pageTitle';
import { STATE_CODES, stateName } from '../../shared/states';
import { ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { iv } from '../../strings/invoices';
import { Dialog, DialogActions, Form, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { SourceBadge } from '../components/override';
import { useWorkspace } from '../Workspace';

const BLANK: Registration = { legalName: '', gstin: '', stateCode: 'KA', address: '', invoiceSeries: 'INV/', creditNoteSeries: 'CN/' };
const stateOptions = STATE_CODES.map((value) => ({ value, label: stateName(value) }));

/**
 * What is wrong with each field of a registration (shown once the person has tried to save). The server checks the
 * GSTIN's check character and that its first two digits name the state chosen, and says so at those fields.
 */
function registrationErrors(r: Registration) {
  const gstin = r.gstin.trim().toUpperCase();
  return {
    legalName: r.legalName.trim().length < 2 ? iv.nameError : undefined,
    gstin: GSTIN_SHAPE.test(gstin) ? undefined : iv.gstinError,
    invoiceSeries: SERIES_SHAPE.test(r.invoiceSeries) ? undefined : iv.seriesError,
    creditNoteSeries: !SERIES_SHAPE.test(r.creditNoteSeries) ? iv.seriesError : r.creditNoteSeries === r.invoiceSeries ? iv.seriesSame : undefined,
  };
}

function RegistrationFields({ value, onChange, touched }: { value: Registration; onChange: (r: Registration) => void; touched: boolean }) {
  const e = registrationErrors(value);
  const set = (change: Partial<Registration>) => onChange({ ...value, ...change });
  return (
    <>
      <TextField
        name="registration.legalName"
        label={iv.legalName}
        hint={iv.legalNameHint}
        value={value.legalName}
        onChange={(legalName) => set({ legalName })}
        error={touched ? e.legalName : undefined}
      />
      <TextField name="registration.gstin" label={iv.gstin} hint={iv.gstinHint} value={value.gstin} onChange={(gstin) => set({ gstin: gstin.toUpperCase() })} error={touched ? e.gstin : undefined} />
      <SelectField name="registration.stateCode" label={iv.state} hint={iv.stateHint} value={value.stateCode} onChange={(stateCode) => set({ stateCode })} options={stateOptions} />
      <TextField name="registration.address" label={iv.address} value={value.address} onChange={(address) => set({ address })} />
      <TextField
        name="registration.invoiceSeries"
        label={iv.invoiceSeries}
        hint={iv.seriesHint}
        value={value.invoiceSeries}
        onChange={(invoiceSeries) => set({ invoiceSeries: invoiceSeries.toUpperCase() })}
        error={touched ? e.invoiceSeries : undefined}
      />
      <TextField
        name="registration.creditNoteSeries"
        label={iv.creditNoteSeries}
        value={value.creditNoteSeries}
        onChange={(creditNoteSeries) => set({ creditNoteSeries: creditNoteSeries.toUpperCase() })}
        error={touched ? e.creditNoteSeries : undefined}
      />
    </>
  );
}

const registrationOk = (r: Registration) => !Object.values(registrationErrors(r)).some(Boolean);
const clean = (r: Registration): Registration => ({ ...r, legalName: r.legalName.trim(), gstin: r.gstin.trim().toUpperCase(), address: r.address.trim() });

function OrgForm({ orgId, settings, onSaved }: { orgId: string; settings: InvoiceSettings; onSaved: () => void }) {
  const [registered, setRegistered] = useState(settings.registration !== null);
  const [reg, setReg] = useState<Registration>(settings.registration ?? BLANK);
  const [charges, setCharges] = useState<Record<ChargeKind, { sac: string; rate: string }>>(
    () => Object.fromEntries(CHARGE_KINDS.map((k) => [k, { sac: settings.charges[k].sac, rate: String(settings.charges[k].ratePercent) }])) as Record<ChargeKind, { sac: string; rate: string }>,
  );
  const [included, setIncluded] = useState(settings.pricesIncludeTax);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const chargeErrors = (k: ChargeKind) => {
    const rate = Number(charges[k].rate);
    return {
      sac: /^\d{4,8}$/.test(charges[k].sac.trim()) ? undefined : iv.sacError,
      rate: charges[k].rate.trim() !== '' && Number.isFinite(rate) && rate >= 0 && rate <= 28 ? undefined : iv.rateError,
    };
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    setSaved(null);
    if ((registered && !registrationOk(reg)) || CHARGE_KINDS.some((k) => Object.values(chargeErrors(k)).some(Boolean))) return;
    const out = Object.fromEntries(CHARGE_KINDS.map((k) => [k, { sac: charges[k].sac.trim(), ratePercent: Number(charges[k].rate) } satisfies ChargeTax])) as Record<ChargeKind, ChargeTax>;
    const r = await saveInvoiceSettings(orgId, { registration: registered ? clean(reg) : null, charges: out, pricesIncludeTax: included });
    setSaved(r.on ? iv.savedOn : iv.savedOff);
    onSaved();
  });
  return (
    <section className="card" aria-labelledby="gst-org">
      <h2 id="gst-org">{iv.orgTitle}</h2>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <label className="check span-2">
          <input type="checkbox" checked={registered} onChange={(e) => setRegistered(e.target.checked)} /> {iv.hasGstin}
        </label>
        <p className="muted small span-2">{iv.hasGstinHint}</p>
        {registered && <RegistrationFields value={reg} onChange={setReg} touched={touched} />}
        <fieldset className="span-2">
          <legend>{iv.chargesTitle}</legend>
          <p className="muted small">{iv.chargesHint}</p>
          <div className="form-grid">
            {CHARGE_KINDS.map((k) => {
              const e = chargeErrors(k);
              return (
                <div key={k} className="span-2 form-grid">
                  <TextField
                    name={`charges.${k}.sac`}
                    label={iv.sac(k)}
                    value={charges[k].sac}
                    onChange={(sac) => setCharges((c) => ({ ...c, [k]: { ...c[k], sac } }))}
                    error={touched ? e.sac : undefined}
                  />
                  <TextField
                    name={`charges.${k}.ratePercent`}
                    label={iv.rate(k)}
                    type="number"
                    value={charges[k].rate}
                    onChange={(rate) => setCharges((c) => ({ ...c, [k]: { ...c[k], rate } }))}
                    error={touched ? e.rate : undefined}
                  />
                </div>
              );
            })}
          </div>
        </fieldset>
        <label className="check span-2">
          <input type="checkbox" checked={included} onChange={(e) => setIncluded(e.target.checked)} /> {iv.pricesIncludeTax}
        </label>
        <p className="muted small span-2">{iv.pricesIncludeTaxHint}</p>
        <div className="span-2">
          <FormError error={error} />
          {saved && <Notice tone="ok">{saved}</Notice>}
          <button type="submit" className="btn btn-filled" disabled={busy}>
            {busy ? t.saving : iv.save}
          </button>
        </div>
      </Form>
    </section>
  );
}

function BranchDialog({ orgId, branch, own, onClose, onSaved }: { orgId: string; branch: { id: string; name: string }; own: Registration | undefined; onClose: () => void; onSaved: () => void }) {
  const [hasOwn, setHasOwn] = useState(own !== undefined);
  const [reg, setReg] = useState<Registration>(own ?? BLANK);
  const [touched, setTouched] = useState(false);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (hasOwn && !registrationOk(reg)) return;
    await saveBranchRegistration(orgId, branch.id, hasOwn ? clean(reg) : null);
    onSaved();
    onClose();
  });
  return (
    <Dialog title={iv.branchTitle(branch.name)} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <label className="check">
          <input type="checkbox" checked={hasOwn} onChange={(e) => setHasOwn(e.target.checked)} disabled={busy} /> {iv.branchOwn}
        </label>
        <p className="muted small">{iv.branchOwnHint}</p>
        {hasOwn && <RegistrationFields value={reg} onChange={setReg} touched={touched} />}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

export function GstSettingsPage() {
  const { org, branches } = useWorkspace();
  const data = useAsync(() => (org ? invoiceSettings(org.id) : Promise.resolve(null)), [org?.id]);
  const [editing, setEditing] = useState<string | null>(null);
  if (!org) return <NoOrgState />;
  const d = data.data;
  const active = branches.filter((b) => b.status === 'ACTIVE');
  const editingBranch = active.find((b) => b.id === editing);
  return (
    <>
      <header className="page-header">
        <PageTitle>{iv.settingsTitle}</PageTitle>
        <p className="muted">{iv.settingsIntro}</p>
      </header>
      {data.loading && !d ? (
        <SkeletonRows />
      ) : !d ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : (
        <>
          <OrgForm key={JSON.stringify(d.registration) + JSON.stringify(d.charges) + String(d.pricesIncludeTax)} orgId={org.id} settings={d} onSaved={data.reload} />
          {active.length > 0 && (
            <section className="section" aria-labelledby="gst-branches">
              <h2 id="gst-branches">{iv.branchesTitle}</h2>
              <p className="muted">{iv.branchesIntro}</p>
              <TableWrap label={iv.branchesTitle}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{iv.colBranch}</th>
                      <th scope="col">{iv.colRegistration}</th>
                      <th scope="col">
                        <span className="sr-only">{iv.colActions}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {active.map((b) => {
                      const own = d.branches[b.id];
                      const used = own ?? d.registration;
                      return (
                        <tr key={b.id}>
                          <td>{b.name}</td>
                          <td>
                            {used ? <span className="mono">{used.gstin}</span> : iv.noGstin} {used && <SourceBadge from={own ? 'branch' : 'org'} />}
                          </td>
                          <td className="cell-actions">
                            {d.canConfigure && (
                              <button type="button" className="btn btn-text" onClick={() => setEditing(b.id)} aria-label={iv.setBranch(b.name)}>
                                {t.edit}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            </section>
          )}
          {editingBranch && <BranchDialog orgId={org.id} branch={editingBranch} own={d.branches[editingBranch.id]} onClose={() => setEditing(null)} onSaved={data.reload} />}
        </>
      )}
    </>
  );
}
