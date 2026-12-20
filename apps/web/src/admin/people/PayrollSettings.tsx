// HR settings: PF, ESI and professional tax, as versions from a month. Professional tax differs by state: a version
// may keep slabs for some states, which branches in those states pay (docs/DECISIONS.md D31).
import { useState } from 'react';

import { command } from '../../data/api';
import { monthIST } from '../../shared/dates';
import type { Branch } from '../../data/org';
import { DEFAULT_SETTINGS, listSettings, type ProfessionalTax, type StatutorySettings } from '../../data/payroll';
import { branchState, STATE_CODES, stateName, type StateCode } from '../../shared/states';
import { ErrorState, Icon, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { ht } from '../../strings/hr';
import { Dialog, DialogActions, Form, FormError, IssueAt, SelectField, TextField, useSubmit } from '../components/Dialog';
import { SourceBadge } from '../components/override';
import { useWorkspace } from '../Workspace';

const num = (v: string) => /^(?:\d+|\d+\.\d+)$/.test(v.trim());
const whole = (v: string) => /^\d+$/.test(v.trim());
type Str<T> = { [K in keyof T]: T[K] extends number ? string : T[K] extends boolean ? boolean : T[K] };

/** Professional tax as the form holds it. */
interface PtForm {
  enabled: boolean;
  slabs: { from: string; amount: string }[];
  feb: string;
}

const ptForm = (pt: ProfessionalTax): PtForm => ({
  enabled: pt.enabled,
  slabs: pt.slabs.map((x) => ({ from: String(x.from), amount: String(x.amount) })),
  feb: pt.februaryAmount === null ? '' : String(pt.februaryAmount),
});
const ptValid = (pt: PtForm) => pt.slabs.length > 0 && pt.slabs.every((x) => whole(x.from) && whole(x.amount)) && (pt.feb === '' || whole(pt.feb));
const ptOf = (pt: PtForm): ProfessionalTax => ({
  enabled: pt.enabled,
  slabs: pt.slabs.map((x) => ({ from: Number(x.from), amount: Number(x.amount) })),
  februaryAmount: pt.feb === '' ? null : Number(pt.feb),
});

/** Monthly slabs, a February amount and whether to deduct it: the organization's, or one state's. */
/** `name` is where the server's problems with these fields are reported: `pt`, or `ptStates.<i>` for a state's. */
function PtFields({ name, pt, onChange, touched, label }: { name: string; pt: PtForm; onChange: (pt: PtForm) => void; touched: boolean; label?: string }) {
  const err = (ok: boolean) => (touched && !ok ? 'Enter a number.' : undefined);
  const slabs = pt.slabs;
  const setSlabs = (next: PtForm['slabs']) => onChange({ ...pt, slabs: next });
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={pt.enabled} onChange={(e) => onChange({ ...pt, enabled: e.target.checked })} /> {ht.enabled}
      </label>
      {slabs.map((x, i) => (
        <div key={i} className="line-row">
          <TextField
            name={`${name}.slabs.${i}.from`}
            label={ht.ptSlabFrom}
            value={x.from}
            onChange={(v) => setSlabs(slabs.map((y, j) => (j === i ? { ...y, from: v } : y)))}
            error={err(whole(x.from))}
          />
          <TextField
            name={`${name}.slabs.${i}.amount`}
            label={ht.ptSlabAmount}
            value={x.amount}
            onChange={(v) => setSlabs(slabs.map((y, j) => (j === i ? { ...y, amount: v } : y)))}
            error={err(whole(x.amount))}
          />
          <button
            type="button"
            className="btn btn-text"
            disabled={slabs.length === 1}
            onClick={() => setSlabs(slabs.filter((_, j) => j !== i))}
            aria-label={`${ht.removeLine} ${ht.ptSlabFrom} ${x.from}${label ? ` (${label})` : ''}`}
          >
            {ht.removeLine}
          </button>
        </div>
      ))}
      <button type="button" className="btn btn-text" onClick={() => setSlabs([...slabs, { from: '', amount: '' }])}>
        {ht.addSlab}
      </button>
      {/* A changed slab lets the list's problem go by itself (its fields are in the list); a slab added or removed
          moves the others' places, so their problems go too. */}
      <IssueAt name={`${name}.slabs`} value={slabs.length} />
      <TextField
        name={`${name}.februaryAmount`}
        label={ht.februaryAmount}
        value={pt.feb}
        onChange={(feb) => onChange({ ...pt, feb })}
        error={touched && pt.feb !== '' && !whole(pt.feb) ? 'Enter a number.' : undefined}
      />
    </>
  );
}

