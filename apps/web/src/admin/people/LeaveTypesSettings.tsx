// HR settings: leave types, and the ones each branch uses (docs/DECISIONS.md D31).
import { useState } from 'react';

import { command } from '../../data/api';
import { branchLeaveTypes, COMP_OFF_TYPE, type LeaveType, listLeaveTypes, setBranchLeaveTypes } from '../../data/leave';
import type { Branch } from '../../data/org';
import { ErrorState, Icon, SkeletonRows, StatusBadge, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { ht } from '../../strings/hr';
import { ConfirmWithReason, Dialog, DialogActions, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { OverrideField, SourceBadge, sourceOf } from '../components/override';
import { useWorkspace } from '../Workspace';
import { AwayWarningSection } from './AwayWarningSettings';

const isDays = (v: string) => /^(?:\d+|\d+\.\d+)$/.test(v) && Number(v) <= 365;

function LeaveTypeDialog({ orgId, type, onClose, onSaved }: { orgId: string; type?: LeaveType; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: type?.name ?? '',
    code: type?.code ?? '',
    annualQuota: String(type?.annualQuota ?? 12),
    accrual: type?.accrual ?? ('MONTHLY' as LeaveType['accrual']),
    carryForwardMax: String(type?.carryForwardMax ?? 0),
    paid: type?.paid ?? true,
    allowHalfDay: type?.allowHalfDay ?? true,
    unlimited: type?.unlimited ?? false,
  });
  const set = <K extends keyof typeof f>(k: K) => (v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const [touched, setTouched] = useState(false);
  const errors = {
    name: f.name.trim().length >= 2 ? undefined : t.required,
    code: /^[A-Z0-9]{1,5}$/.test(f.code.trim().toUpperCase()) ? undefined : '1–5 letters or digits.',
    annualQuota: f.unlimited || f.accrual === 'MANUAL' || (isDays(f.annualQuota) && Number(f.annualQuota) > 0) ? undefined : 'Enter days, e.g. 12.',
    carryForwardMax: isDays(f.carryForwardMax) ? undefined : 'Enter days, or 0.',
  };
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await command('leaveTypes-save', {
      orgId,
      ...(type ? { typeId: type.id } : {}),
      name: f.name.trim(),
      code: f.code.trim().toUpperCase(),
      paid: f.paid,
      annualQuota: f.unlimited || f.accrual === 'MANUAL' ? 0 : Number(f.annualQuota),
      accrual: f.accrual,
      carryForwardMax: f.unlimited ? 0 : Number(f.carryForwardMax),
      allowHalfDay: f.allowHalfDay,
      unlimited: f.unlimited,
    });
    onSaved();
    onClose();
  });
  const e = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={type ? ht.leaveTypeEdit : ht.leaveTypeNew} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        <div className="form-grid">
          <TextField label={ht.leaveTypeName} value={f.name} onChange={set('name')} error={e('name')} />
          <TextField label={ht.leaveTypeCode} hint={ht.leaveTypeCodeHint} value={f.code} onChange={set('code')} error={e('code')} />
          {!f.unlimited && (
            <>
              <SelectField label={ht.leaveAccrual} value={f.accrual} onChange={set('accrual')} options={(['MONTHLY', 'YEARLY', 'MANUAL'] as const).map((a) => ({ value: a, label: ht.accruals[a] }))} />
              {f.accrual !== 'MANUAL' && <TextField label={ht.leaveQuota} type="number" value={f.annualQuota} onChange={set('annualQuota')} error={e('annualQuota')} />}
              <TextField label={ht.leaveCarry} type="number" value={f.carryForwardMax} onChange={set('carryForwardMax')} error={e('carryForwardMax')} />
            </>
          )}
        </div>
        <fieldset className="choices">
          <legend className="sr-only">{ht.leaveTypes}</legend>
          <label className="check">
            <input type="checkbox" checked={f.paid} onChange={(ev) => set('paid')(ev.target.checked)} /> {ht.leavePaid}
          </label>
          <label className="check">
            <input type="checkbox" checked={f.allowHalfDay} onChange={(ev) => set('allowHalfDay')(ev.target.checked)} /> {ht.leaveAllowHalf}
          </label>
          <label className="check">
            <input type="checkbox" checked={f.unlimited} onChange={(ev) => set('unlimited')(ev.target.checked)} /> {ht.leaveUnlimited}
          </label>
        </fieldset>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

export function LeaveTypesSection({ orgId }: { orgId: string }) {
  const types = useAsync(() => listLeaveTypes(orgId), [orgId]);
  const byBranch = useAsync(() => branchLeaveTypes(orgId), [orgId]);
  const [editing, setEditing] = useState<LeaveType | 'new' | null>(null);
  const [archiving, setArchiving] = useState<LeaveType | null>(null);
  return (
    <section className="section" aria-labelledby="leave-types">
      <div className="page-header-row">
        <h2 className="sr-only" id="leave-types">{ht.leaveTypes}</h2>
        <button type="button" className="btn btn-outlined" onClick={() => setEditing('new')}>
          <Icon name="plus" /> {ht.leaveTypeNew}
        </button>
      </div>
      <p className="muted">{ht.leaveTypesIntro}</p>
      {types.loading ? (
        <SkeletonRows rows={3} />
      ) : types.error ? (
        <ErrorState message={types.error} onRetry={types.reload} />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ht.leaveTypeName}</th>
                <th scope="col">{ht.colStatus}</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {(types.data ?? []).map((ty) => (
                <tr key={ty.id}>
                  <td>
                    {ty.name} ({ty.code})
                    <div className="muted small">{ht.leaveFlags(ty)}</div>
                  </td>
                  <td>
                    <StatusBadge status={ty.status} />
                  </td>
                  <td className="cell-actions">
                    {ty.status === 'ACTIVE' && (
                      <>
                        <button type="button" className="btn btn-text" onClick={() => setEditing(ty)} aria-label={`${t.edit} ${ty.name}`}>
                          {t.edit}
                        </button>
                        <button type="button" className="btn btn-text" onClick={() => setArchiving(ty)} aria-label={`${t.archive} ${ty.name}`}>
                          {t.archive}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && <LeaveTypeDialog orgId={orgId} type={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={types.reload} />}
      {archiving && (
        <ConfirmWithReason
          title={ht.leaveTypeArchiveTitle(archiving.name)}
          body={ht.leaveTypeArchiveBody}
          confirmLabel={t.archive}
          onClose={() => setArchiving(null)}
          onConfirm={async (reason) => {
            await command('leaveTypes-archive', { orgId, typeId: archiving.id, reason });
            setArchiving(null);
            types.reload();
          }}
        />
      )}
      {types.data && byBranch.data && <BranchTypes orgId={orgId} types={types.data} byBranch={byBranch.data} onSaved={byBranch.reload} />}
      <AwayWarningSection orgId={orgId} />
    </section>
  );
}

/** One branch's leave types: a list of its own, or every type of the organization. */
function BranchTypesDialog({ orgId, branch, types, own, onClose, onSaved }: { orgId: string; branch: Branch; types: LeaveType[]; own: string[] | undefined; onClose: () => void; onSaved: () => void }) {
  // Comp-off is not on a branch's list: each person's leave policy decides it.
  const active = types.filter((ty) => ty.status === 'ACTIVE' && ty.id !== COMP_OFF_TYPE);
  const [mine, setMine] = useState(!!own);
  const [picked, setPicked] = useState<string[]>(own ?? active.map((ty) => ty.id));
  const [touched, setTouched] = useState(false);
  const missing = mine && !picked.some((id) => active.some((ty) => ty.id === id));
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (missing) return;
    await setBranchLeaveTypes(orgId, branch.id, mine ? picked.filter((id) => active.some((ty) => ty.id === id)) : null);
    onSaved();
    onClose();
  });
  return (
    <Dialog title={ht.leaveTypesAt(branch.name)} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <OverrideField label={ht.leaveTypesUsed} own={mine} onOwn={setMine} orgText={ht.leaveTypesEvery} disabled={busy}>
          <div className="choices">
            {active.map((ty) => (
              <label key={ty.id} className="check">
                <input
                  type="checkbox"
                  checked={picked.includes(ty.id)}
                  onChange={(e) => setPicked((p) => (e.target.checked ? [...p, ty.id] : p.filter((x) => x !== ty.id)))}
                />
                {ty.name} ({ty.code})
              </label>
            ))}
            {touched && missing && <span className="field-error">{ht.leaveTypesPickOne}</span>}
            <span className="muted small">{ht.leaveTypesCompOff}</span>
          </div>
        </OverrideField>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

/** Which leave types each active branch uses, and where that comes from. */
function BranchTypes({ orgId, types, byBranch, onSaved }: { orgId: string; types: LeaveType[]; byBranch: Record<string, string[]>; onSaved: () => void }) {
  const { branches } = useWorkspace();
  const [editing, setEditing] = useState<Branch | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const active = branches.filter((b) => b.status === 'ACTIVE');
  if (!active.length) return null;
  const names = (ids: string[]) =>
    ids
      .map((id) => types.find((ty) => ty.id === id))
      .filter((ty): ty is LeaveType => !!ty)
      .map((ty) => ty.name)
      .join(', ');
  return (
    <section className="section" aria-labelledby="leave-by-branch">
      <h2 id="leave-by-branch">{ct.byBranch}</h2>
      <p className="muted">{ht.leaveByBranchIntro}</p>
      {saved && <Notice tone="ok">{saved}</Notice>}
      <TableWrap>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{ct.colBranch}</th>
              <th scope="col">{ht.leaveTypesUsed}</th>
              <th scope="col">
                <span className="sr-only">{ct.actionsCol}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {active.map((b) => (
              <tr key={b.id}>
                <td>{b.name}</td>
                <td>
                  {byBranch[b.id] ? names(byBranch[b.id]) : ht.leaveTypesEvery}
                  <div>
                    <SourceBadge from={sourceOf(byBranch[b.id])} />
                  </div>
                </td>
                <td className="cell-actions">
                  <button type="button" className="btn btn-text" onClick={() => setEditing(b)} aria-label={`${ct.change}: ${b.name}`}>
                    {ct.change}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {editing && (
        <BranchTypesDialog
          orgId={orgId}
          branch={editing}
          types={types}
          own={byBranch[editing.id]}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setSaved(ct.savedFor(editing.name));
            onSaved();
          }}
        />
      )}
    </section>
  );
}
