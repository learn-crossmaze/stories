import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { command } from '../../data/api';
import { listShifts, type Shift, timingsAt, type Weekday, WEEKDAYS } from '../../data/attendance';
import {
  DIRECTORY_LIMIT,
  directoryCut,
  type Employee,
  EMPLOYMENT_TYPES,
  type EmploymentType,
  FEW_MAX,
  listDesignations,
  listEmployees,
  NEXT_STEPS,
  type PeopleFilters,
  peoplePage,
  type Stage,
  stageCounts,
  stageCut,
  STAGES,
} from '../../data/hr';
import { withCards } from '../../data/idCards';
import { staffCardQr } from '../../data/kiosk';
import type { Permission } from '../../generated/rbac';
import { usePagedQuery } from '../../shared/usePagedQuery';
import { brandingOf, listDepartments, listStaff, type Org } from '../../data/org';
import { todayIST } from '../../shared/dates';
import { PageTitle } from '../../shared/pageTitle';
import { useAsync } from '../../shared/useAsync';
import { paths } from '../../paths';
import { t } from '../../strings';
import { Badge, EmptyState, ErrorState, Icon, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { Dialog, DialogActions, Form, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import { JoiningBadge } from './JoiningLink';
import { statusNow as joiningStatusNow } from '../../data/joining';
import { ht } from '../../strings/hr';
import { FormSection, ListScope, Notice } from '../components/kit';
import { lt } from '../../strings/library';
import { grantableRoles } from '../grants';
import { RolesDialog } from '../organization/Staff';
import { useWorkspace } from '../Workspace';
import { ActionMenu, BulkMenu, ChooseAll, type MenuAction, useRowChoice } from '../components/ActionMenu';
import { type ExportData, ExportMenu } from '../components/ExportMenu';
import { BulkIdCardsNote, useBulkIdCards } from '../components/BulkIdCards';
import { WORKING } from '../../data/records';
import type { IdCardInfo } from '../../shared/IdCard';
import { MAX_CARDS } from '../../shared/cardSheet';
import { rc } from '../../strings/records';
import { collectPages, EXPORT_CAP, exportName } from '../exports';
import { EmployeeAvatar } from './EmployeePhoto';
import { EmployeeStatusBadge } from '../components/statusBadges';

export { EmployeeStatusBadge } from '../components/statusBadges';

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

type Option = { value: string; label: string };
/** While a list is on its way, the record's own choice stands in for it, so the box does not read "None". */
const withCurrent = (options: Option[], missing: boolean, id: string | null | undefined, name: string | null | undefined): Option[] =>
  missing && id && name && !options.some((o) => o.value === id) ? [...options, { value: id, label: name }] : options;

/**
 * Create (DRAFT record) or edit an employee's details and job placement, in sections as LITMUS's form (2026-12-24):
 * their role, their personal details and (when adding, for someone who manages attendance there) their timings. The
 * form is there at once; the department, job title, manager and shift lists fill in when they arrive.
 */
export function EmployeeDialog({
  org,
  employee,
  people,
  onClose,
  onSaved,
  onAddedAnother,
}: {
  org: Org;
  employee?: Employee;
  /** The directory, when the page behind already has it (for "Reports to"); read here otherwise. */
  people?: Employee[];
  onClose: () => void;
  /** For a new record, also its email, branch and whether a StoryMaze account was linked. */
  onSaved: (id: string, added?: { email: string; branchId: string | null; linked: boolean }) => void;
  /**
   * Offers "Add and add another" for a new record: the dialog stays open with the placement kept, and this is
   * called for each person added that way (`onSaved` is not).
   */
  onAddedAnother?: () => void;
}) {
  const { claims } = useAuth();
  const { branches } = useWorkspace();
  const scope = branchScope(claims, org.id);
  const hasDirectory = !!people;
  const lists = useAsync(async () => {
    const [designations, departments, fetched, shifts] = await Promise.all([
      listDesignations(org.id),
      listDepartments(org.id),
      hasDirectory ? Promise.resolve([] as Employee[]) : listEmployees(org.id, scope),
      // Timings are set when adding only; the shifts are read for that.
      employee ? Promise.resolve([] as Shift[]) : listShifts(org.id).catch(() => [] as Shift[]),
    ]);
    return { designations, departments, people: fetched, shifts };
  }, [org.id, hasDirectory]);

  const [fullName, setFullName] = useState(employee?.fullName ?? '');
  const [email, setEmail] = useState(employee?.email ?? '');
  const [phone, setPhone] = useState(employee?.phone ?? '');
  const [code, setCode] = useState('');
  const [branchId, setBranchId] = useState(employee ? (employee.branchId ?? '') : scope === 'ALL' ? '' : scope[0]);
  const [departmentId, setDepartmentId] = useState(employee?.departmentId ?? '');
  const [designationId, setDesignationId] = useState(employee?.designationId ?? '');
  const [managerId, setManagerId] = useState(employee?.managerId ?? '');
  const [employmentType, setEmploymentType] = useState<EmploymentType>(employee?.employmentType ?? 'FULL_TIME');
  const [agency, setAgency] = useState(employee?.agency ?? '');
  const [joiningDate, setJoiningDate] = useState(employee?.joiningDate ?? '');
  const [remark, setRemark] = useState(employee?.remark ?? '');
  const [effectiveDate, setEffectiveDate] = useState(todayIST);
  const [note, setNote] = useState('');
  // Personal details and timings: only when adding (afterwards they have their own tab and dialog).
  const [gender, setGender] = useState<'' | 'FEMALE' | 'MALE' | 'OTHER'>('');
  const [dob, setDob] = useState('');
  const [address, setAddress] = useState('');
  const [shiftId, setShiftId] = useState('');
  const [branchOffs, setBranchOffs] = useState(true);
  const [offs, setOffs] = useState<Weekday[]>(['SUN']);
  const [touched, setTouched] = useState(false);
  // "Add and add another": which button was pressed, who was added so far, and the line that says so.
  const another = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const [added, setAdded] = useState<Pick<Employee, 'id' | 'fullName' | 'code' | 'status'>[]>([]);
  const [addedNote, setAddedNote] = useState<{ text: string; tone: 'ok' | 'warn' } | null>(null);

  const linked = !!employee?.uid;
  const errors = {
    fullName: fullName.trim().length >= 2 ? undefined : t.required,
    email: !email.trim() || /^[^@\s]+@[^\s@][^\s.@]*\.[^\s@]+$/.test(email.trim()) ? undefined : 'Enter a valid email address.',
    phone: !phone.trim() || /^\+?[0-9 ]{8,16}$/.test(phone.trim()) ? undefined : 'Enter a valid phone number.',
    code: !code.trim() || /^[A-Z0-9-]{2,24}$/i.test(code.trim()) ? undefined : 'Use 2–24 letters, digits or dashes.',
    joiningDate: !joiningDate || isDate(joiningDate) ? undefined : 'Enter a date.',
    dob: !dob || isDate(dob) ? undefined : 'Enter a date.',
    remark: remark.trim().length <= 300 ? undefined : ht.remarkHint,
  };
  const branchChoices = branches.filter((b) => b.status === 'ACTIVE' && (scope === 'ALL' || scope.includes(b.id)));
  const departments = (lists.data?.departments ?? []).filter((d) => (d.status === 'ACTIVE' || d.id === departmentId) && (!d.branchId || d.branchId === branchId));
  const designations = (lists.data?.designations ?? []).filter((d) => d.status === 'ACTIVE' || d.id === designationId);
  // People added in this sitting are offered too: the next hire may report to one of them.
  const directory = [...(people ?? lists.data?.people ?? []), ...added];
  const managers = directory.filter((p, i) => p.id !== employee?.id && p.status !== 'OFFBOARDED' && directory.findIndex((x) => x.id === p.id) === i);
  const listsMissing = !lists.data;
  const managersMissing = !hasDirectory && listsMissing;
  // Timings are saved by attendance-assignShift, which needs attendance.manage at the person's branch.
  const maySetTimings = !employee && (branchId ? can(claims, 'attendance.manage', org.id, branchId) : can(claims, 'attendance.manage', org.id) && scope === 'ALL');
  // Personal details are private: the server takes them only from someone with employees.privateData there (HR).
  const mayAddPersonal = !employee && (branchId ? can(claims, 'employees.privateData', org.id, branchId) : can(claims, 'employees.privateData', org.id) && scope === 'ALL');
  const shifts = (lists.data?.shifts ?? []).filter((x) => x.status === 'ACTIVE');
  const timingsChosen = !!shiftId || !branchOffs;

  const { busy, error, issues, submit } = useSubmit(async () => {
    // Read before anything is awaited: the other button may be pressed meanwhile.
    const again = another.current && !employee;
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const body = {
      orgId: org.id,
      fullName: fullName.trim(),
      email: linked ? '' : email.trim(),
      phone: phone.trim(),
      branchId: branchId || null,
      departmentId: departmentId || null,
      designationId: designationId || null,
      managerId: managerId || null,
      employmentType,
      joiningDate: joiningDate || null,
      remark: remark.trim(),
      // Stored for contract staff only; the server drops it for the others.
      agency: employmentType === 'CONTRACT' ? agency.trim() : '',
    };
    if (employee) {
      await command('employees-update', { ...body, employeeId: employee.id, effectiveDate, note: note.trim() });
      onSaved(employee.id);
    } else {
      const personal = mayAddPersonal && (gender || dob || address.trim()) ? { personal: { gender, dob, currentAddress: address.trim() } } : {};
      // No requestId of our own: each person added is a new request (one shared id would replay the first).
      const res = await command<{ employeeId: string; code: string; linked: boolean }>('employees-create', { ...body, ...personal, employeeId: code.trim().toUpperCase() });
      if (maySetTimings && timingsChosen) {
        try {
          await command('attendance-assignShift', { orgId: org.id, employeeId: res.employeeId, shiftId: shiftId || null, weeklyOffs: branchOffs ? null : offs });
        } catch {
          // The record is made; only the timings are missing, and the person adding is told so.
          setAddedNote({ text: ht.timingsFailed(body.fullName), tone: 'warn' });
          onAddedAnother?.();
          setAdded((list) => [...list, { id: res.employeeId, fullName: body.fullName, code: res.code, status: 'DRAFT' }]);
          return;
        }
      }
      if (again) {
        // The placement stays for the next person; who they are starts empty. The access step is not offered here.
        setAdded((list) => [...list, { id: res.employeeId, fullName: body.fullName, code: res.code, status: 'DRAFT' }]);
        setAddedNote({ text: (res.linked ? ht.addedOneLinked : ht.addedOne)(body.fullName, res.code), tone: 'ok' });
        setFullName('');
        setEmail('');
        setPhone('');
        setCode('');
        setGender('');
        setDob('');
        setAddress('');
        setRemark('');
        setTouched(false);
        onAddedAnother?.();
        // The placement is kept, so the next person starts at their name.
        form.current?.querySelector<HTMLInputElement>('input[name="fullName"]')?.focus();
        return;
      }
      onSaved(res.employeeId, { email: body.email, branchId: body.branchId, linked: res.linked });
    }
    onClose();
  });

  return (
    // Escape and a click outside wait for a save on its way, as the buttons do: the person being added is still said here.
    <Dialog title={employee ? ht.editDetails : ht.addEmployee} onClose={onClose} busy={busy}>
      <Form
        ref={form}
        issues={issues}
        onSubmit={(e) => {
          // Enter and the main button: add (or save) and close, as before.
          another.current = false;
          void submit(e);
        }}
      >
        {addedNote && <Notice tone={addedNote.tone}>{addedNote.text}</Notice>}
        <FormSection title={ht.sectionRole}>
          <div className="form-grid">
            <SelectField
              name="branchId"
              label={ht.branch}
              value={branchId}
              onChange={(v) => {
                setBranchId(v);
                setDepartmentId('');
              }}
              options={[...(scope === 'ALL' ? [{ value: '', label: ht.headOffice }] : []), ...branchChoices.map((b) => ({ value: b.id, label: b.name }))]}
            />
            <SelectField
              name="designationId"
              label={ht.designation}
              value={designationId}
              onChange={setDesignationId}
              disabled={lists.loading}
              options={withCurrent([{ value: '', label: ht.none }, ...designations.map((d) => ({ value: d.id, label: d.name }))], listsMissing, employee?.designationId, employee?.designationName)}
            />
            <SelectField
              name="departmentId"
              label={ht.department}
              value={departmentId}
              onChange={setDepartmentId}
              disabled={lists.loading}
              options={withCurrent([{ value: '', label: ht.none }, ...departments.map((d) => ({ value: d.id, label: d.name }))], listsMissing, employee?.departmentId, employee?.departmentName)}
            />
            <SelectField
              name="managerId"
              label={ht.manager}
              value={managerId}
              onChange={setManagerId}
              disabled={!hasDirectory && lists.loading}
              options={withCurrent(
                [{ value: '', label: ht.none }, ...managers.map((p) => ({ value: p.id, label: `${p.fullName} (${p.code})` }))],
                managersMissing,
                employee?.managerId,
                employee?.managerName,
              )}
            />
            <SelectField
              name="employmentType"
              label={ht.employmentTypeLabel}
              value={employmentType}
              onChange={setEmploymentType}
              options={EMPLOYMENT_TYPES.map((v) => ({ value: v, label: ht.employmentType[v] }))}
            />
            {employmentType === 'CONTRACT' && <TextField name="agency" label={ht.agency} value={agency} onChange={setAgency} hint={ht.agencyHint} />}
            <TextField name="joiningDate" label={ht.joiningDate} type="date" value={joiningDate} onChange={setJoiningDate} error={touched ? errors.joiningDate : undefined} />
            {!employee && <TextField name="employeeId" label={lt.employeeId} value={code} onChange={setCode} hint={ht.employeeIdHint} error={touched ? errors.code : undefined} />}
            {employee && (
              <>
                <TextField name="effectiveDate" label={ht.effectiveDate} type="date" value={effectiveDate} onChange={setEffectiveDate} hint={ht.effectiveHint} />
                <TextField name="note" label={ht.changeNote} value={note} onChange={setNote} />
              </>
            )}
          </div>
          <TextField name="remark" label={ht.remark} value={remark} onChange={setRemark} hint={ht.remarkHint} error={touched ? errors.remark : undefined} />
        </FormSection>
        <FormSection title={ht.sectionPersonal}>
          <div className="form-grid">
            <TextField name="fullName" label={ht.fullName} value={fullName} onChange={setFullName} error={touched ? errors.fullName : undefined} autoComplete="off" />
            {mayAddPersonal && (
              <SelectField
                name="personal.gender"
                label={ht.gender}
                value={gender}
                onChange={setGender}
                options={(['', 'FEMALE', 'MALE', 'OTHER'] as const).map((v) => ({ value: v, label: ht.genders[v] }))}
              />
            )}
            {mayAddPersonal && <TextField name="personal.dob" label={ht.dob} type="date" value={dob} onChange={setDob} error={touched ? errors.dob : undefined} />}
            {employee ? (
              <TextField
                name="email"
                label={ht.workEmail}
                type="email"
                value={email}
                onChange={setEmail}
                disabled={linked}
                hint={linked ? ht.linkedEmailHint : undefined}
                error={touched ? errors.email : undefined}
              />
            ) : (
              <TextField name="email" label={ht.workEmail} type="email" value={email} onChange={setEmail} hint={ht.workEmailHint} error={touched ? errors.email : undefined} />
            )}
            <TextField name="phone" label={ht.phone} type="tel" value={phone} onChange={setPhone} error={touched ? errors.phone : undefined} />
          </div>
          {mayAddPersonal && <TextField name="personal.currentAddress" label={ht.currentAddress} value={address} onChange={setAddress} />}
        </FormSection>
        {!employee && (
          <FormSection title={ht.sectionTimings} hint={maySetTimings ? ht.timingsHint : ht.timingsNoRight}>
            {maySetTimings && (
              <>
                <SelectField
                  name="shiftId"
                  label={ht.setShift}
                  value={shiftId}
                  onChange={setShiftId}
                  disabled={lists.loading}
                  options={[
                    { value: '', label: ht.branchShift },
                    ...shifts.map((x) => {
                      const at = timingsAt(x, branchId || null);
                      return { value: x.id, label: ht.shiftTimes(x.name, at.start, at.end) };
                    }),
                  ]}
                />
                <fieldset className="choices">
                  <legend>{ht.weeklyOffs}</legend>
                  <label className="check">
                    <input type="checkbox" checked={branchOffs} onChange={(e) => setBranchOffs(e.target.checked)} /> {ht.branchDefault}
                  </label>
                  {!branchOffs && (
                    <div className="weekday-picks">
                      {WEEKDAYS.map((d) => (
                        <label key={d} className="check">
                          <input type="checkbox" checked={offs.includes(d)} onChange={() => setOffs(offs.includes(d) ? offs.filter((x) => x !== d) : [...offs, d])} /> {ht.weekdays[d]}
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
              </>
            )}
          </FormSection>
        )}
        <FormError error={error ?? lists.error} />
        {!employee && onAddedAnother ? (
          <div className="dialog-actions">
            <button type="button" className="btn btn-text" onClick={onClose} disabled={busy}>
              {added.length ? t.close : t.cancel}
            </button>
            <button
              type="button"
              className="btn btn-outlined"
              disabled={busy}
              onClick={() => {
                another.current = true;
                void submit();
              }}
            >
              {ht.addAnother}
            </button>
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {busy ? t.saving : ht.addEmployee}
            </button>
          </div>
        ) : (
          <DialogActions busy={busy} submitLabel={employee ? t.save : ht.addEmployee} onCancel={onClose} />
        )}
      </Form>
    </Dialog>
  );
}

/** The People list's filters, kept in the address so a person opened and closed comes back to the same list. */
function useFilters() {
  const [params, setParams] = useSearchParams();
  const asked = params.get('show') as Stage | null;
  const filters: PeopleFilters = {
    stage: asked && STAGES.includes(asked) ? asked : 'WORKING',
    branch: params.get('branch') ?? '',
    designationId: params.get('jobTitle') ?? '',
    employmentType: params.get('type') ?? '',
    departmentId: params.get('department') ?? '',
  };
  const KEYS: Record<keyof PeopleFilters, string> = { stage: 'show', branch: 'branch', designationId: 'jobTitle', employmentType: 'type', departmentId: 'department' };
  const set = (key: keyof PeopleFilters, value: string) =>
    setParams(
      (p) => {
        if (value && !(key === 'stage' && value === 'WORKING')) p.set(KEYS[key], value);
        else p.delete(KEYS[key]);
        return p;
      },
      { replace: true },
    );
  return { filters, set };
}

/**
 * Employees → People, as LITMUS's list (2026-12-24): "Show" picks where people are in their time with us (joining,
 * working, leaving, left, everyone; working by default), with job title, type, department and branch filters; a search
 * of two letters or more looks through everyone, whatever the filters. 50 rows at a time with "Load more"; each row has
 * its remark and a menu of the next steps; the list goes out as a CSV or Excel file with its filters.
 */
export function PeoplePage() {
  const { claims } = useAuth();
  const { org, branches, branchName } = useWorkspace();
  const navigate = useNavigate();
  const scope = org ? branchScope(claims, org.id) : 'ALL';
  const scopeKey = JSON.stringify(scope);
  const { filters, set } = useFilters();
  const [q, setQ] = useState('');
  const searching = q.trim().length >= 2;
  const canEdit = !!org && can(claims, 'employees.edit', org.id);
  const canAdd = !!org && can(claims, 'employees.add', org.id);
  // After adding someone with a StoryMaze account: the optional "give access" step.
  const [access, setAccess] = useState<{ id: string; email: string; branchId: string | null } | null>(null);
  const canGrant = !!org && can(claims, 'staff.manageRoles', org.id) && grantableRoles(claims, org.id, org.type).length > 0;
  // Staff with roles but no record (added before People existed); org-wide editors can fix it.
  const seesStaff = !!org && canEdit && scope === 'ALL' && can(claims, 'staff.view', org.id);
  // The whole directory (kept a minute, shared with the other HR pages): for the search, which finds anyone, and the
  // check above. Not read otherwise: the list itself reads a page at a time.
  const wantsDirectory = seesStaff || searching;
  const directory = useAsync(() => (org && wantsDirectory ? listEmployees(org.id, scope) : Promise.resolve(null)), [org?.id, scopeKey, wantsDirectory]);
  const staff = useAsync(() => (org && seesStaff ? listStaff(org.id, 'ALL') : Promise.resolve([])), [org?.id, seesStaff]);
  const unrecorded = useMemo(() => {
    if (!seesStaff || !staff.data || !directory.data) return 0;
    const have = new Set(directory.data.map((r) => r.uid));
    return staff.data.filter((s) => s.status === 'ACTIVE' && !have.has(s.uid)).length;
  }, [seesStaff, staff.data, directory.data]);
  const lists = useAsync(() => (org ? Promise.all([listDesignations(org.id), listDepartments(org.id)]) : Promise.resolve(null)), [org?.id]);
  const counts = useAsync(() => (org ? stageCounts(org.id, scope, filters.branch) : Promise.resolve(null)), [org?.id, scopeKey, filters.branch]);

  const matches = (all: Employee[]) => {
    const s = q.trim().toLowerCase();
    return all.filter((p) => p.fullName.toLowerCase().includes(s) || p.code.toLowerCase().includes(s) || (p.email ?? '').toLowerCase().includes(s));
  };
  const filterKey = JSON.stringify(filters);
  const list = usePagedQuery<Employee>(
    async (after) => {
      if (!org) return { items: [] };
      if (searching) return { items: matches(await listEmployees(org.id, scope)) };
      return peoplePage(org.id, scope, filters, after);
    },
    [org?.id, scopeKey, filterKey, searching ? q.trim().toLowerCase() : ''],
  );

  const [adding, setAdding] = useState(false);
  // People added with "Add and add another" while the dialog was open: the list is read again once, when it closes.
  const addedHere = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  const backfill = useSubmit(async () => {
    if (!org) return;
    const res = await command<{ created: number; linked: number }>('employees-backfill', { orgId: org.id });
    setNotice(ht.backfillDone(res.created, res.linked));
    directory.reload();
    list.reload();
  });

  // Bulk actions on the people chosen with the tick boxes, and ID cards for everyone the filters show.
  const shown = list.items;
  const choice = useRowChoice(shown);
  const cards = useBulkIdCards();

  if (!org) return <NoOrgState />;
  const branchOptions = branches.filter((b) => scope === 'ALL' || scope.includes(b.id));
  const [designations, departments] = lists.data ?? [[], []];
  // Records without a branch (head office) need the permission across all branches.
  const mayAt = (p: Permission, branchId: string | null) => (branchId ? can(claims, p, org.id, branchId) : can(claims, p, org.id) && scope === 'ALL');
  const cardOf = (p: Employee): IdCardInfo => ({
    kind: 'staff',
    orgName: org.name,
    branchName: p.branchId ? branchName(p.branchId) : ht.headOffice,
    branchPhone: branches.find((x) => x.id === p.branchId)?.contact.phone ?? null,
    fullName: p.fullName,
    code: p.code,
    qr: staffCardQr(p),
    role: p.designationName,
    brand: brandingOf(org),
    cardNo: p.card?.cardNo ?? null,
  });
  // Every printed card is numbered and works at the kiosk: one is issued first to whoever has none, where the person
  // printing may issue cards (idcards.manage, D142). Not for a list too long to print anyway.
  const withCardsFor = async (people: Employee[]) => (people.filter((p) => WORKING.includes(p.status)).length > MAX_CARDS ? people : withCards(org.id, people, (b) => mayAt('idcards.manage', b)));
  // Only someone working here has a card to hand out.
  const cardsFor = (people: Employee[]) => ({ cards: people.filter((p) => WORKING.includes(p.status)).map(cardOf), skipped: people.filter((p) => !WORKING.includes(p.status)).length });
  const cardsName = exportName('staff-id-cards', org.name);
  // Every row the filters match (not only the pages loaded), for the cards and the file.
  const everyone = async (cap: number) =>
    searching ? { items: matches(await listEmployees(org.id, scope)), capped: false } : collectPages<Employee>((after, size) => peoplePage(org.id, scope, filters, after, size), cap);
  const bulkActions = [
    {
      key: 'cards',
      label: rc.idCards,
      icon: 'badge' as const,
      disabledReason: choice.rows.length && !choice.rows.some((p) => WORKING.includes(p.status)) ? rc.onlyWorking : null,
      onSelect: () => {
        const rows = choice.rows;
        cards.makeFrom(async () => ({ ...cardsFor(await withCardsFor(rows)), over: false }), cardsName);
      },
    },
  ];
  const listActions = [
    {
      key: 'cardsListed',
      label: rc.idCardsListed,
      icon: 'badge' as const,
      onSelect: () =>
        cards.makeFrom(async () => {
          const { items, capped } = await everyone(MAX_CARDS * 2);
          const all = cardsFor(items);
          if (capped || all.cards.length > MAX_CARDS) return { ...all, over: true };
          return { ...cardsFor(await withCardsFor(items)), over: false };
        }, cardsName),
    },
  ];
  const where = filters.branch === 'HO' ? ht.headOffice : filters.branch ? branchName(filters.branch) : scope === 'ALL' ? t.allBranches : scope.map(branchName).join(', ');
  const exportBuild = async (): Promise<ExportData> => {
    const { items, capped } = await everyone(EXPORT_CAP);
    const c = ht.exportCols;
    const rows = items.map((p) => [
      p.code,
      p.fullName,
      p.designationName ?? '',
      p.departmentName ?? '',
      p.branchId ? branchName(p.branchId) : ht.headOffice,
      ht.employmentType[p.employmentType] ?? p.employmentType,
      p.agency ?? '',
      ht.status[p.status] ?? p.status,
      p.joiningDate ?? '',
      p.email ?? '',
      p.phone ?? '',
      p.remark ?? '',
      p.card?.cardNo ?? '',
    ]);
    return {
      baseName: exportName('employees', org.name, where, searching ? 'search' : ht.stages[filters.stage]),
      sheet: { name: ht.employeesTitle, rows: [[c.code, c.name, c.designation, c.department, c.branch, c.type, c.agency, c.status, c.joined, c.email, c.phone, c.remark, c.cardNo], ...rows] },
      capped,
    };
  };
  const nextSteps = (p: Employee): MenuAction[] => [
    { key: 'open', label: ht.openProfile, to: paths.adminEmployee(p.id) },
    // The status changes open on the profile, where the checklist and the step's own questions are.
    ...(mayAt('employees.lifecycle', p.branchId) ? NEXT_STEPS[p.status].map((step) => ({ key: step, label: ht.steps[step], to: `${paths.adminEmployee(p.id)}?step=${step}` })) : []),
    ...(WORKING.includes(p.status) ? [{ key: 'card', label: ht.rowIdCard, icon: 'badge' as const, to: `${paths.adminEmployee(p.id)}?card=1` }] : []),
  ];
  const stageCount = (s: Stage) => (counts.data ? ` (${counts.data[s]})` : '');

  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <PageTitle>{ht.employeesTitle}</PageTitle>
          <p className="muted">{ht.employeesIntro}</p>
        </div>
        {canAdd && (
          <button type="button" className="btn btn-filled" onClick={() => setAdding(true)}>
            <Icon name="plus" /> {ht.addEmployee}
          </button>
        )}
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {unrecorded > 0 && (
        <section className="card callout">
          <h2>{ht.backfillTitle(unrecorded)}</h2>
          <p className="muted">{ht.backfillBody}</p>
          <div className="row">
            <button type="button" className="btn btn-filled" disabled={backfill.busy} onClick={() => backfill.submit()}>
              {backfill.busy ? t.loading : ht.backfillAction}
            </button>
          </div>
          <FormError error={backfill.error} />
        </section>
      )}

      <div className="toolbar filters">
        <label className="field-inline">
          {ht.show}
          <select value={filters.stage} onChange={(e) => set('stage', e.target.value)} disabled={searching}>
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {ht.stages[s]}
                {stageCount(s)}
              </option>
            ))}
          </select>
        </label>
        <label className="field-inline">
          {ht.designationFilter}
          <select value={filters.designationId} onChange={(e) => set('designationId', e.target.value)} disabled={searching}>
            <option value="">{ht.allDesignations}</option>
            {designations
              .filter((d) => d.status === 'ACTIVE' || d.id === filters.designationId)
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </select>
        </label>
        <label className="field-inline">
          {ht.typeFilter}
          <select value={filters.employmentType} onChange={(e) => set('employmentType', e.target.value)} disabled={searching}>
            <option value="">{ht.allTypes}</option>
            {EMPLOYMENT_TYPES.map((v) => (
              <option key={v} value={v}>
                {ht.employmentType[v]}
              </option>
            ))}
          </select>
        </label>
        <label className="field-inline">
          {ht.departmentFilter}
          <select value={filters.departmentId} onChange={(e) => set('departmentId', e.target.value)} disabled={searching}>
            <option value="">{ht.allDepartments}</option>
            {departments
              .filter((d) => d.status === 'ACTIVE' || d.id === filters.departmentId)
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </select>
        </label>
        {branchOptions.length > 1 || scope === 'ALL' ? (
          <label className="field-inline">
            {ht.branch}
            <select value={filters.branch} onChange={(e) => set('branch', e.target.value)} disabled={searching}>
              <option value="">{ht.allBranchesFilter}</option>
              {scope === 'ALL' && <option value="HO">{ht.headOffice}</option>}
              {branchOptions.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="field-inline search-field">
          {ht.searchLabel}
          <input className="search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={ht.searchEveryone} />
        </label>
      </div>
      {shown.length > 0 && (
        <div className="list-actions">
          <div className="action-group">
            <BulkMenu count={choice.rows.length} noneChosen={rc.noneEmployees} actions={bulkActions} listActions={listActions} />
            <BulkIdCardsNote state={cards} />
          </div>
          <ExportMenu what={ht.exportWhat} build={exportBuild} />
        </div>
      )}
      {searching && (
        <p className="muted small" role="status">
          {ht.searchingEveryone(q.trim())}
        </p>
      )}
      {searching && directory.data && directoryCut(directory.data) && <Notice tone="warn">{ht.searchCut(DIRECTORY_LIMIT)}</Notice>}
      {!searching && !list.loading && stageCut(filters.stage, shown) && <Notice tone="warn">{ht.stageCut(FEW_MAX)}</Notice>}

      {!list.loading && shown.length > 0 && <ListScope count={shown.length} more={list.hasMore} what={ht.peopleShown} where={where} />}
      {list.loading && !shown.length ? (
        <SkeletonRows />
      ) : list.error ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !shown.length ? (
        <EmptyState icon="people" title={searching ? ht.noEmployees : ht.noneAtStage(ht.stages[filters.stage])} message={searching ? '' : ht.stageHelp[filters.stage]} />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col" className="choose-col">
                  <ChooseAll choice={choice} label={rc.chooseAllShown} />
                </th>
                <th scope="col">{ht.colName}</th>
                <th scope="col">{ht.colDesignation}</th>
                <th scope="col">{ht.colBranch}</th>
                <th scope="col">{ht.colStatus}</th>
                <th scope="col">{ht.colRemark}</th>
                <th scope="col">
                  <span className="sr-only">{ht.colNext}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id}>
                  <td className="choose-col">
                    <input type="checkbox" checked={choice.has(p.id)} onChange={() => choice.toggle(p.id)} aria-label={rc.choose(p.fullName)} />
                  </td>
                  <td data-label={ht.colName}>
                    <span className="person-cell">
                      <EmployeeAvatar employee={p} />
                      <span>
                        <Link to={paths.adminEmployee(p.id)}>{p.fullName}</Link>
                        <span className="muted small nowrap" style={{ display: 'block' }}>
                          <span className="mono">{p.code}</span>
                          {p.joiningDate ? ` · ${p.joiningDate}` : ''}
                        </span>
                      </span>
                    </span>
                  </td>
                  <td data-label={ht.colDesignation}>
                    <span className="chip-list">
                      {p.designationName ? <span className="pill">{p.designationName}</span> : <span className="muted">—</span>}
                      {p.employmentType === 'CONTRACT' && <Badge tone="muted">{p.agency ? `${ht.contractBadge} · ${p.agency}` : ht.contractBadge}</Badge>}
                    </span>
                    {p.departmentName && <div className="muted small">{p.departmentName}</div>}
                  </td>
                  <td data-label={ht.colBranch}>{p.branchId ? branchName(p.branchId) : ht.headOffice}</td>
                  <td data-label={ht.colStatus}>
                    <EmployeeStatusBadge status={p.status} />
                    {p.status === 'NOTICE_PERIOD' && p.noticeEndDate && <div className="muted small">{ht.noticeUntil(p.noticeEndDate)}</div>}
                    {(p.status === 'OFFBOARDING' || p.status === 'OFFBOARDED') && p.exitDate && <div className="muted small">{ht.exitOn(p.exitDate)}</div>}
                    {p.joiningLink && p.status !== 'OFFBOARDED' && (
                      <div>
                        <JoiningBadge status={joiningStatusNow(p.joiningLink, todayIST()) ?? p.joiningLink.status} />
                      </div>
                    )}
                  </td>
                  <td data-label={ht.colRemark} className="remark-cell" title={p.remark ?? undefined}>
                    {p.remark ?? <span className="muted">—</span>}
                  </td>
                  <td className="cell-actions">
                    <ActionMenu label={ht.colNext} accessibleLabel={ht.nextFor(p.fullName)} actions={nextSteps(p)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {list.hasMore && !searching && (
        <div className="row">
          <button type="button" className="btn btn-outlined" disabled={list.loading} onClick={list.loadMore}>
            {list.loading ? t.loading : t.loadMore}
          </button>
        </div>
      )}
      {adding && (
        <EmployeeDialog
          org={org}
          people={directory.data ?? undefined}
          onAddedAnother={() => {
            addedHere.current += 1;
          }}
          onClose={() => {
            setAdding(false);
            if (addedHere.current) {
              list.reload();
              counts.reload();
              // The search and the count of staff without a record read the directory: it has them now too.
              if (wantsDirectory) directory.reload();
            }
            addedHere.current = 0;
          }}
          onSaved={(id, added) => (added?.linked && added.email && canGrant ? setAccess({ id, email: added.email, branchId: added.branchId }) : navigate(paths.adminEmployee(id)))}
        />
      )}
      {access && (
        <RolesDialog
          org={org}
          email={access.email}
          branchIds={access.branchId ? [access.branchId] : []}
          title={ht.accessStepTitle}
          intro={ht.accessStepIntro}
          cancelLabel={ht.accessStepSkip}
          onClose={() => navigate(paths.adminEmployee(access.id))}
          onSaved={() => undefined}
        />
      )}
    </>
  );
}
