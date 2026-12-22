// Master Control → Purchasing settings (docs/PURCHASING.md §4): the amounts that decide who approves a purchase order,
// how far a vendor's bill may differ before it is flagged, and the GSTIN and terms printed on every order. Server:
// functions/src/purchasing/settings.ts.
import { useState } from 'react';

import { type PurchasingSettings, purchasingSettings, savePurchasingSettings } from '../../data/purchasing';
import { money } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { pu } from '../../strings/purchasing';
import { Form, FormError, TextArea, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { paiseOrZero, rupeeText } from '../cash/parts';

const amountText = (minor: number) => rupeeText(minor) || '0';

function SettingsForm({ orgId, settings, standard, canEdit, onSaved }: { orgId: string; settings: PurchasingSettings; standard: PurchasingSettings; canEdit: boolean; onSaved: () => void }) {
  const [self, setSelf] = useState(amountText(settings.selfApproveMinor));
  const [branch, setBranch] = useState(amountText(settings.branchLimitMinor));
  const [tolerance, setTolerance] = useState(amountText(settings.billToleranceMinor));
  const [gstin, setGstin] = useState(settings.gstin);
  const [terms, setTerms] = useState(settings.terms);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const selfMinor = paiseOrZero(self);
  const branchMinor = paiseOrZero(branch);
  const toleranceMinor = paiseOrZero(tolerance);
  const errors = {
    self: selfMinor === null ? pu.priceError : branchMinor !== null && selfMinor > branchMinor ? pu.branchLimitHint : undefined,
    branch: branchMinor === null ? pu.priceError : undefined,
    tolerance: toleranceMinor === null ? pu.priceError : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    setSaved(false);
    if (Object.values(errors).some(Boolean)) return;
    await savePurchasingSettings(orgId, { selfApproveMinor: selfMinor!, branchLimitMinor: branchMinor!, billToleranceMinor: toleranceMinor!, gstin: gstin.trim().toUpperCase(), terms: terms.trim() });
    setSaved(true);
    onSaved();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <section className="card" aria-labelledby="purchasing-settings">
      <h2 id="purchasing-settings">{pu.navSettings}</h2>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField
          name="selfApproveMinor"
          label={pu.selfApprove}
          hint={`${pu.selfApproveHint} ${pu.standard(money(standard.selfApproveMinor))}`}
          value={self}
          onChange={setSelf}
          error={err('self')}
          disabled={!canEdit}
        />
        <TextField
          name="branchLimitMinor"
          label={pu.branchLimit}
          hint={`${pu.branchLimitHint} ${pu.standard(money(standard.branchLimitMinor))}`}
          value={branch}
          onChange={setBranch}
          error={err('branch')}
          disabled={!canEdit}
        />
        <TextField
          name="billToleranceMinor"
          label={pu.tolerance}
          hint={`${pu.toleranceHint} ${pu.standard(money(standard.billToleranceMinor))}`}
          value={tolerance}
          onChange={setTolerance}
          error={err('tolerance')}
          disabled={!canEdit}
        />
        <TextField name="gstin" label={pu.orgGstin} hint={pu.orgGstinHint} value={gstin} onChange={setGstin} disabled={!canEdit} />
        <div className="span-2">
          <TextArea name="terms" label={pu.terms} value={terms} onChange={setTerms} rows={3} />
        </div>
        {canEdit && (
          <div className="span-2">
            <FormError error={error} />
            {saved && <Notice tone="ok">{pu.settingsSaved}</Notice>}
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {pu.saveSettings}
            </button>
          </div>
        )}
      </Form>
    </section>
  );
}

export function PurchasingSettingsPage() {
  const { org } = useWorkspace();
  const data = useAsync(() => (org ? purchasingSettings(org.id) : Promise.resolve(null)), [org?.id]);
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{pu.navSettings}</PageTitle>
        <p className="muted">{pu.settingsIntro}</p>
      </header>
      {data.loading && !data.data ? (
        <SkeletonRows />
      ) : data.error && !data.data ? (
        <ErrorState message={data.error} onRetry={data.reload} />
      ) : data.data ? (
        <SettingsForm orgId={org.id} settings={data.data.settings} standard={data.data.standard} canEdit={data.data.canEdit} onSaved={data.reload} />
      ) : null}
    </>
  );
}
