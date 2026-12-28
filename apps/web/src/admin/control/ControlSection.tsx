import { useState } from 'react';
import { Link } from 'react-router';

import { ApiError } from '../../data/api';
import { type AppLink, type Choice, type ControlSection, DETAIL_LEVELS, type DetailLevel, readControl, saveControl, type SectionRead } from '../../data/control';
import { PageTitle } from '../../shared/pageTitle';
import { useAsync } from '../../shared/useAsync';
import { Badge, ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { eq } from '../../strings/enquiries';
import { inc } from '../../strings/incidents';
import { mcx } from '../../strings/masterControl';
import { pk } from '../../strings/printkit';
import { uk } from '../../strings/upkeep';
import { Form, FormError, IssueAt, SelectField, TextField, useSubmit } from '../components/Dialog';
import { useWorkspace } from '../Workspace';
import { matchesFind } from './MasterControl';
import { useSettingsScope } from './scope';

// One of Master Control's own sections (D95; functions/src/core/control.ts): at the scope chosen at the top, each
// setting as a row with its value, where that value comes from (the standard setting, the organisation, this branch)
// and the way back to the one above it; one Save bar sends the section's changes together, with the version the page
// read, so a save made over someone else's is refused instead of undoing theirs.

type Kind = 'text' | 'upper' | 'number' | 'choices' | 'links' | 'rates' | 'levels' | 'weekdays';

/** How each setting is edited (the server's schema is the rule: functions/src/core/control.ts). */
const KIND: Record<string, Kind> = {
  'organisation.pan': 'upper',
  'organisation.tan': 'upper',
  'security.keepSignedInDays': 'number',
  'security.notKeptHours': 'number',
  'externalApps.links': 'links',
  'incidents.kinds': 'choices',
  'enquiryLists.sources': 'choices',
  'enquiryLists.lostReasons': 'choices',
  'printKit.categories': 'choices',
  'gstRates.rates': 'rates',
  'staff.idDetails': 'levels',
  'staff.joiningDocuments': 'levels',
  'staff.joiningLinkDays': 'number',
  'staff.exitDeductionKinds': 'choices',
  'facility.categories': 'choices',
  'facility.dueDaysUrgent': 'number',
  'facility.dueDaysHigh': 'number',
  'facility.dueDaysMedium': 'number',
  'facility.dueDaysLow': 'number',
  'facility.openDays': 'weekdays',
  'facility.escalateAfterDays': 'number',
  'facility.attestDays': 'number',
};
const kindOf = (section: ControlSection, key: string): Kind => KIND[`${section}.${key}`] ?? 'text';

/** The console's words for the standard choices of a list. */
const WORDS: Record<string, Record<string, string>> = {
  'incidents.kinds': inc.kind,
  'enquiryLists.sources': eq.source,
  'enquiryLists.lostReasons': eq.lostReason,
  'staff.idDetails': mcx.idDetailWords,
  'staff.joiningDocuments': mcx.joiningDocumentWords,
  'staff.exitDeductionKinds': mcx.exitDeductionWords,
  'printKit.categories': pk.category,
  'facility.categories': uk.category,
};

/** A value as its editor holds it (numbers and rates as typed, so a half-typed one stays as it is). */
type FormValue = string | Choice[] | AppLink[] | string[] | number[] | Record<string, DetailLevel>;

function toForm(kind: Kind, value: unknown): FormValue {
  switch (kind) {
    case 'choices':
      return Array.isArray(value) ? (value as Choice[]) : [];
    case 'links':
      return Array.isArray(value) ? (value as AppLink[]) : [];
    case 'levels':
      return value && typeof value === 'object' ? (value as Record<string, DetailLevel>) : {};
    case 'rates':
      return Array.isArray(value) ? (value as number[]).map((bp) => String(bp / 100)) : [];
    case 'weekdays':
      return Array.isArray(value) ? (value as number[]) : [];
    default:
      return value === undefined || value === null ? '' : String(value);
  }
}

const isDigits = (s: string) => s.length > 0 && s.length < 10 && [...s].every((c) => c >= '0' && c <= '9');

/** What is sent: a number or rate that isn't one goes as typed, and the server says what is wrong with it there. */
function fromForm(kind: Kind, form: FormValue): unknown {
  switch (kind) {
    case 'number':
      return isDigits((form as string).trim()) ? Number((form as string).trim()) : form;
    case 'rates':
      return (form as string[]).map((s) => {
        const n = Number(s.trim());
        return s.trim() && Number.isFinite(n) ? Math.round(n * 100) : s;
      });
    case 'upper':
      return (form as string).trim().toUpperCase();
    case 'text':
      return (form as string).trim();
    default:
      return form;
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function ControlSectionPage({ section }: { section: ControlSection }) {
  const { org } = useWorkspace();
  const { branchId } = useSettingsScope();
  const read = useAsync(() => (org ? readControl(org.id, branchId) : Promise.resolve(null)), [org?.id, branchId]);
  const words = mcx.sections[section];
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="cfg-main-head">
        <PageTitle>{words.title}</PageTitle>
        <p>{words.summary}</p>
      </header>
      {read.error ? (
        <ErrorState message={read.error} onRetry={read.reload} />
      ) : !read.data ? (
        <SkeletonRows />
      ) : !read.data.sections[section] ? (
        <ErrorState message={mcx.notYours} />
      ) : (
        // Drawn afresh for another scope: changes not saved belong to the scope they were made in.
        <SectionForm key={`${branchId ?? ''}`} orgId={org.id} section={section} data={read.data.sections[section]!} reload={read.reload} />
      )}
    </>
  );
}

function SectionForm({ orgId, section, data, reload }: { orgId: string; section: ControlSection; data: SectionRead; reload: () => void }) {
  const { branchId, branchName, find } = useSettingsScope();
  const words = mcx.sections[section];
  const fields = words.fields as Record<string, readonly string[]>;
  const keys = Object.keys(fields).filter((k) => !branchId || data.branchKeys.includes(k));
  const [edits, setEdits] = useState<Record<string, FormValue>>({});
  const [resets, setResets] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [meanwhile, setMeanwhile] = useState(false);

  // At this level: its own stored value, and what it follows without one.
  const own = (k: string) => (branchId ? data.branch?.[k] : data.org[k]);
  const fallback = (k: string) => (branchId ? (data.org[k] ?? data.standard[k]) : data.standard[k]);
  const stored = (k: string) => (resets.includes(k) ? fallback(k) : (own(k) ?? fallback(k)));
  const shown = (k: string) => edits[k] ?? toForm(kindOf(section, k), stored(k));
  const changed = keys.filter((k) => resets.includes(k) || (k in edits && !same(edits[k], toForm(kindOf(section, k), own(k) ?? fallback(k)))));

  const { busy, error, issues, submit } = useSubmit(async () => {
    setSaved(false);
    setMeanwhile(false);
    const values = Object.fromEntries(changed.filter((k) => k in edits).map((k) => [k, fromForm(kindOf(section, k), edits[k])]));
    try {
      await saveControl({ orgId, section, branchId, values, reset: changed.filter((k) => resets.includes(k)), expectedVersion: data.version });
    } catch (e) {
      // Someone saved this section meanwhile: keep the changes on screen, say so, and let them see the others' first.
      if (e instanceof ApiError && e.reason === 'CHANGED_MEANWHILE') {
        setMeanwhile(true);
        return;
      }
      throw e;
    }
    setEdits({});
    setResets([]);
    setSaved(true);
    reload();
  });

  const edit = (k: string, v: FormValue) => {
    setSaved(false);
    setResets((r) => r.filter((x) => x !== k));
    setEdits((e) => ({ ...e, [k]: v }));
  };
  const reset = (k: string) => {
    setSaved(false);
    setEdits(({ [k]: _gone, ...rest }) => rest);
    if (own(k) !== undefined) setResets((r) => (r.includes(k) ? r : [...r, k]));
  };
  const discard = () => {
    setEdits({});
    setResets([]);
  };

  if (!keys.length) {
    return (
      <div className="cfg-card cfg-own">
        <p>{mcx.noBranchValues}</p>
        <p>
          <Link to="?">{mcx.wholeOrg}</Link>
        </p>
      </div>
    );
  }

  return (
    <Form onSubmit={submit} issues={issues}>
      <div className="cfg-card">
        <div className="cfg-card-head">
          <h3>{branchName ? mcx.branchCard(branchName) : mcx.orgCard}</h3>
        </div>
        <div className="cfg-rows">
          {keys.map((k) => {
            const [label, help = ''] = fields[k];
            const hasOwn = k in edits || (!resets.includes(k) && own(k) !== undefined);
            const source = hasOwn ? (branchId ? 'branch' : 'org') : branchId && data.org[k] !== undefined ? 'org' : 'standard';
            const sourceWords = source === 'branch' ? mcx.fromBranch : source === 'org' ? mcx.fromOrg : mcx.fromStandard;
            return (
              <div key={k} className={`cfg-row${changed.includes(k) ? ' changed' : ''}${matchesFind(find, label, help) ? ' found' : ''}`}>
                <Editor section={section} k={k} label={label} help={help} value={shown(k)} onChange={(v) => edit(k, v)} disabled={busy} />
                <div className="cfg-row-meta">
                  <Badge tone={source === 'branch' ? 'info' : source === 'org' ? 'ok' : 'muted'} className={`cfg-source cfg-source-${source}`}>
                    <span className="sr-only">{mcx.fromLabel(sourceWords)}</span>
                    <span aria-hidden="true">{sourceWords}</span>
                  </Badge>
                  {changed.includes(k) && <span className="cfg-changed">{mcx.changedMark}</span>}
                  {hasOwn && (
                    <button type="button" className="btn btn-text" onClick={() => reset(k)} disabled={busy}>
                      {branchId ? mcx.useOrg : mcx.useStandard}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <FormError error={error} />
      {meanwhile && (
        <div className="cfg-card cfg-own" role="alert">
          <p>{mcx.changedMeanwhile}</p>
          <p>
            <button type="button" className="btn btn-outlined" onClick={reload}>
              {mcx.reload}
            </button>
          </p>
        </div>
      )}
      <p role="status" className={saved ? 'muted' : 'sr-only'}>
        {saved ? mcx.saved : ''}
      </p>
      {changed.length > 0 && (
        <div className="cfg-savebar">
          <p>{mcx.unsaved(changed.length)}</p>
          <div className="row-actions">
            <button type="button" className="btn btn-text" onClick={discard} disabled={busy}>
              {mcx.discard}
            </button>
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {busy ? mcx.saving : mcx.save(changed.length)}
            </button>
          </div>
        </div>
      )}
    </Form>
  );
}

function Editor({
  section,
  k,
  label,
  help,
  value,
  onChange,
  disabled,
}: {
  section: ControlSection;
  k: string;
  label: string;
  help: string;
  value: FormValue;
  onChange: (v: FormValue) => void;
  disabled: boolean;
}) {
  const kind = kindOf(section, k);
  const name = `values.${k}`;
  if (kind === 'choices') return <ChoicesEditor name={name} label={label} help={help} words={WORDS[`${section}.${k}`] ?? {}} value={value as Choice[]} onChange={onChange} disabled={disabled} />;
  if (kind === 'links') return <LinksEditor name={name} label={label} help={help} value={value as AppLink[]} onChange={onChange} disabled={disabled} />;
  if (kind === 'levels')
    return <LevelsEditor name={name} label={label} help={help} words={WORDS[`${section}.${k}`] ?? {}} value={value as Record<string, DetailLevel>} onChange={onChange} disabled={disabled} />;
  if (kind === 'weekdays') return <WeekdaysEditor name={name} label={label} help={help} value={value as number[]} onChange={onChange} disabled={disabled} />;
  if (kind === 'rates') return <RatesEditor name={name} label={label} help={help} value={value as string[]} onChange={onChange} disabled={disabled} />;
  return <TextField name={name} label={label} hint={help || undefined} type={kind === 'number' ? 'number' : 'text'} value={value as string} onChange={onChange} disabled={disabled} />;
}

/** A list staff pick from: standard choices are switched off, never taken out; added ones get a name. */
function ChoicesEditor({
  name,
  label,
  help,
  words,
  value,
  onChange,
  disabled,
}: {
  name: string;
  label: string;
  help: string;
  words: Record<string, string>;
  value: Choice[];
  onChange: (v: Choice[]) => void;
  disabled: boolean;
}) {
  const set = (i: number, c: Partial<Choice>) => onChange(value.map((x, j) => (j === i ? { ...x, ...c } : x)));
  const standard = (c: Choice) => !!c.key && Object.hasOwn(words, c.key);
  return (
    <fieldset className="cfg-fieldset">
      <legend className="cfg-row-label">{label}</legend>
      <p className="cfg-row-help">
        {help ? `${help} ` : ''}
        {mcx.choiceRules}
      </p>
      <ul className="cfg-list">
        {value.map((c, i) => {
          const words_ = standard(c) ? words[c.key] : c.label;
          return (
            <li key={c.key || `new-${i}`}>
              {standard(c) ? null : <TextField name={`${name}.${i}.label`} label={mcx.choiceName(i + 1)} value={c.label} onChange={(v) => set(i, { label: v })} disabled={disabled} />}
              <label className={`check cfg-choice${c.off ? ' cfg-choice-off' : ''}`}>
                <input type="checkbox" checked={!c.off} onChange={(e) => set(i, { off: !e.target.checked })} disabled={disabled} /> {mcx.choiceOn(words_ || mcx.choiceNew)}
              </label>
              <Badge tone="muted">{standard(c) ? mcx.choiceStandard : mcx.choiceAdded}</Badge>
              {!c.key && (
                <button type="button" className="btn btn-text" onClick={() => onChange(value.filter((_, j) => j !== i))} disabled={disabled}>
                  {mcx.choiceRemove(c.label || mcx.choiceNew)}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <IssueAt name={name} value={value} />
      <p>
        <button type="button" className="btn btn-outlined" onClick={() => onChange([...value, { key: '', label: '', off: false }])} disabled={disabled || value.length >= 30}>
          {mcx.choiceAdd}
        </button>
      </p>
    </fieldset>
  );
}

/** Links to other tools for the menu: a name and an https address each. */
function LinksEditor({ name, label, help, value, onChange, disabled }: { name: string; label: string; help: string; value: AppLink[]; onChange: (v: AppLink[]) => void; disabled: boolean }) {
  const set = (i: number, l: Partial<AppLink>) => onChange(value.map((x, j) => (j === i ? { ...x, ...l } : x)));
  return (
    <fieldset className="cfg-fieldset">
      <legend className="cfg-row-label">{label}</legend>
      {help && <p className="cfg-row-help">{help}</p>}
      <ul className="cfg-list">
        {value.map((l, i) => (
          <li key={i}>
            <TextField name={`${name}.${i}.name`} label={mcx.appName(i + 1)} value={l.name} onChange={(v) => set(i, { name: v })} disabled={disabled} />
            <TextField name={`${name}.${i}.url`} label={mcx.appUrl(i + 1)} hint={mcx.appUrlHint} type="url" value={l.url} onChange={(v) => set(i, { url: v.trim() })} disabled={disabled} />
            <button type="button" className="btn btn-text" onClick={() => onChange(value.filter((_, j) => j !== i))} disabled={disabled}>
              {mcx.appRemove(l.name)}
            </button>
          </li>
        ))}
      </ul>
      <IssueAt name={name} value={value} />
      <p>
        <button type="button" className="btn btn-outlined" onClick={() => onChange([...value, { name: '', url: 'https://' }])} disabled={disabled || value.length >= 12}>
          {mcx.appAdd}
        </button>
      </p>
    </fieldset>
  );
}

/** GST rates in per cent (stored in hundredths of a per cent). */
function RatesEditor({ name, label, help, value, onChange, disabled }: { name: string; label: string; help: string; value: string[]; onChange: (v: string[]) => void; disabled: boolean }) {
  return (
    <fieldset className="cfg-fieldset">
      <legend className="cfg-row-label">{label}</legend>
      {help && <p className="cfg-row-help">{help}</p>}
      <ul className="cfg-list">
        {value.map((r, i) => (
          <li key={i}>
            <TextField
              name={`${name}.${i}`}
              label={mcx.rate(i + 1)}
              hint={i === 0 ? mcx.rateHint : undefined}
              type="text"
              value={r}
              onChange={(v) => onChange(value.map((x, j) => (j === i ? v : x)))}
              disabled={disabled}
            />
            <button type="button" className="btn btn-text" onClick={() => onChange(value.filter((_, j) => j !== i))} disabled={disabled || value.length <= 1}>
              {mcx.rateRemove(i + 1, r)}
            </button>
          </li>
        ))}
      </ul>
      <IssueAt name={name} value={value} />
      <p>
        <button type="button" className="btn btn-outlined" onClick={() => onChange([...value, ''])} disabled={disabled || value.length >= 10}>
          {mcx.rateAdd}
        </button>
      </p>
    </fieldset>
  );
}

/** Each detail or document: needed, asked for but optional, or not asked for at all. */
function LevelsEditor({
  name,
  label,
  help,
  words,
  value,
  onChange,
  disabled,
}: {
  name: string;
  label: string;
  help: string;
  words: Record<string, string>;
  value: Record<string, DetailLevel>;
  onChange: (v: Record<string, DetailLevel>) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="cfg-fieldset">
      <legend className="cfg-row-label">{label}</legend>
      {help && <p className="cfg-row-help">{help}</p>}
      <ul className="cfg-list">
        {Object.keys(words).map((key) => (
          <li key={key}>
            <SelectField
              name={`${name}.${key}`}
              label={words[key]}
              value={value[key] ?? 'OPTIONAL'}
              onChange={(v) => onChange({ ...value, [key]: v })}
              options={DETAIL_LEVELS.map((l) => ({ value: l, label: mcx.levelWords[l] }))}
              disabled={disabled}
            />
          </li>
        ))}
      </ul>
      <IssueAt name={name} value={value} />
    </fieldset>
  );
}

/** Days of the week as boxes to tick (0 is Sunday), kept in order. */
function WeekdaysEditor({ name, label, help, value, onChange, disabled }: { name: string; label: string; help: string; value: number[]; onChange: (v: number[]) => void; disabled: boolean }) {
  const toggle = (d: number, on: boolean) => onChange(on ? [...new Set([...value, d])].sort((a, b) => a - b) : value.filter((x) => x !== d));
  return (
    <fieldset className="cfg-fieldset">
      <legend className="cfg-row-label">{label}</legend>
      {help && <p className="cfg-row-help">{help}</p>}
      <ul className="cfg-list cfg-weekdays">
        {mcx.weekdays.map((day, d) => (
          <li key={day}>
            <label className="check">
              <input type="checkbox" checked={value.includes(d)} onChange={(e) => toggle(d, e.target.checked)} disabled={disabled} /> {day}
            </label>
          </li>
        ))}
      </ul>
      <IssueAt name={name} value={value} />
    </fieldset>
  );
}
