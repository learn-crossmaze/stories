import { ACCENTS, type Appearance, DEFAULT_APPEARANCE, defaultAccent, orgAccentColor, useAppearance } from './appearance';
import { t } from '../strings';
import { Badge, TableWrap } from './ui';

type Choice<K extends keyof Appearance> = {
  value: Appearance[K];
  label: string;
  hint?: string;
};

function Options<K extends keyof Appearance>({
  name,
  legend,
  value,
  options,
  onChange,
}: {
  name: K;
  legend: string;
  value: Appearance[K];
  options: Choice<K>[];
  onChange: (v: Appearance[K]) => void;
}) {
  return (
    <fieldset className="appearance-group">
      <legend>{legend}</legend>
      <div className="segmented">
        {options.map((o) => (
          <label key={o.value} className="segment">
            <input type="radio" name={name} checked={value === o.value} onChange={() => onChange(o.value)} />
            <span>
              {o.label}
              {o.hint && <small className="muted">{o.hint}</small>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Personal appearance controls: changes apply immediately and are remembered
 * in this browser (each person and device can have their own).
 */
export function AppearanceSettings() {
  const [a, update] = useAppearance();
  const set =
    <K extends keyof Appearance>(k: K) =>
    (v: Appearance[K]) =>
      update({ ...a, [k]: v });
  const changed = JSON.stringify(a) !== JSON.stringify(DEFAULT_APPEARANCE);
  return (
    <div className="appearance">
      <div className="appearance-controls">
        <Options
          name="theme"
          legend={t.apTheme}
          value={a.theme}
          onChange={set('theme')}
          options={[
            { value: 'system', label: t.apSystem, hint: t.apSystemHint },
            { value: 'light', label: t.apLight },
            { value: 'dark', label: t.apDark },
          ]}
        />
        <fieldset className="appearance-group">
          <legend>{t.apAccent}</legend>
          <div className="swatches">
            {/* The organization's colour (Master Control → Branding), StoryMaze's own until it has one. */}
            <label className="swatch" title={t.apAccentOrg}>
              <input type="radio" name="accent" checked={a.accent === 'org'} onChange={() => set('accent')('org')} />
              <span className="swatch-dot" style={{ background: orgAccentColor() ?? ACCENTS[defaultAccent()].light }} aria-hidden="true" />
              <span>{t.apAccentOrg}</span>
            </label>
            {(Object.keys(ACCENTS) as (keyof typeof ACCENTS)[]).map((k) => (
              <label key={k} className="swatch" title={ACCENTS[k].label}>
                <input type="radio" name="accent" checked={a.accent === k} onChange={() => set('accent')(k)} />
                <span className="swatch-dot" style={{ background: ACCENTS[k].light }} aria-hidden="true" />
                <span>{ACCENTS[k].label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <Options
          name="textSize"
          legend={t.apTextSize}
          value={a.textSize}
          onChange={set('textSize')}
          options={[
            { value: 'default', label: t.apDefault },
            { value: 'large', label: t.apLarge },
            { value: 'larger', label: t.apLarger },
          ]}
        />
        {/* The staff console's "Size on this screen" (D94): this device only, computers and tablets only. */}
        {document.documentElement.dataset.app === 'staff' && (
          <Options
            name="size"
            legend={t.apSize}
            value={a.size}
            onChange={set('size')}
            options={[
              { value: 'normal', label: t.apSizeNormal, hint: t.apSizeNormalHint },
              { value: 'compact', label: t.apSizeCompact, hint: t.apSizeCompactHint },
              { value: 'large', label: t.apSizeLarge, hint: t.apSizeLargeHint },
            ]}
          />
        )}
        <Options
          name="density"
          legend={t.apDensity}
          value={a.density}
          onChange={set('density')}
          options={[
            {
              value: 'comfortable',
              label: t.apComfortable,
              hint: t.apComfortableHint,
            },
            { value: 'compact', label: t.apCompact, hint: t.apCompactHint },
          ]}
        />
        <Options
          name="corners"
          legend={t.apCorners}
          value={a.corners}
          onChange={set('corners')}
          options={[
            { value: 'rounded', label: t.apRounded },
            { value: 'square', label: t.apSquare },
          ]}
        />
        <Options
          name="contrast"
          legend={t.apContrast}
          value={a.contrast}
          onChange={set('contrast')}
          options={[
            { value: 'default', label: t.apDefault },
            {
              value: 'more',
              label: t.apMoreContrast,
              hint: t.apMoreContrastHint,
            },
          ]}
        />
        <Options
          name="motion"
          legend={t.apMotion}
          value={a.motion}
          onChange={set('motion')}
          options={[
            { value: 'system', label: t.apSystem },
            { value: 'reduce', label: t.apReduceMotion },
          ]}
        />
        <div className="row">
          <button type="button" className="btn btn-outlined" disabled={!changed} onClick={() => update(DEFAULT_APPEARANCE)}>
            {t.apReset}
          </button>
          <span className="muted small">{t.apSaved}</span>
        </div>
      </div>
      <aside className="appearance-preview" aria-label={t.apPreview}>
        <h2>{t.apPreview}</h2>
        <p className="muted">{t.apPreviewText}</p>
        <div className="row">
          <button type="button" className="btn btn-filled" tabIndex={-1}>
            {t.apPrimaryButton}
          </button>
          <button type="button" className="btn btn-outlined" tabIndex={-1}>
            {t.cancel}
          </button>
        </div>
        <div className="field">
          <label htmlFor="ap-sample">{t.apSampleField}</label>
          <input id="ap-sample" defaultValue="The Wonderful Wizard of Oz" tabIndex={-1} readOnly />
        </div>
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t.apSampleMember}</th>
                <th scope="col">{t.apSampleStatus}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Asha Rao</td>
                <td>
                  <Badge tone="ok">{t.apSampleActive}</Badge>
                </td>
              </tr>
              <tr>
                <td>Ravi Kumar</td>
                <td>
                  <Badge tone="warn">{t.apSampleDue}</Badge>
                </td>
              </tr>
            </tbody>
          </table>
        </TableWrap>
      </aside>
    </div>
  );
}