function SettingsDialog({ orgId, current, onClose, onSaved }: { orgId: string; current: StatutorySettings; onClose: () => void; onSaved: () => void }) {
  const str = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? String(v) : v])) as Str<T>;
  const [from, setFrom] = useState(monthIST());
  const [pf, setPf] = useState(str(current.pf));
  const [esi, setEsi] = useState(str(current.esi));
  const [pt, setPt] = useState(ptForm(current.pt));
  const [states, setStates] = useState(Object.entries(current.ptStates ?? {}).map(([state, x]) => ({ state, pt: ptForm(x) })));
  const [adding, setAdding] = useState<StateCode | ''>('');
  const [touched, setTouched] = useState(false);
  const err = (ok: boolean) => (touched && !ok ? 'Enter a number.' : undefined);
  const valid =
    /^\d{4}-\d{2}$/.test(from) &&
    [pf.employeeRate, pf.employerRate, pf.epsRate, esi.employeeRate, esi.employerRate].every(num) &&
    [pf.wageCeiling, esi.grossLimit].every(whole) &&
    ptValid(pt) &&
    states.every((x) => ptValid(x.pt));
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!valid) return;
    await command('payrollSettings-save', {
      orgId,
      effectiveFrom: from,
      pf: {
        enabled: pf.enabled,
        employeeRate: Number(pf.employeeRate),
        employerRate: Number(pf.employerRate),
        epsRate: Number(pf.epsRate),
        wageCeiling: Number(pf.wageCeiling),
        capAtCeiling: pf.capAtCeiling,
      },
      esi: { enabled: esi.enabled, employeeRate: Number(esi.employeeRate), employerRate: Number(esi.employerRate), grossLimit: Number(esi.grossLimit) },
      pt: ptOf(pt),
      ptStates: states.map((x) => ({ state: x.state, ...ptOf(x.pt) })),
    });
    onSaved();
    onClose();
  });
  const check = (label: string, checked: boolean, onChange: (v: boolean) => void) => (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
  return (
    <Dialog title={ht.settingsTitle} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="effectiveFrom" label={ht.salaryFrom} type="month" value={from} onChange={setFrom} error={touched && !/^\d{4}-\d{2}$/.test(from) ? t.required : undefined} />
        <fieldset className="choices">
          <legend>{ht.pfSection}</legend>
          {check(ht.enabled, pf.enabled, (v) => setPf({ ...pf, enabled: v }))}
          <div className="form-grid">
            <TextField name="pf.employeeRate" label={ht.employeeRate} value={pf.employeeRate} onChange={(v) => setPf({ ...pf, employeeRate: v })} error={err(num(pf.employeeRate))} />
            <TextField name="pf.employerRate" label={ht.employerRate} value={pf.employerRate} onChange={(v) => setPf({ ...pf, employerRate: v })} error={err(num(pf.employerRate))} />
            <TextField name="pf.epsRate" label={ht.epsRate} value={pf.epsRate} onChange={(v) => setPf({ ...pf, epsRate: v })} error={err(num(pf.epsRate))} />
            <TextField name="pf.wageCeiling" label={ht.wageCeiling} value={pf.wageCeiling} onChange={(v) => setPf({ ...pf, wageCeiling: v })} error={err(whole(pf.wageCeiling))} />
          </div>
          {check(ht.capAtCeiling, pf.capAtCeiling, (v) => setPf({ ...pf, capAtCeiling: v }))}
        </fieldset>
        <fieldset className="choices">
          <legend>{ht.esiSection}</legend>
          {check(ht.enabled, esi.enabled, (v) => setEsi({ ...esi, enabled: v }))}
          <div className="form-grid">
            <TextField name="esi.employeeRate" label={ht.employeeRate} value={esi.employeeRate} onChange={(v) => setEsi({ ...esi, employeeRate: v })} error={err(num(esi.employeeRate))} />
            <TextField name="esi.employerRate" label={ht.employerRate} value={esi.employerRate} onChange={(v) => setEsi({ ...esi, employerRate: v })} error={err(num(esi.employerRate))} />
            <TextField name="esi.grossLimit" label={ht.grossLimit} value={esi.grossLimit} onChange={(v) => setEsi({ ...esi, grossLimit: v })} error={err(whole(esi.grossLimit))} />
          </div>
        </fieldset>
        <fieldset className="choices">
          <legend>{ht.ptSection}</legend>
          <PtFields name="pt" pt={pt} onChange={setPt} touched={touched} />
        </fieldset>
        <fieldset className="choices">
          <legend>{ht.ptByState}</legend>
          <p className="muted small">{ht.ptByStateIntro}</p>
          {states.map((x, i) => (
            <section key={x.state} className="override" aria-label={stateName(x.state)}>
              <div className="override-head">
                <strong>{stateName(x.state)}</strong>
                <button type="button" className="btn btn-text" onClick={() => setStates(states.filter((_, j) => j !== i))} aria-label={`${ct.useOrg}: ${stateName(x.state)}`}>
                  {ct.useOrg}
                </button>
              </div>
              <PtFields name={`ptStates.${i}`} pt={x.pt} onChange={(next) => setStates(states.map((y, j) => (j === i ? { ...y, pt: next } : y)))} touched={touched} label={stateName(x.state)} />
            </section>
          ))}
          <div className="row">
            <SelectField<StateCode | ''>
              label={ht.ptAddState}
              value={adding}
              onChange={setAdding}
              options={[{ value: '', label: t.stateChoose }, ...STATE_CODES.filter((c) => !states.some((x) => x.state === c)).map((c) => ({ value: c, label: stateName(c) }))]}
            />
            <button
              type="button"
              className="btn btn-outlined"
              disabled={!adding}
              onClick={() => {
                if (!adding) return;
                // A state starts from the organization's slabs, to be changed to its own.
                setStates([...states, { state: adding, pt: { ...pt, slabs: pt.slabs.map((y) => ({ ...y })) } }]);
                setAdding('');
              }}
            >
              {ht.ptAddStateButton}
            </button>
          </div>
        </fieldset>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

export function PayrollSettingsSection({ orgId }: { orgId: string }) {
  const versions = useAsync(() => listSettings(orgId), [orgId]);
  const [editing, setEditing] = useState(false);
  const list = versions.data?.length ? versions.data : [DEFAULT_SETTINGS];
  return (
    <section className="section" aria-labelledby="payroll-settings">
      <div className="page-header-row">
        <h2 className="sr-only" id="payroll-settings">
          {ht.payrollSettings}
        </h2>
        <button type="button" className="btn btn-outlined" onClick={() => setEditing(true)}>
          <Icon name="plus" /> {ht.settingsNew}
        </button>
      </div>
      <p className="muted">{ht.payrollSettingsIntro}</p>
      {versions.loading ? (
        <SkeletonRows rows={2} />
      ) : versions.error ? (
        <ErrorState message={versions.error} onRetry={versions.reload} />
      ) : (
        <ul className="plain-list">
          {list.map((v) => (
            <li key={v.effectiveFrom}>
              <span>
                <strong>{ht.settingsInForce(v.effectiveFrom)}</strong>
                <div className="muted small">{ht.settingsSummary(v)}</div>
              </span>
            </li>
          ))}
        </ul>
      )}
      {!versions.loading && !versions.error && <PtByBranch settings={latest(list)} />}
      {editing && <SettingsDialog orgId={orgId} current={list[0]} onClose={() => setEditing(false)} onSaved={versions.reload} />}
    </section>
  );
}

/** The version in force this month (the list is newest first; later months' versions wait their turn). */
function latest(list: StatutorySettings[]): StatutorySettings {
  const now = monthIST();
  return list.find((v) => v.effectiveFrom <= now) ?? list[list.length - 1];
}

/** Which professional tax each active branch pays this month, and where it comes from: its state's, or the organization's. */
function PtByBranch({ settings }: { settings: StatutorySettings }) {
  const { branches } = useWorkspace();
  const active = branches.filter((b) => b.status === 'ACTIVE');
  if (!active.length) return null;
  const ownOf = (b: Branch) => {
    const state = branchState(b);
    return state ? settings.ptStates?.[state] : undefined;
  };
  return (
    <section className="section" aria-labelledby="pt-by-branch">
      <h2 id="pt-by-branch">{ht.ptByBranch}</h2>
      <p className="muted">{ht.ptByBranchIntro}</p>
      <TableWrap>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{ct.colBranch}</th>
              <th scope="col">{t.state}</th>
              <th scope="col">{ht.ptSection}</th>
            </tr>
          </thead>
          <tbody>
            {active.map((b) => {
              const own = ownOf(b);
              const state = branchState(b);
              return (
                <tr key={b.id}>
                  <td>{b.name}</td>
                  <td>{state ? stateName(state) : <span className="muted">{ht.ptNoState}</span>}</td>
                  <td>
                    {ht.ptSummary(own ?? settings.pt)}
                    <div>
                      <SourceBadge from={own ? 'branch' : 'org'} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
    </section>
  );
}
