// Master Control → Leave policies: the policies, the one each job title follows, and setting up the Standard policy
// (docs/HRMS.md §9, "Leave policies"; docs/DECISIONS.md D60–D63).
import { useState } from 'react';

import type { Weekday } from '../../data/attendance';
import { listDesignations } from '../../data/hr';
import {
  type Accrual,
  archivePolicy,
  COMP_OFF_TYPE,
  type LeavePolicies,
  type LeavePolicy,
  type LeaveType,
  listLeaveTypes,
  listPolicies,
  type PolicyRules,
  rulesIn,
  savePolicy,
  setJobTitlePolicy,
  setUpPolicies,
  standardRules,
  STANDARD_POLICY_ID,
  waitingChange,
} from '../../data/leave';
import { monthIST } from '../../shared/dates';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { lr } from '../../strings/leaveRules';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

const WEEKDAYS: Weekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const ACCRUALS: Accrual[] = ['MONTHLY', 'YEARLY', 'AFTER_PROBATION', 'MANUAL'];

/** A number field's text as a number, or null when empty. */
const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v));
const text = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

const summaryOf = (r: PolicyRules) =>
  lr.summary({ otherTypes: r.otherTypes, types: Object.keys(r.types).length, late: !!r.late, shortLeave: !!r.shortLeave, sandwich: r.sandwich, compOff: !!r.compOffDays });

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

/** One leave type's own terms under the policy (or the type's own, unticked). */
function TypeRow({ type, value, onChange }: { type: LeaveType; value: PolicyRules['types'][string] | undefined; onChange: (v: PolicyRules['types'][string] | undefined) => void }) {
  return (
    <tr>
      <th scope="row">
        <Check label={type.name} checked={!!value} onChange={(on) => onChange(on ? { annualQuota: null, accrual: null, carryForwardMax: null, encashable: false } : undefined)} />
      </th>
      <td>
        <input
          type="number"
          min={0}
          max={365}
          step={0.5}
          aria-label={`${lr.yearlyQuota}: ${type.name}`}
          placeholder={String(type.annualQuota)}
          disabled={!value}
          value={text(value?.annualQuota)}
          onChange={(e) => value && onChange({ ...value, annualQuota: numOrNull(e.target.value) })}
        />
      </td>
      <td>
        <select
          aria-label={`${lr.accrual}: ${type.name}`}
          disabled={!value}
          value={value?.accrual ?? ''}
          onChange={(e) => value && onChange({ ...value, accrual: (e.target.value || null) as Accrual | null })}
        >
          <option value="">{`${lr.typesOwn} (${lr.accruals[type.accrual]})`}</option>
          {ACCRUALS.map((a) => (
            <option key={a} value={a}>
              {lr.accruals[a]}
            </option>
          ))}
        </select>
      </td>
      <td>
        <input
          type="number"
          min={0}
          max={365}
          aria-label={`${lr.carryMax}: ${type.name}`}
          placeholder={String(type.carryForwardMax)}
          disabled={!value}
          value={text(value?.carryForwardMax)}
          onChange={(e) => value && onChange({ ...value, carryForwardMax: numOrNull(e.target.value) })}
        />
      </td>
      <td>
        <input
          type="checkbox"
          aria-label={`${lr.encashable}: ${type.name}`}
          disabled={!value}
          checked={!!value?.encashable}
          onChange={(e) => value && onChange({ ...value, encashable: e.target.checked })}
        />
      </td>
    </tr>
  );
}

