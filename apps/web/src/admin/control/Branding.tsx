import { useRef, useState } from 'react';

import { setBranding, setLogo, setOrgTax } from '../../data/branding';
import { brandingOf, type Org, PAN_RE, TAN_RE, taxOf } from '../../data/org';
import { brandTokens, isBrandColor } from '../../shared/brandColor';
import { logoForUpload } from '../../shared/image';
import { NoOrgState } from '../../shared/ui';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { Form, FormError, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

// Master control → Branding (docs/DECISIONS.md D30): the organization's logo, colour and short name, and its tax
// registration (registered name, PAN, TAN: D132), for its Owners. Server: functions/src/organization/branding.ts and
// tax.ts; where each shows: functions/src/core/branding.ts and orgTax.ts.

/** StoryMaze's own colour, which the picker starts from when none is set. */
const STORIES = '#b4502b';

/** The menu's brand row and a button, as the console will show them. */
function Preview({ org, shortName, color, logoUrl }: { org: Org; shortName: string; color: string | null; logoUrl: string | null }) {
  const tokens = brandTokens(color ?? STORIES, 'light');
  const title = shortName.trim() || t.appTitle;
  return (
    <div className="brand-preview" aria-label={ct.brandPreview} role="group">
      <span className="brand-preview-row" style={{ color: tokens.primary }}>
        {logoUrl ? (
          <img className="admin-brand-logo" src={logoUrl} alt="" />
        ) : (
          <span className="admin-brand-mark" aria-hidden="true">
            {title.charAt(0).toUpperCase()}
          </span>
        )}
        <span className="admin-brand-text">
          <strong>{title}</strong>
          <small>{org.name}</small>
        </span>
      </span>
      <span className="btn btn-filled brand-preview-button" style={{ background: tokens.primary, color: tokens.onPrimary }} aria-hidden="true">
        {ct.brandPreviewButton}
      </span>
    </div>
  );
}

function NameAndColour({ org, onSaved }: { org: Org; onSaved: () => void }) {
  const brand = brandingOf(org);
  const [shortName, setShortName] = useState(brand.shortName ?? '');
  const [useColor, setUseColor] = useState(!!brand.color);
  const [color, setColor] = useState(brand.color ?? STORIES);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const errors = {
    shortName: shortName.trim().length <= 24 ? undefined : ct.brandShortNameError,
    color: !useColor || isBrandColor(color.trim()) ? undefined : ct.brandColorError,
  };
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    setSaved(false);
    if (errors.shortName || errors.color) return;
    await setBranding(org.id, { shortName: shortName.trim(), color: useColor ? color.trim().toLowerCase() : null });
    setSaved(true);
    onSaved();
  });
  return (
    <form onSubmit={submit} noValidate className="card">
      <TextField label={ct.brandShortName} value={shortName} onChange={setShortName} hint={ct.brandShortNameHint} error={touched ? errors.shortName : undefined} />
      <fieldset className="choices">
        <legend>{ct.brandColor}</legend>
        <p className="muted small">{ct.brandColorHint}</p>
        <label className="check">
          <input type="checkbox" checked={!useColor} onChange={(e) => setUseColor(!e.target.checked)} /> {ct.brandColorNone}
        </label>
        {useColor && (
          <div className="row">
            <label className="field-inline">
              {ct.brandColorPick}
              <input type="color" value={isBrandColor(color) ? color : STORIES} onChange={(e) => setColor(e.target.value)} />
            </label>
            <TextField label={ct.brandColorCode} value={color} onChange={setColor} error={touched ? errors.color : undefined} />
          </div>
        )}
      </fieldset>
      <Preview org={org} shortName={shortName} color={useColor && isBrandColor(color.trim()) ? color.trim() : null} logoUrl={brand.logoUrl} />
      <FormError error={error} />
      {saved && <Notice tone="ok">{ct.brandSaved}</Notice>}
      <button type="submit" className="btn btn-filled" disabled={busy}>
        {busy ? t.saving : t.save}
      </button>
    </form>
  );
}

