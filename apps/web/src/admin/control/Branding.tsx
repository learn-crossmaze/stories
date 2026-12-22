import { useRef, useState } from 'react';

import { setBranding, setLogo } from '../../data/branding';
import { brandingOf, type Org } from '../../data/org';
import { brandTokens, isBrandColor } from '../../shared/brandColor';
import { logoForUpload } from '../../shared/image';
import { PageTitle } from '../../shared/pageTitle';
import { NoOrgState } from '../../shared/ui';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { FormError, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

// Master Control → Branding (docs/DECISIONS.md D30): the organization's logo, colour and short name, for its Owners.
// Server: functions/src/organization/branding.ts; where each shows: functions/src/core/branding.ts. The tax
// registration (registered name, PAN, TAN: D132) is under Master Control → Organisation.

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

export function BrandingPage() {
  const { org, reloadOrgs } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{ct.brandTitle}</PageTitle>
        <p className="muted">{ct.brandIntro}</p>
      </header>
      <div className="stack">
        <NameAndColour key={org.id} org={org} onSaved={reloadOrgs} />
        <Logo org={org} onSaved={reloadOrgs} />
      </div>
    </>
  );
}
