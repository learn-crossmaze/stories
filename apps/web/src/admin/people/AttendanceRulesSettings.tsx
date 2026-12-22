// Settings → Shifts & holidays → Checking in and the limits on changes: whether phones check in only at the branch,
// how many corrections a person may ask for in a month and how far back, and whether the kiosks take a photo at each
// card scan; the organization's and each branch's own (docs/DECISIONS.md D31, D56, D58, D140). Server: functions/src/hr/attendanceLimits.ts (attendance-setRules).
import { useState } from 'react';

import { attendanceRules, type AttendanceRules, setAttendanceRules } from '../../data/attendance';
import type { Branch } from '../../data/org';
import { ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { atx } from '../../strings/attendance';
import { ct } from '../../strings/control';
import { Dialog, DialogActions, Form, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { OverrideField, SourceBadge, sourceOf } from '../components/override';
import { useScopedBranches, useSettingsScope } from '../control/scope';
import { useWorkspace } from '../Workspace';

type Rules = { org: AttendanceRules; branches: Record<string, AttendanceRules> };

const areaText = (v: boolean | null) => (v ? atx.on : atx.off);
const limitText = (v: number | null, days = false) => (v === null ? atx.noLimit : days ? atx.daysN(v) : String(v));
const whole = (v: string, max: number) => (v.trim() === '' ? null : Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= max ? Number(v) : NaN);

/** The organization's rules (branch null) or one branch's own: each value may follow the organization. */
function RulesDialog({ orgId, branch, rules, onClose, onSaved }: { orgId: string; branch: Branch | null; rules: Rules; onClose: () => void; onSaved: () => void }) {
  const own = branch ? (rules.branches[branch.id] ?? { checkInArea: null, correctionsPerMonth: null, correctionDaysBack: null, kioskPhotos: null }) : rules.org;
  const org = rules.org;
  const [area, setArea] = useState<'ON' | 'OFF'>((own.checkInArea ?? org.checkInArea) ? 'ON' : 'OFF');
  const [areaOwn, setAreaOwn] = useState(own.checkInArea !== null);
  const [perMonth, setPerMonth] = useState(String(own.correctionsPerMonth ?? (branch ? (org.correctionsPerMonth ?? '') : '')));
  const [perMonthOwn, setPerMonthOwn] = useState(own.correctionsPerMonth !== null);
  const [daysBack, setDaysBack] = useState(String(own.correctionDaysBack ?? (branch ? (org.correctionDaysBack ?? '') : '')));
  const [daysBackOwn, setDaysBackOwn] = useState(own.correctionDaysBack !== null);
  const [photos, setPhotos] = useState<'ON' | 'OFF'>((own.kioskPhotos ?? org.kioskPhotos) ? 'ON' : 'OFF');
  const [photosOwn, setPhotosOwn] = useState(own.kioskPhotos !== null);
  const [touched, setTouched] = useState(false);
  const pm = whole(perMonth, 31);
  const db = whole(daysBack, 365);
  // A branch's own limit must be a number (leaving it empty is "use organisation setting").
  const errors = {
    perMonth: Number.isNaN(pm) || (branch && perMonthOwn && pm === null) ? atx.perMonthInvalid : undefined,
    daysBack: Number.isNaN(db) || (branch && daysBackOwn && db === null) ? atx.daysBackInvalid : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if ((!branch || perMonthOwn) && errors.perMonth) return;
    if ((!branch || daysBackOwn) && errors.daysBack) return;
    await setAttendanceRules(orgId, branch?.id ?? null, {
      checkInArea: !branch || areaOwn ? area === 'ON' : null,
      correctionsPerMonth: !branch || perMonthOwn ? pm : null,
      correctionDaysBack: !branch || daysBackOwn ? db : null,
      kioskPhotos: !branch || photosOwn ? photos === 'ON' : null,
    });
    onSaved();
    onClose();
  });
  const areaField = (
    <SelectField
      label={atx.areaLabel}
      name="checkInArea"
      value={area}
      onChange={setArea}
      options={[
        { value: 'OFF' as const, label: atx.off },
        { value: 'ON' as const, label: atx.on },
      ]}
    />
  );
  const photosField = (
    <SelectField
      label={atx.photosLabel}
      name="kioskPhotos"
      value={photos}
      onChange={setPhotos}
      hint={atx.photosHint}
      options={[
        { value: 'OFF' as const, label: atx.off },
        { value: 'ON' as const, label: atx.on },
      ]}
    />
  );
  const perMonthField = (
    <TextField
      label={atx.perMonthLabel}
      name="correctionsPerMonth"
      type="number"
      value={perMonth}
      onChange={setPerMonth}
      hint={branch ? undefined : atx.limitHint}
      error={touched ? errors.perMonth : undefined}
    />
  );
  const daysBackField = (
    <TextField
      label={atx.daysBackLabel}
      name="correctionDaysBack"
      type="number"
      value={daysBack}
      onChange={setDaysBack}
      hint={branch ? undefined : atx.limitHint}
      error={touched ? errors.daysBack : undefined}
    />
  );
  return (
    <Dialog title={branch ? atx.rulesTitleAt(branch.name) : atx.rulesTitleOrg} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        {branch ? (
          <>
            <OverrideField label={atx.areaLabel} own={areaOwn} onOwn={setAreaOwn} orgText={areaText(org.checkInArea)} disabled={busy}>
              {areaField}
            </OverrideField>
            <OverrideField label={atx.perMonthLabel} own={perMonthOwn} onOwn={setPerMonthOwn} orgText={limitText(org.correctionsPerMonth)} disabled={busy}>
              {perMonthField}
            </OverrideField>
            <OverrideField label={atx.daysBackLabel} own={daysBackOwn} onOwn={setDaysBackOwn} orgText={limitText(org.correctionDaysBack, true)} disabled={busy}>
              {daysBackField}
            </OverrideField>
            <OverrideField label={atx.photosLabel} own={photosOwn} onOwn={setPhotosOwn} orgText={areaText(org.kioskPhotos)} disabled={busy}>
              {photosField}
            </OverrideField>
          </>
        ) : (
          <>
            {areaField}
            {perMonthField}
            {daysBackField}
            {photosField}
          </>
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

export function AttendanceRulesSection({ orgId }: { orgId: string }) {
  const { myBranches } = useWorkspace();
  // Master Control set to one branch: its row alone, not the organisation's.
  const atBranch = useSettingsScope().branchId !== null;
  const shown = useScopedBranches(myBranches);
  const rules = useAsync(() => attendanceRules(orgId), [orgId]);
  const [editing, setEditing] = useState<Branch | 'org' | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  return (
    <section className="section" id="attendance-rules" aria-labelledby="attendance-rules-title">
      <h2 id="attendance-rules-title">{atx.rulesTitle}</h2>
      <p className="muted">{atx.rulesIntro}</p>
      {saved && <Notice tone="ok">{saved}</Notice>}
      {rules.loading ? (
        <SkeletonRows rows={2} />
      ) : rules.error || !rules.data ? (
        <ErrorState message={rules.error ?? t.errorGeneric} onRetry={rules.reload} />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ct.colBranch}</th>
                <th scope="col">{atx.colArea}</th>
                <th scope="col">{atx.colPerMonth}</th>
                <th scope="col">{atx.colDaysBack}</th>
                <th scope="col">{atx.colPhotos}</th>
                <th scope="col">
                  <span className="sr-only">{ct.actionsCol}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {!atBranch && (
                <tr>
                  <th scope="row">{atx.rulesOrg}</th>
                  <td>{areaText(rules.data.org.checkInArea)}</td>
                  <td>{limitText(rules.data.org.correctionsPerMonth)}</td>
                  <td>{limitText(rules.data.org.correctionDaysBack, true)}</td>
                  <td>{areaText(rules.data.org.kioskPhotos)}</td>
                  <td className="cell-actions">
                    <button type="button" className="btn btn-text" onClick={() => setEditing('org')} aria-label={`${ct.change}: ${atx.rulesOrg}`}>
                      {ct.change}
                    </button>
                  </td>
                </tr>
              )}
              {shown.map((b) => {
                const own = rules.data!.branches[b.id];
                const org = rules.data!.org;
                return (
                  <tr key={b.id}>
                    <th scope="row">{b.name}</th>
                    <td>
                      {areaText(own?.checkInArea ?? org.checkInArea)}
                      <div>
                        <SourceBadge from={sourceOf(own?.checkInArea)} />
                      </div>
                    </td>
                    <td>
                      {limitText(own?.correctionsPerMonth ?? org.correctionsPerMonth)}
                      <div>
                        <SourceBadge from={sourceOf(own?.correctionsPerMonth)} />
                      </div>
                    </td>
                    <td>
                      {limitText(own?.correctionDaysBack ?? org.correctionDaysBack, true)}
                      <div>
                        <SourceBadge from={sourceOf(own?.correctionDaysBack)} />
                      </div>
                    </td>
                    <td>
                      {areaText(own?.kioskPhotos ?? org.kioskPhotos)}
                      <div>
                        <SourceBadge from={sourceOf(own?.kioskPhotos)} />
                      </div>
                    </td>
                    <td className="cell-actions">
                      <button type="button" className="btn btn-text" onClick={() => setEditing(b)} aria-label={`${ct.change}: ${b.name}`}>
                        {ct.change}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && rules.data && (
        <RulesDialog
          orgId={orgId}
          branch={editing === 'org' ? null : editing}
          rules={rules.data}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setSaved(editing === 'org' ? atx.rulesSaved : ct.savedFor(editing.name));
            rules.reload();
          }}
        />
      )}
    </section>
  );
}