function Logo({ org, onSaved }: { org: Org; onSaved: () => void }) {
  const brand = brandingOf(org);
  const input = useRef<HTMLInputElement>(null);
  const { busy, error, setError, run } = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  const save = async (image: string | null) => {
    setNotice(null);
    if (await run(() => setLogo(org.id, image))) {
      setNotice(image ? ct.brandLogoSaved : ct.brandLogoRemoved);
      onSaved();
    }
  };
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setNotice(null);
    if (!file.type.startsWith('image/')) {
      setError(ct.brandLogoType);
      return;
    }
    let image: string;
    try {
      image = await logoForUpload(file);
    } catch (e) {
      setError(e instanceof Error && e.message === 'TOO_LARGE' ? ct.brandLogoTooBig : ct.brandLogoUnreadable);
      return;
    }
    await save(image);
  };
  return (
    <section className="card" aria-labelledby="brand-logo">
      <h2 id="brand-logo" className="h3">
        {ct.brandLogo}
      </h2>
      <p className="muted small">{ct.brandLogoHint}</p>
      {brand.logoUrl ? <img className="brand-logo-large" src={brand.logoUrl} alt={ct.brandLogoAlt(org.name)} /> : <p className="muted">{ct.brandLogoNone}</p>}
      <div className="row">
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/*"
          hidden
          aria-label={ct.brandLogoChoose}
          onChange={(e) => {
            void pick(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <button type="button" className="btn btn-outlined" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? t.saving : brand.logoUrl ? ct.brandLogoReplace : ct.brandLogoChoose}
        </button>
        {brand.logoUrl && (
          <button type="button" className="btn btn-text" disabled={busy} onClick={() => void save(null)}>
            {ct.brandLogoRemove}
          </button>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}
    </section>
  );
}

/** The registered name, PAN and TAN: the organization's own, whatever modules are on (TDS and purchase orders read them). */
function TaxRegistration({ org, onSaved }: { org: Org; onSaved: () => void }) {
  const tax = taxOf(org);
  const [legalName, setLegalName] = useState(tax.legalName);
  const [pan, setPan] = useState(tax.pan);
  const [tan, setTan] = useState(tax.tan);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const clean = (v: string) => v.trim().toUpperCase();
  const errors = {
    pan: !pan.trim() || PAN_RE.test(clean(pan)) ? undefined : ct.taxPanError,
    tan: !tan.trim() || TAN_RE.test(clean(tan)) ? undefined : ct.taxTanError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    setSaved(false);
    if (errors.pan || errors.tan) return;
    await setOrgTax(org.id, { legalName: legalName.trim(), pan: clean(pan), tan: clean(tan) });
    setSaved(true);
    onSaved();
  });
  return (
    <section className="card" aria-labelledby="brand-tax">
      <h2 id="brand-tax" className="h3">
        {ct.taxTitle}
      </h2>
      <p className="muted small">{ct.taxHint}</p>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="legalName" label={ct.taxLegalName} hint={ct.taxLegalNameHint} value={legalName} onChange={setLegalName} />
        <TextField name="pan" label={ct.taxPan} hint={ct.taxPanHint} value={pan} onChange={setPan} error={touched ? errors.pan : undefined} />
        <TextField name="tan" label={ct.taxTan} hint={ct.taxTanHint} value={tan} onChange={setTan} error={touched ? errors.tan : undefined} />
        <FormError error={error} />
        {saved && <Notice tone="ok">{ct.taxSaved}</Notice>}
        <button type="submit" className="btn btn-filled" disabled={busy}>
          {busy ? t.saving : ct.taxSave}
        </button>
      </Form>
    </section>
  );
}

export function BrandingPage() {
  const { org, reloadOrgs } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <h1>{ct.brandTitle}</h1>
        <p className="muted">{ct.brandIntro}</p>
      </header>
      <div className="stack">
        <NameAndColour key={org.id} org={org} onSaved={reloadOrgs} />
        <Logo org={org} onSaved={reloadOrgs} />
        <TaxRegistration key={`tax-${org.id}`} org={org} onSaved={reloadOrgs} />
      </div>
    </>
  );
}
