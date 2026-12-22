import { useState } from 'react';

import { deliverySettings, saveDeliverySettings, type SettingsView } from '../../data/delivery';
import { services } from '../../data/services';
import { MapPinField } from '../../shared/DeliveryAddressFields';
import { toMinor } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { dt } from '../../strings/delivery';
import { FormError, SelectField, TextArea, TextField, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice } from '../components/kit';
import { useSettingsScope } from '../control/scope';
import { useWorkspace } from '../Workspace';

// Admin → Settings → Delivery, per branch (docs/DELIVERY.md §1): fee, PIN
// codes, slots, map location, and the ways books go out — own staff, other
// couriers by hand, and courier apps booked by API (Porter).

function functionUrl(path: string) {
  const { fns } = services();
  return `https://${fns.region}-${fns.app.options.projectId ?? 'PROJECT'}.cloudfunctions.net/${path}`;
}

function Form({ orgId, branchId, view, onSaved }: { orgId: string; branchId: string; view: SettingsView; onSaved: () => void }) {
  const s = view.settings;
  const [enabled, setEnabled] = useState(s.enabled);
  const [fee, setFee] = useState(String(s.feeMinor / 100));
  const [pincodes, setPincodes] = useState(s.pincodes.join(', '));
  const [slots, setSlots] = useState(s.slots.join('\n'));
  const [location, setLocation] = useState(s.location);
  const [methods, setMethods] = useState(s.methods);
  const [bands, setBands] = useState(s.feeBands.map((b) => ({ upToKm: String(b.upToKm), fee: String(b.feeMinor / 100) })));
  const [handoverCode, setHandoverCode] = useState(s.handoverCode);
  const [couriers, setCouriers] = useState(
    Object.fromEntries(view.couriers.map((c) => [c.key, { enabled: !!s.couriers[c.key]?.enabled, environment: s.couriers[c.key]?.environment ?? 'LIVE', apiKey: '' }])) as Record<
      string,
      { enabled: boolean; environment: 'LIVE' | 'TEST'; apiKey: string }
    >,
  );
  const [saved, setSaved] = useState(false);
  const { busy, error, submit } = useSubmit(async () => {
    setSaved(false);
    await saveDeliverySettings(orgId, branchId, {
      enabled,
      feeMinor: toMinor(fee || '0'),
      pincodes: pincodes
        .split(/[\s,]+/)
        .map((p) => p.trim())
        .filter(Boolean),
      slots: slots
        .split('\n')
        .map((x) => x.trim())
        .filter(Boolean),
      location,
      methods,
      feeBands: bands.filter((b) => b.upToKm.trim()).map((b) => ({ upToKm: Number(b.upToKm), feeMinor: toMinor(b.fee || '0') })),
      handoverCode,
      couriers: Object.fromEntries(Object.entries(couriers).map(([k, c]) => [k, { ...c, apiKey: c.apiKey.trim() }])),
    });
    setCouriers((x) => Object.fromEntries(Object.entries(x).map(([k, c]) => [k, { ...c, apiKey: '' }])));
    setSaved(true);
    onSaved();
  });
  return (
    <form onSubmit={submit} noValidate>
      <section className="card">
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> {dt.enabled}
        </label>
        <div className="form-grid">
          <TextField label={dt.feeLabel} value={fee} onChange={setFee} hint={dt.feeHint} type="number" />
          <TextField label={dt.pincodes} value={pincodes} onChange={setPincodes} hint={dt.pincodesHint} />
          <TextArea label={dt.slots} value={slots} onChange={setSlots} rows={3} hint={dt.slotsHint} />
          <MapPinField label={dt.location} hint={dt.locationHint} value={location} onChange={setLocation} />
        </div>
      </section>
      <section className="card">
        <h2>{dt.bands}</h2>
        <p className="muted small">{dt.bandsHint}</p>
        {bands.length > 0 && !location && <Notice tone="warn">{dt.bandsNeedLocation}</Notice>}
        {bands.length > 0 && !view.maps && <Notice tone="warn">{dt.bandsMapsOff}</Notice>}
        {bands.map((b, i) => (
          <div key={i} className="form-grid">
            <TextField label={dt.bandUpTo} type="number" value={b.upToKm} onChange={(upToKm) => setBands(bands.map((x, j) => (j === i ? { ...x, upToKm } : x)))} />
            <TextField label={dt.bandFee} type="number" value={b.fee} onChange={(fee) => setBands(bands.map((x, j) => (j === i ? { ...x, fee } : x)))} />
            <button type="button" className="btn btn-text danger" onClick={() => setBands(bands.filter((_, j) => j !== i))}>
              {dt.removeBand(Number(b.upToKm) || 0)}
            </button>
          </div>
        ))}
        {bands.length < 10 && (
          <button type="button" className="btn btn-tonal" onClick={() => setBands([...bands, { upToKm: '', fee: '' }])}>
            {dt.addBand}
          </button>
        )}
        <h3 className="form-section">{dt.handoverCode}</h3>
        <label className="check">
          <input type="checkbox" checked={handoverCode} onChange={(e) => setHandoverCode(e.target.checked)} /> {dt.handoverCode}
        </label>
        <p className="muted small">{dt.handoverCodeHint}</p>
      </section>
      <section className="card">
        <h2>{dt.ways}</h2>
        <label className="check">
          <input type="checkbox" checked={methods.OWN} onChange={(e) => setMethods({ ...methods, OWN: e.target.checked })} /> {dt.own}
        </label>
        <label className="check">
          <input type="checkbox" checked={methods.MANUAL} onChange={(e) => setMethods({ ...methods, MANUAL: e.target.checked })} /> {dt.manual}
        </label>
        <h3 className="form-section">{dt.couriers}</h3>
        <p className="muted small">{dt.courierIntro}</p>
        {view.secretsUnreadable && <Notice tone="warn">{dt.secretsUnreadable}</Notice>}
        {view.couriers.map((c) => {
          const cur = couriers[c.key];
          const set = (patch: Partial<typeof cur>) => setCouriers({ ...couriers, [c.key]: { ...cur, ...patch } });
          return (
            <fieldset key={c.key} className="checklist">
              <legend>{c.label}</legend>
              <label className="check">
                <input type="checkbox" checked={cur.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {dt.courierOn(c.label)}
              </label>
              <div className="form-grid">
                <TextField
                  label={`${c.label} ${dt.apiKey}`}
                  type="password"
                  value={cur.apiKey}
                  onChange={(apiKey) => set({ apiKey })}
                  hint={s.couriers[c.key]?.hasKey ? dt.apiKeySaved : dt.apiKeyHint}
                  autoComplete="new-password"
                />
                <SelectField
                  label={dt.environment}
                  value={cur.environment}
                  onChange={(environment) => set({ environment: environment as 'LIVE' | 'TEST' })}
                  options={[
                    { value: 'LIVE', label: dt.live },
                    { value: 'TEST', label: dt.test },
                  ]}
                />
              </div>
            </fieldset>
          );
        })}
        {view.webhook && (
          <details className="numbering-help">
            <summary>{dt.webhook}</summary>
            <p className="small muted">{dt.webhookIntro}</p>
            <input readOnly value={functionUrl(view.webhook)} aria-label={dt.webhook} onFocus={(e) => e.target.select()} className="mono small" />
          </details>
        )}
      </section>
      <FormError error={error} />
      {saved && <Notice tone="ok">{dt.saved}</Notice>}
      <button type="submit" className="btn btn-filled" disabled={busy}>
        {busy ? t.saving : t.save}
      </button>
    </form>
  );
}

function BranchDelivery({ orgId, branchId }: { orgId: string; branchId: string }) {
  const { reloadBranches } = useWorkspace();
  const view = useAsync(() => deliverySettings(orgId, branchId), [orgId, branchId]);
  if (view.loading && !view.data) return <SkeletonRows rows={5} />;
  if (view.error) return <ErrorState message={view.error} onRetry={view.reload} />;
  return (
    <Form
      key={branchId}
      orgId={orgId}
      branchId={branchId}
      view={view.data!}
      onSaved={() => {
        view.reload();
        // The settings are kept on the branch itself: the copy the console holds (the menu reads it) is read again.
        reloadBranches();
      }}
    />
  );
}

export function DeliverySettingsPage() {
  const { org, branch } = useWorkspace();
  // Delivery is set per branch: the one chosen in Master Control's "Settings for", else the one worked at.
  const scope = useSettingsScope();
  const at = scope.branchId ? { id: scope.branchId, name: scope.branchName ?? '' } : branch;
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{at ? dt.settingsTitle(at.name) : dt.navSettings}</PageTitle>
        <p className="muted">{dt.settingsIntro}</p>
        <p>
          <a href="https://github.com/learn-crossmaze/stories/blob/main/docs/DELIVERY.md" target="_blank" rel="noreferrer">
            {dt.guide}
          </a>
        </p>
      </header>
      {scope.branchId ? (
        <BranchDelivery key={scope.branchId} orgId={org.id} branchId={scope.branchId} />
      ) : (
        <NeedBranch>{(branchId) => <BranchDelivery orgId={org.id} branchId={branchId} />}</NeedBranch>
      )}
    </>
  );
}
