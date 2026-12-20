// Attendance → Check-in places: each branch's check-in area (set standing at the branch, or typed) and the days
// people work at another branch or in the field (docs/HRMS.md §8, "Where staff check in").
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { AREA_RADIUS, attendanceRules, type CheckInArea, currentPosition, type FieldDay, listFieldDays, removeFieldDay, rulesAt, setCheckInArea, setFieldDays } from '../../data/attendance';
import { type Employee, listEmployees } from '../../data/hr';
import type { Branch } from '../../data/org';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { EmptyState, ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { confirmAsk } from '../../shared/askHost';
import { t } from '../../strings';
import { atx } from '../../strings/attendance';
import { ct } from '../../strings/control';
import { ht } from '../../strings/hr';
import { Dialog, DialogActions, Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];
const numberOk = (v: string, min: number, max: number) => v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max;

/** Sets a branch's area: the manager's own position (standing at the branch), or typed in, and a radius. */
function AreaDialog({ orgId, branch, onClose, onSaved }: { orgId: string; branch: Branch; onClose: () => void; onSaved: (message: string) => void }) {
  const start = branch.checkInArea ?? (branch.delivery?.location ? { ...branch.delivery.location, radiusM: AREA_RADIUS.standard } : null);
  const [lat, setLat] = useState(start ? String(start.lat) : '');
  const [lng, setLng] = useState(start ? String(start.lng) : '');
  const [radius, setRadius] = useState(String(start?.radiusM ?? AREA_RADIUS.standard));
  const [touched, setTouched] = useState(false);
  const [locating, setLocating] = useState(false);
  const [fix, setFix] = useState<string | null>(null);
  const errors = {
    lat: numberOk(lat, -90, 90) ? undefined : atx.latitudeInvalid,
    lng: numberOk(lng, -180, 180) ? undefined : atx.longitudeInvalid,
    radius: numberOk(radius, AREA_RADIUS.min, AREA_RADIUS.max) && Number.isInteger(Number(radius)) ? undefined : atx.radiusInvalid(AREA_RADIUS.min, AREA_RADIUS.max),
  };
  const locate = async () => {
    setLocating(true);
    setFix(null);
    const here = await currentPosition(20_000);
    setLocating(false);
    if (!here) return setFix(atx.locationFailed);
    setLat(here.lat.toFixed(6));
    setLng(here.lng.toFixed(6));
    setFix(here.accuracy > Number(radius || AREA_RADIUS.standard) ? atx.locatedVague(here.accuracy) : atx.located(here.accuracy));
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.lat || errors.lng || errors.radius) return;
    const area: CheckInArea = { lat: Number(lat), lng: Number(lng), radiusM: Number(radius) };
    await setCheckInArea(orgId, branch.id, area);
    onSaved(atx.areaSaved(branch.name));
    onClose();
  });
  return (
    <Dialog title={atx.areaDialogTitle(branch.name)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <button type="button" className="btn btn-outlined" onClick={() => void locate()} disabled={locating || busy}>
          {locating ? atx.locating : atx.useMyLocation}
        </button>
        {fix && (
          <p className="field-hint" role="status">
            {fix}
          </p>
        )}
        <div className="form-grid">
          <TextField label={atx.latitude} name="area.lat" type="number" value={lat} onChange={setLat} error={touched ? errors.lat : undefined} />
          <TextField label={atx.longitude} name="area.lng" type="number" value={lng} onChange={setLng} error={touched ? errors.lng : undefined} />
        </div>
        <TextField
          label={atx.radius}
          name="area.radiusM"
          type="number"
          value={radius}
          onChange={setRadius}
          hint={atx.radiusHint(AREA_RADIUS.min, AREA_RADIUS.max)}
          error={touched ? errors.radius : undefined}
        />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function Areas({ orgId }: { orgId: string }) {
  const { claims } = useAuth();
  const { myBranches, reloadBranches } = useWorkspace();
  const rules = useAsync(() => attendanceRules(orgId), [orgId]);
  const [editing, setEditing] = useState<Branch | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const act = useAction();
  const mine = myBranches.filter((b) => can(claims, 'attendance.view', orgId, b.id));
  const clear = async (b: Branch) => {
    if (!(await confirmAsk({ title: atx.clearAreaTitle(b.name), message: atx.clearAreaBody, confirmLabel: atx.clearArea, danger: true }))) return;
    if (await act.run(() => setCheckInArea(orgId, b.id, null), b.id)) {
      setNotice(atx.areaCleared(b.name));
      reloadBranches();
    }
  };
  return (
    <section className="section" aria-labelledby="checkin-areas">
      <h2 id="checkin-areas">{atx.areaTitle}</h2>
      <p className="muted">{atx.areaIntro}</p>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={act.error} />
      <TableWrap>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{atx.registerFor}</th>
              <th scope="col">{atx.colWhere}</th>
              <th scope="col">
                <span className="sr-only">{ct.actionsCol}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {mine.map((b) => {
              const area = b.checkInArea ?? null;
              const on = rules.data ? rulesAt(rules.data, b.id).checkInArea : null;
              const manage = can(claims, 'attendance.manage', orgId, b.id);
              return (
                <tr key={b.id}>
                  <th scope="row">{b.name}</th>
                  <td>
                    {area ? atx.areaShown(area.lat, area.lng, area.radiusM) : atx.areaNone}
                    {on !== null && <div className="muted small">{on ? atx.ruleOn : atx.ruleOff}</div>}
                  </td>
                  <td className="cell-actions">
                    {manage && (
                      <button type="button" className="btn btn-text" onClick={() => setEditing(b)} aria-label={`${area ? atx.changeArea : atx.setArea}: ${b.name}`}>
                        {area ? atx.changeArea : atx.setArea}
                      </button>
                    )}
                    {manage && area && (
                      <button type="button" className="btn btn-text danger" disabled={act.busy} onClick={() => void clear(b)} aria-label={`${atx.clearArea}: ${b.name}`}>
                        {atx.clearArea}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
      {editing && (
        <AreaDialog
          orgId={orgId}
          branch={editing}
          onClose={() => setEditing(null)}
          onSaved={(m) => {
            setNotice(m);
            reloadBranches();
          }}
        />
      )}
    </section>
  );
}

/** Marks someone as working at another branch, or in the field, from one day to another. */
function FieldDaysDialog({ orgId, people, onClose, onSaved }: { orgId: string; people: Employee[]; onClose: () => void; onSaved: (message: string) => void }) {
  const { branches: branchList } = useWorkspace();
  const { user } = useAuth();
  const choosable = people.filter((p) => p.uid !== user?.uid);
  const [employeeId, setEmployeeId] = useState('');
  const [kind, setKind] = useState<'BRANCH' | 'FIELD'>('BRANCH');
  const [atBranchId, setAtBranchId] = useState('');
  const [from, setFrom] = useState(todayIST());
  const [to, setTo] = useState(todayIST());
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const person = choosable.find((p) => p.id === employeeId);
  const branches = branchList.filter((b) => b.status === 'ACTIVE' && b.id !== person?.branchId);
  const errors = {
    employeeId: employeeId ? undefined : atx.pickPerson,
    atBranchId: kind === 'FIELD' || atBranchId ? undefined : atx.pickBranch,
    to: from && to && to >= from ? undefined : atx.pickDates,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.employeeId || errors.atBranchId || errors.to) return;
    const res = await setFieldDays(orgId, { employeeId, from, to, kind, atBranchId: kind === 'BRANCH' ? atBranchId : null, note: note.trim() });
    onSaved(atx.fieldSaved(res.days));
    onClose();
  });
  return (
    <Dialog title={atx.fieldDialogTitle} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <SelectField
          label={atx.person}
          name="employeeId"
          value={employeeId}
          onChange={setEmployeeId}
          options={[{ value: '', label: '—' }, ...choosable.map((p) => ({ value: p.id, label: `${p.fullName} (${p.code})` }))]}
          error={touched ? errors.employeeId : undefined}
        />
        <SelectField
          label={atx.kind}
          name="kind"
          value={kind}
          onChange={(v) => setKind(v)}
          options={[
            { value: 'BRANCH' as const, label: atx.kindBranch },
            { value: 'FIELD' as const, label: atx.kindField },
          ]}
        />
        {kind === 'BRANCH' && (
          <SelectField
            label={atx.atBranch}
            name="atBranchId"
            value={atBranchId}
            onChange={setAtBranchId}
            options={[{ value: '', label: '—' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
            error={touched ? errors.atBranchId : undefined}
          />
        )}
        <div className="form-grid">
          <TextField label={atx.from} name="from" type="date" value={from} onChange={setFrom} />
          <TextField label={atx.to} name="to" type="date" value={to} onChange={setTo} error={touched ? errors.to : undefined} />
        </div>
        <TextField label={atx.note} name="note" value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function FieldDays({ orgId, scope }: { orgId: string; scope: string[] | 'ALL' }) {
  const { claims, user } = useAuth();
  const { branchName } = useWorkspace();
  const scopeKey = JSON.stringify(scope);
  const today = todayIST();
  const list = useAsync(() => listFieldDays(orgId, today, scope), [orgId, today, scopeKey]);
  const people = useAsync(async () => (await listEmployees(orgId, scope)).filter((e) => WORKING.includes(e.status)), [orgId, scopeKey]);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const act = useAction();
  const manageable = (people.data ?? []).filter((e) => (e.branchId ? can(claims, 'attendance.manage', orgId, e.branchId) : can(claims, 'attendance.manage', orgId) && scope === 'ALL'));
  const mayChange = (f: FieldDay) => manageable.some((e) => e.id === f.employeeId && e.uid !== user?.uid);
  const remove = async (f: FieldDay) => {
    if (await act.run(() => removeFieldDay(orgId, f.employeeId, f.date), f.id)) {
      setNotice(atx.fieldRemoved);
      list.reload();
    }
  };
  return (
    <section className="section" aria-labelledby="field-days">
      <div className="page-header-row">
        <h2 id="field-days">{atx.fieldTitle}</h2>
        {manageable.length > 0 && (
          <button type="button" className="btn btn-outlined" onClick={() => setAdding(true)}>
            {atx.addFieldDays}
          </button>
        )}
      </div>
      <p className="muted">{atx.fieldIntro}</p>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={act.error} />
      {list.loading ? (
        <SkeletonRows rows={3} />
      ) : list.error || !list.data ? (
        <ErrorState message={list.error ?? t.errorGeneric} onRetry={list.reload} />
      ) : !list.data.length ? (
        <EmptyState icon="calendar" title={atx.fieldNone} message="" />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{atx.colDate}</th>
                <th scope="col">{ht.colName}</th>
                <th scope="col">{atx.colWhere}</th>
                <th scope="col">{atx.colSetBy}</th>
                <th scope="col">
                  <span className="sr-only">{ct.actionsCol}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((f) => (
                <tr key={f.id}>
                  <td className="nowrap">{f.date}</td>
                  <td>
                    <Link to={paths.adminEmployee(f.employeeId)}>{f.employeeName}</Link>
                    <div className="muted small">{f.branchId ? branchName(f.branchId) : ht.headOffice}</div>
                  </td>
                  <td>
                    {atx.fieldKind(f.kind, f.atBranchName)}
                    {f.note && <div className="muted small">{f.note}</div>}
                  </td>
                  <td className="small">{f.setByEmail ?? ''}</td>
                  <td className="cell-actions">
                    {mayChange(f) && (
                      <button type="button" className="btn btn-text danger" disabled={act.busy} onClick={() => void remove(f)} aria-label={atx.removeFieldDayFor(f.employeeName, f.date)}>
                        {atx.removeFieldDay}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {adding && (
        <FieldDaysDialog
          orgId={orgId}
          people={manageable}
          onClose={() => setAdding(false)}
          onSaved={(m) => {
            setNotice(m);
            list.reload();
          }}
        />
      )}
    </section>
  );
}

export function CheckInPlaces({ orgId, scope }: { orgId: string; scope: string[] | 'ALL' }) {
  return (
    <>
      <Areas orgId={orgId} />
      <FieldDays orgId={orgId} scope={scope} />
    </>
  );
}
