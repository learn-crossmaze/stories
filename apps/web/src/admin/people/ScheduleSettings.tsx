// HR settings: shifts and holidays.
import { useState } from 'react';

import { command } from '../../data/api';
import { type Holiday, listHolidays, listShifts, setBranchTimings, type Shift, type ShiftTimings } from '../../data/attendance';
import type { Branch } from '../../data/org';
import { ErrorState, Icon, SkeletonRows, StatusBadge, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { ht } from '../../strings/hr';
import { ConfirmWithReason, Dialog, DialogActions, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { OverrideField, SourceBadge } from '../components/override';
import { useSettingsScope } from '../control/scope';
import { useWorkspace } from '../Workspace';

const isTime = (v: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const isCount = (v: string, max: number) => /^\d+$/.test(v) && Number(v) <= max;

type TimingForm = Record<keyof ShiftTimings, string>;

const timingForm = (x?: ShiftTimings): TimingForm => ({
  start: x?.start ?? '09:30',
  end: x?.end ?? '18:00',
  breakMinutes: String(x?.breakMinutes ?? 30),
  graceMinutes: String(x?.graceMinutes ?? 10),
  halfDayMinutes: String(x?.halfDayMinutes ?? 240),
  fullDayMinutes: String(x?.fullDayMinutes ?? 480),
});

function timingErrors(f: TimingForm) {
  return {
    start: isTime(f.start) ? undefined : 'Use HH:MM.',
    end: !isTime(f.end) ? 'Use HH:MM.' : f.end === f.start ? 'Must differ from the start.' : undefined,
    breakMinutes: isCount(f.breakMinutes, 240) ? undefined : '0 to 240.',
    graceMinutes: isCount(f.graceMinutes, 120) ? undefined : '0 to 120.',
    halfDayMinutes: isCount(f.halfDayMinutes, 1440) ? undefined : 'Enter minutes.',
    fullDayMinutes: !isCount(f.fullDayMinutes, 1440) ? 'Enter minutes.' : Number(f.fullDayMinutes) < Number(f.halfDayMinutes) ? 'At least the half-day minutes.' : undefined,
  };
}

const timings = (f: TimingForm): ShiftTimings => ({
  start: f.start,
  end: f.end,
  breakMinutes: Number(f.breakMinutes),
  graceMinutes: Number(f.graceMinutes),
  halfDayMinutes: Number(f.halfDayMinutes),
  fullDayMinutes: Number(f.fullDayMinutes),
});

/** The timing fields of a shift, or of a branch's own timings for it. */
function TimingFields({ f, set, error }: { f: TimingForm; set: (k: keyof TimingForm) => (v: string) => void; error: (k: keyof TimingForm) => string | undefined }) {
  return (
    <>
      <TextField label={ht.shiftBreak} type="number" value={f.breakMinutes} onChange={set('breakMinutes')} error={error('breakMinutes')} />
      <TextField label={ht.shiftStart} type="time" value={f.start} onChange={set('start')} error={error('start')} />
      <TextField label={ht.shiftEnd} type="time" value={f.end} onChange={set('end')} error={error('end')} />
      <TextField label={ht.shiftGrace} type="number" value={f.graceMinutes} onChange={set('graceMinutes')} error={error('graceMinutes')} />
      <TextField label={ht.shiftHalf} type="number" value={f.halfDayMinutes} onChange={set('halfDayMinutes')} error={error('halfDayMinutes')} />
      <TextField label={ht.shiftFull} type="number" value={f.fullDayMinutes} onChange={set('fullDayMinutes')} error={error('fullDayMinutes')} />
    </>
  );
}

function ShiftDialog({ orgId, shift, onClose, onSaved }: { orgId: string; shift?: Shift; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(shift?.name ?? '');
  const [f, setF] = useState(timingForm(shift));
  const set = (k: keyof TimingForm) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const [touched, setTouched] = useState(false);
  const errors = { name: name.trim().length >= 2 ? undefined : t.required, ...timingErrors(f) };
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await command('shifts-save', { orgId, ...(shift ? { shiftId: shift.id } : {}), name: name.trim(), ...timings(f) });
    onSaved();
    onClose();
  });
  const e = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={shift ? ht.shiftEdit : ht.shiftNew} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        <div className="form-grid">
          <TextField label={ht.shiftName} value={name} onChange={setName} error={e('name')} />
          <TimingFields f={f} set={set} error={e} />
        </div>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

/** One branch's timings for a shift: its own, or the shift's ("Use organisation setting"). */
function BranchTimingsForm({ orgId, shift, branch, onClose, onSaved }: { orgId: string; shift: Shift; branch: Branch; onClose: () => void; onSaved: () => void }) {
  const mine = shift.branches?.[branch.id];
  const [own, setOwn] = useState(!!mine);
  const [f, setF] = useState(timingForm(mine ?? shift));
  const set = (k: keyof TimingForm) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const [touched, setTouched] = useState(false);
  const errors = timingErrors(f);
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (own && Object.values(errors).some(Boolean)) return;
    await setBranchTimings(orgId, shift.id, branch.id, own ? timings(f) : null);
    onSaved();
    onClose();
  });
  return (
    <form onSubmit={submit} noValidate>
      <OverrideField label={ht.shiftTimingsAt(branch.name)} own={own} onOwn={setOwn} orgText={ht.shiftTimings(shift)} disabled={busy}>
        <div className="form-grid">
          <TimingFields f={f} set={set} error={(k) => (touched ? errors[k] : undefined)} />
        </div>
      </OverrideField>
      <FormError error={error} />
      <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
    </form>
  );
}

function BranchTimingsDialog({ orgId, shift, onClose, onSaved }: { orgId: string; shift: Shift; onClose: () => void; onSaved: () => void }) {
  const { branches } = useWorkspace();
  const scope = useSettingsScope();
  const active = branches.filter((b) => b.status === 'ACTIVE');
  // Opened at the branch Master Control is set to.
  const [branchId, setBranchId] = useState(active.find((b) => b.id === scope.branchId)?.id ?? active[0]?.id ?? '');
  const branch = active.find((b) => b.id === branchId);
  return (
    <Dialog title={ht.shiftAtBranches(shift.name)} subtitle={ht.shiftAtBranchesIntro} onClose={onClose}>
      <SelectField label={ct.colBranch} value={branchId} onChange={setBranchId} options={active.map((b) => ({ value: b.id, label: b.name }))} />
      {/* A fresh form for each branch: its own values, not the last branch's. */}
      {branch ? <BranchTimingsForm key={branch.id} orgId={orgId} shift={shift} branch={branch} onClose={onClose} onSaved={onSaved} /> : <p className="muted">{t.branchesEmpty}</p>}
    </Dialog>
  );
}

export function ShiftsSection({ orgId }: { orgId: string }) {
  const { branches } = useWorkspace();
  // Master Control set to one branch: shifts themselves are the organisation's, so only that branch's own timings
  // can change here.
  const atBranch = useSettingsScope().branchId;
  const shifts = useAsync(() => listShifts(orgId), [orgId]);
  const [editing, setEditing] = useState<Shift | 'new' | null>(null);
  const [atBranches, setAtBranches] = useState<Shift | null>(null);
  const nameOf = (id: string) => branches.find((b) => b.id === id)?.name ?? id;
  const [archiving, setArchiving] = useState<Shift | null>(null);
  return (
    <section className="section" aria-labelledby="shifts">
      <div className="page-header-row">
        <h2 id="shifts">{ht.shifts}</h2>
        {!atBranch && (
          <button type="button" className="btn btn-outlined" onClick={() => setEditing('new')}>
            <Icon name="plus" /> {ht.shiftNew}
          </button>
        )}
      </div>
      <p className="muted">{atBranch ? ht.shiftsAtBranchIntro : ht.shiftsIntro}</p>
      {shifts.loading ? (
        <SkeletonRows rows={2} />
      ) : shifts.error ? (
        <ErrorState message={shifts.error} onRetry={shifts.reload} />
      ) : !shifts.data?.length ? (
        <p className="muted">{ht.shiftsEmpty}</p>
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ht.shiftName}</th>
                <th scope="col">{ht.shiftStart}</th>
                <th scope="col">{ht.colStatus}</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shifts.data.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>
                    {s.start}–{s.end}
                    <div className="muted small">
                      {ht.shiftBreak.replace(' (minutes)', '')} {s.breakMinutes} min · {ht.shiftGrace.split(' (')[0]} {s.graceMinutes} min
                    </div>
                    {Object.entries(s.branches ?? {})
                      .filter(([branchId]) => !atBranch || branchId === atBranch)
                      .map(([branchId, own]) => (
                        <div key={branchId} className="small">
                          {nameOf(branchId)}: {ht.shiftTimings(own)} <SourceBadge from="branch" />
                        </div>
                      ))}
                  </td>
                  <td>
                    <StatusBadge status={s.status} />
                  </td>
                  <td className="cell-actions">
                    {s.status === 'ACTIVE' && (
                      <>
                        {!atBranch && (
                          <button type="button" className="btn btn-text" onClick={() => setEditing(s)} aria-label={`${t.edit} ${s.name}`}>
                            {t.edit}
                          </button>
                        )}
                        <button type="button" className="btn btn-text" onClick={() => setAtBranches(s)} aria-label={ht.shiftAtBranchesFor(s.name)}>
                          {ht.shiftAtBranchesButton}
                        </button>
                        {!atBranch && (
                          <button type="button" className="btn btn-text" onClick={() => setArchiving(s)} aria-label={`${t.archive} ${s.name}`}>
                            {t.archive}
                          </button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && <ShiftDialog orgId={orgId} shift={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={shifts.reload} />}
      {atBranches && <BranchTimingsDialog orgId={orgId} shift={atBranches} onClose={() => setAtBranches(null)} onSaved={shifts.reload} />}
      {archiving && (
        <ConfirmWithReason
          title={ht.shiftArchiveTitle(archiving.name)}
          body={ht.shiftArchiveBody}
          confirmLabel={t.archive}
          onClose={() => setArchiving(null)}
          onConfirm={async (reason) => {
            await command('shifts-archive', { orgId, shiftId: archiving.id, reason });
            setArchiving(null);
            shifts.reload();
          }}
        />
      )}
    </section>
  );
}

function HolidayDialog({ orgId, onClose, onSaved }: { orgId: string; onClose: () => void; onSaved: () => void }) {
  const { branches } = useWorkspace();
  const atBranch = useSettingsScope().branchId;
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  // Master Control set to one branch: a holiday for that branch, unless more are ticked.
  const [picked, setPicked] = useState<string[]>(atBranch ? [atBranch] : []);
  const [touched, setTouched] = useState(false);
  const errors = { date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? undefined : t.required, name: name.trim().length >= 2 ? undefined : t.required };
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.date || errors.name) return;
    await command('holidays-save', { orgId, date, name: name.trim(), branchIds: picked });
    onSaved();
    onClose();
  });
  return (
    <Dialog title={ht.holidayNew} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <TextField label={ht.holidayDate} type="date" value={date} onChange={setDate} error={touched ? errors.date : undefined} />
        <TextField label={ht.holidayName} value={name} onChange={setName} error={touched ? errors.name : undefined} />
        <fieldset className="choices">
          <legend>{ht.holidayBranches}</legend>
          <p className="muted small">{ht.holidayBranchesHint}</p>
          {branches
            .filter((b) => b.status === 'ACTIVE')
            .map((b) => (
              <label key={b.id} className="check">
                <input type="checkbox" checked={picked.includes(b.id)} onChange={() => setPicked(picked.includes(b.id) ? picked.filter((x) => x !== b.id) : [...picked, b.id])} /> {b.name}
              </label>
            ))}
        </fieldset>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

export function HolidaysSection({ orgId }: { orgId: string }) {
  const { branchName } = useWorkspace();
  // Master Control set to one branch: the holidays kept there, and only that branch's own can be removed (one for
  // every branch, or for others too, is the organisation's).
  const atBranch = useSettingsScope().branchId;
  const [year, setYear] = useState(new Date().getFullYear().toString());
  const holidays = useAsync(() => listHolidays(orgId, year), [orgId, year]);
  const [adding, setAdding] = useState(false);
  const { busy, error, run } = useAction();
  const remove = (h: Holiday) =>
    run(async () => {
      await command('holidays-remove', { orgId, date: h.date });
      holidays.reload();
    });
  return (
    <section className="section" aria-labelledby="holidays">
      <div className="page-header-row">
        <h2 id="holidays">{ht.holidays}</h2>
        <div className="row">
          <label className="field-inline">
            <span className="sr-only">Year</span>
            <select value={year} onChange={(e) => setYear(e.target.value)}>
              {[-1, 0, 1].map((d) => {
                const y = String(new Date().getFullYear() + d);
                return (
                  <option key={y} value={y}>
                    {y}
                  </option>
                );
              })}
            </select>
          </label>
          <button type="button" className="btn btn-outlined" onClick={() => setAdding(true)}>
            <Icon name="plus" /> {ht.holidayNew}
          </button>
        </div>
      </div>
      <p className="muted">{ht.holidaysIntro}</p>
      <FormError error={error} />
      {holidays.loading ? (
        <SkeletonRows rows={2} />
      ) : holidays.error ? (
        <ErrorState message={holidays.error} onRetry={holidays.reload} />
      ) : !holidays.data?.length ? (
        <p className="muted">{ht.holidaysEmpty(year)}</p>
      ) : (
        <ul className="plain-list holiday-list">
          {holidays.data
            .filter((h) => !atBranch || !h.branchIds.length || h.branchIds.includes(atBranch))
            .map((h) => (
              <li key={h.id}>
                <span className="mono">{h.date}</span>
                <span>
                  {h.name}
                  <span className="muted small"> · {h.branchIds.length ? h.branchIds.map(branchName).join(', ') : ht.holidayAllBranches}</span>
                </span>
                {(!atBranch || (h.branchIds.length === 1 && h.branchIds[0] === atBranch)) && (
                  <button type="button" className="btn btn-text" disabled={busy} onClick={() => void remove(h)} aria-label={`${ht.holidayRemove} ${h.name}`}>
                    {ht.holidayRemove}
                  </button>
                )}
              </li>
            ))}
        </ul>
      )}
      {adding && <HolidayDialog orgId={orgId} onClose={() => setAdding(false)} onSaved={holidays.reload} />}
    </section>
  );
}