function PolicyDialog({ orgId, policy, types, onClose, onDone }: { orgId: string; policy: LeavePolicy | null; types: LeaveType[]; onClose: () => void; onDone: (from: string | null) => void }) {
  const month = monthIST();
  // A change waiting for next month is what the person edits again; otherwise the rules in effect now.
  const start = policy ? (waitingChange(policy, month)?.rules ?? rulesIn(policy, month)) : standardRules();
  const [name, setName] = useState(policy?.name ?? '');
  const [r, setR] = useState<PolicyRules>({ ...start, types: { ...start.types } });
  const [touched, setTouched] = useState(false);
  const set = (patch: Partial<PolicyRules>) => setR((x) => ({ ...x, ...patch }));
  const offered = types.filter((ty) => ty.status === 'ACTIVE' && ty.id !== COMP_OFF_TYPE);
  const errors = {
    name: name.trim().length >= 2 ? undefined : t.required,
    types: !r.otherTypes && !Object.keys(r.types).length ? lr.otherTypes : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.name || errors.types) return;
    const res = await savePolicy({ orgId, ...(policy ? { policyId: policy.id } : {}), name: name.trim(), rules: r });
    onDone(res.from);
    onClose();
  });
  const week = r.weeklyOffs;
  return (
    <Dialog title={policy ? lr.editPolicy(policy.name) : lr.newPolicy} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="name" label={lr.policyName} value={name} onChange={setName} error={touched ? errors.name : undefined} />
        {policy && <p className="muted small">{lr.changeNote}</p>}

        <fieldset className="choices">
          <legend>{lr.sectionTypes}</legend>
          <p className="field-hint">{lr.typesHint}</p>
          <TableWrap cards={false}>
            <table className="table compact">
              <thead>
                <tr>
                  <th scope="col">{lr.sectionTypes}</th>
                  <th scope="col">{lr.yearlyQuota}</th>
                  <th scope="col">{lr.accrual}</th>
                  <th scope="col">{lr.carryMax}</th>
                  <th scope="col">{lr.encashable}</th>
                </tr>
              </thead>
              <tbody>
                {offered.map((ty) => (
                  <TypeRow
                    key={ty.id}
                    type={ty}
                    value={r.types[ty.id]}
                    onChange={(v) =>
                      setR((x) => {
                        const next = { ...x.types };
                        if (v) next[ty.id] = v;
                        else delete next[ty.id];
                        return { ...x, types: next };
                      })
                    }
                  />
                ))}
              </tbody>
            </table>
          </TableWrap>
          <Check label={lr.otherTypes} checked={r.otherTypes} onChange={(v) => set({ otherTypes: v })} />
          {touched && errors.types && (
            <p className="field-error" role="alert">
              {errors.types}
            </p>
          )}
          <TextField
            name="rules.probationMonths"
            label={lr.probationMonths}
            type="number"
            value={String(r.probationMonths)}
            onChange={(v) => set({ probationMonths: Math.max(0, Math.round(Number(v) || 0)) })}
            hint={lr.probationHint}
          />
        </fieldset>

        <fieldset className="choices">
          <legend>{lr.sectionWeek}</legend>
          <Check label={lr.branchWeek} checked={week === null} onChange={(v) => set({ weeklyOffs: v ? null : ['SUN'] })} />
          {week !== null && (
            <div className="inline-list" role="group" aria-label={lr.weeklyOffs}>
              {WEEKDAYS.map((d) => (
                <Check
                  key={d}
                  label={lr.weekdays[d]}
                  checked={week.includes(d)}
                  onChange={(on) => set({ weeklyOffs: on ? [...week, d] : week.filter((x) => x !== d), ...(on && d === 'SAT' ? { saturdaysOff: [] } : {}) })}
                />
              ))}
            </div>
          )}
          {!week?.includes('SAT') && (
            <div className="inline-list" role="group" aria-label={lr.saturdaysOff}>
              <span>{lr.saturdaysOff}:</span>
              {[1, 2, 3, 4, 5].map((n) => (
                <Check
                  key={n}
                  label={lr.saturday(n)}
                  checked={r.saturdaysOff.includes(n)}
                  onChange={(on) => set({ saturdaysOff: on ? [...r.saturdaysOff, n].sort() : r.saturdaysOff.filter((x) => x !== n) })}
                />
              ))}
            </div>
          )}
          <p className="field-hint">{lr.weekHint}</p>
        </fieldset>

        <fieldset className="choices">
          <legend>{lr.sectionLate}</legend>
          <Check label={lr.lateOn} checked={!!r.late} onChange={(on) => set({ late: on ? { allowed: 3, every: 1 } : null })} />
          {r.late && (
            <>
              <div className="form-grid">
                <TextField
                  name="rules.late.allowed"
                  label={lr.lateAllowed}
                  type="number"
                  value={String(r.late.allowed)}
                  onChange={(v) => set({ late: { ...r.late!, allowed: Math.max(0, Math.round(Number(v) || 0)) } })}
                />
                <TextField
                  name="rules.late.every"
                  label={lr.lateEvery}
                  type="number"
                  value={String(r.late.every)}
                  onChange={(v) => set({ late: { ...r.late!, every: Math.max(1, Math.round(Number(v) || 1)) } })}
                />
              </div>
              <p className="field-hint">{lr.lateHint(r.late.allowed, r.late.every)}</p>
            </>
          )}
        </fieldset>

        <fieldset className="choices">
          <legend>{lr.sectionShort}</legend>
          <Check label={lr.shortOn} checked={!!r.shortLeave} onChange={(on) => set({ shortLeave: on ? { maxMinutes: 120, perMonth: 2 } : null })} />
          {r.shortLeave && (
            <div className="form-grid">
              <TextField
                name="rules.shortLeave.maxMinutes"
                label={lr.shortMax}
                type="number"
                value={String(r.shortLeave.maxMinutes)}
                onChange={(v) => set({ shortLeave: { ...r.shortLeave!, maxMinutes: Math.round(Number(v) || 0) } })}
              />
              <TextField
                name="rules.shortLeave.perMonth"
                label={lr.shortPerMonth}
                type="number"
                value={String(r.shortLeave.perMonth)}
                onChange={(v) => set({ shortLeave: { ...r.shortLeave!, perMonth: Math.round(Number(v) || 0) } })}
              />
            </div>
          )}
        </fieldset>

        <fieldset className="choices">
          <legend>{lr.sectionSandwich}</legend>
          <Check label={lr.sandwichOn} checked={r.sandwich} onChange={(v) => set({ sandwich: v })} />
          <p className="field-hint">{lr.sandwichHint}</p>
        </fieldset>

        <fieldset className="choices">
          <legend>{lr.sectionCompOff}</legend>
          <Check label={lr.compOffOn} checked={!!r.compOffDays} onChange={(on) => set({ compOffDays: on ? 60 : null })} />
          {!!r.compOffDays && (
            <TextField
              name="rules.compOffDays"
              label={lr.compOffDays}
              type="number"
              value={String(r.compOffDays)}
              onChange={(v) => set({ compOffDays: Math.max(1, Math.round(Number(v) || 1)) })}
              hint={lr.compOffHint}
            />
          )}
        </fieldset>

        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Which policy the default and each job title follow; each choice is saved as it is made. */
function JobTitles({ orgId, all, onSaved }: { orgId: string; all: LeavePolicies; onSaved: () => void }) {
  const titles = useAsync(() => listDesignations(orgId), [orgId]);
  const action = useAction();
  const [note, setNote] = useState<string | null>(null);
  const active = all.policies.filter((p) => p.status === 'ACTIVE');
  const pick = (designationId: string | null, label: string, policyId: string) =>
    void action.run(async () => {
      setNote(null);
      await setJobTitlePolicy(orgId, designationId, policyId || null);
      setNote(lr.jobTitleSaved(label));
      onSaved();
    }, designationId ?? 'default');
  return (
    <section className="section" aria-labelledby="policy-job-titles">
      <h2 id="policy-job-titles">{lr.jobTitlesTitle}</h2>
      <p className="muted small">{lr.jobTitlesIntro}</p>
      {note && <Notice tone="ok">{note}</Notice>}
      <FormError error={action.error} />
      <label className="field-inline">
        {lr.defaultPolicy}
        <select value={all.defaultPolicyId ?? STANDARD_POLICY_ID} disabled={action.busy} onChange={(e) => pick(null, lr.defaultPolicy, e.target.value)}>
          {active.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {titles.loading ? (
        <SkeletonRows rows={2} />
      ) : titles.error ? (
        <ErrorState message={titles.error} onRetry={titles.reload} />
      ) : !titles.data?.filter((d) => d.status === 'ACTIVE').length ? (
        <p className="muted">{lr.noJobTitles}</p>
      ) : (
        <TableWrap label={lr.jobTitlesTitle}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{lr.colJobTitle}</th>
                <th scope="col">{lr.colPolicy}</th>
              </tr>
            </thead>
            <tbody>
              {titles.data
                .filter((d) => d.status === 'ACTIVE')
                .map((d) => (
                  <tr key={d.id} aria-busy={action.pending === d.id || undefined}>
                    <th scope="row">{d.name}</th>
                    <td>
                      <select aria-label={`${lr.colPolicy}: ${d.name}`} value={all.jobTitles[d.id] ?? ''} disabled={action.busy} onChange={(e) => pick(d.id, d.name, e.target.value)}>
                        <option value="">{lr.followDefault}</option>
                        {active.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}

export function LeavePoliciesPage() {
  const { org } = useWorkspace();
  const orgId = org?.id ?? '';
  const data = useAsync(async () => (orgId ? Promise.all([listPolicies(orgId), listLeaveTypes(orgId)]) : null), [orgId]);
  const [editing, setEditing] = useState<LeavePolicy | 'new' | null>(null);
  const [archiving, setArchiving] = useState<LeavePolicy | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const setUp = useAction();
  if (!org) return <NoOrgState />;
  const month = monthIST();
  const [all, types] = data.data ?? [null, []];
  const followers = (p: LeavePolicy) => {
    if (!all) return '';
    const titles = Object.values(all.jobTitles).filter((id) => id === p.id).length;
    const isDefault = (all.defaultPolicyId ?? STANDARD_POLICY_ID) === p.id;
    return [isDefault ? lr.isDefault : '', titles ? lr.jobTitleCount(titles) : ''].filter(Boolean).join(' · ');
  };
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <PageTitle>{lr.navPolicies}</PageTitle>
          <p className="muted">{lr.policiesIntro}</p>
        </div>
        {all?.setUp && (
          <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
            {lr.newPolicy}
          </button>
        )}
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {data.loading && !all ? (
        <SkeletonRows />
      ) : data.error || !all ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : (
        <>
          {!all.setUp && (
            <div className="notice notice-warn" role="status">
              <p>{lr.notSetUp}</p>
              <button
                type="button"
                className="btn btn-filled"
                disabled={setUp.busy}
                onClick={() =>
                  void setUp.run(async () => {
                    const res = await setUpPolicies(org.id);
                    setNotice(res.created || res.defaultSet ? lr.setUpDone : lr.setUpNothing);
                    data.reload();
                  })
                }
              >
                {setUp.busy ? t.saving : lr.setUp}
              </button>
              <FormError error={setUp.error} />
            </div>
          )}
          <TableWrap label={lr.navPolicies}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{lr.colPolicy}</th>
                  <th scope="col">{lr.colRules}</th>
                  <th scope="col">{lr.colFollowed}</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {all.policies.map((p) => {
                  const waiting = waitingChange(p, month);
                  return (
                    <tr key={p.id}>
                      <th scope="row">
                        {p.name}
                        {p.status === 'ARCHIVED' && <div className="muted small">{lr.archived}</div>}
                      </th>
                      <td>
                        {summaryOf(rulesIn(p, month))}
                        {waiting?.from && <div className="muted small">{lr.waitingFrom(waiting.from)}</div>}
                      </td>
                      <td>{followers(p)}</td>
                      <td className="cell-actions">
                        {all.setUp && p.status === 'ACTIVE' && (
                          <>
                            <button type="button" className="btn btn-text" onClick={() => setEditing(p)} aria-label={lr.editPolicyLabel(p.name)}>
                              {t.edit}
                            </button>
                            {p.id !== STANDARD_POLICY_ID && (
                              <button type="button" className="btn btn-text" onClick={() => setArchiving(p)} aria-label={lr.archiveTitle(p.name)}>
                                {lr.archivePolicy}
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
          {all.setUp && <JobTitles orgId={org.id} all={all} onSaved={data.reload} />}
        </>
      )}
      {editing && (
        <PolicyDialog
          orgId={org.id}
          policy={editing === 'new' ? null : editing}
          types={types}
          onClose={() => setEditing(null)}
          onDone={(from) => {
            setNotice(lr.savedFrom(from));
            data.reload();
          }}
        />
      )}
      {archiving && (
        <ConfirmWithReason
          title={lr.archiveTitle(archiving.name)}
          body={lr.archiveBody}
          confirmLabel={lr.archivePolicy}
          onClose={() => setArchiving(null)}
          onConfirm={async (reason) => {
            await archivePolicy(org.id, archiving.id, reason);
            setArchiving(null);
            data.reload();
          }}
        />
      )}
    </>
  );
}
