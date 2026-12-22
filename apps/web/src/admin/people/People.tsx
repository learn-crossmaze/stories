import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { command } from '../../data/api';
import { type Employee, EMPLOYEE_STATUSES, EMPLOYMENT_TYPES, type EmploymentType, listDesignations, listEmployees } from '../../data/hr';
import { staffCardQr, withCardCodes } from '../../data/kiosk';
import { moduleStateAt } from '../../data/modules';
import { brandingOf, listDepartments, listStaff, type Org } from '../../data/org';
import { todayIST } from '../../shared/dates';
import { PageTitle } from '../../shared/pageTitle';
import { useAsync } from '../../shared/useAsync';
import { paths } from '../../paths';
import { t } from '../../strings';
import { EmptyState, ErrorState, Icon, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { Dialog, DialogActions, Form, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import { ht } from '../../strings/hr';
import { FormSection, ListScope, Notice } from '../components/kit';
import { lt } from '../../strings/library';
import { grantableRoles } from '../grants';
import { RolesDialog } from '../organization/Staff';
import { useWorkspace } from '../Workspace';
import { BulkMenu, ChooseAll, useRowChoice } from '../components/ActionMenu';
import { BulkIdCardsNote, useBulkIdCards } from '../components/BulkIdCards';
import { WORKING } from '../../data/records';
import type { IdCardInfo } from '../../shared/IdCard';
import { MAX_CARDS } from '../../shared/cardSheet';
import { rc } from '../../strings/records';
import { exportName } from '../exports';
import { EmployeeAvatar } from './EmployeePhoto';
import { EmployeeStatusBadge } from '../components/statusBadges';

export { EmployeeStatusBadge } from '../components/statusBadges';

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

type Option = { value: string; label: string };
/** While a list is on its way, the record's own choice stands in for it, so the box does not read "None". */
const withCurrent = (options: Option[], missing: boolean, id: string | null | undefined, name: string | null | undefined): Option[] =>
  missing && id && name && !options.some((o) => o.value === id) ? [...options, { value: id, label: name }] : options;

/**
 * Create (DRAFT record) or edit an employee's details and job placement. The form is there at once; the
 * department, job title and manager lists fill in when they arrive.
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
    const [designations, departments, fetched] = await Promise.all([
      listDesignations(org.id),
      listDepartments(org.id),
      hasDirectory ? Promise.resolve([] as Employee[]) : listEmployees(org.id, scope),
    ]);
    return { designations, departments, people: fetched };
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
  const [joiningDate, setJoiningDate] = useState(employee?.joiningDate ?? '');
  const [effectiveDate, setEffectiveDate] = useState(todayIST);
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  // "Add and add another": which button was pressed, who was added so far, and the line that says so.
  const another = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const [added, setAdded] = useState<Pick<Employee, 'id' | 'fullName' | 'code' | 'status'>[]>([]);
  const [addedNote, setAddedNote] = useState<string | null>(null);

  const linked = !!employee?.uid;
  const errors = {
    fullName: fullName.trim().length >= 2 ? undefined : t.required,
    email: !email.trim() || /^[^@\s]+@[^\s@][^\s.@]*\.[^\s@]+$/.test(email.trim()) ? undefined : 'Enter a valid email address.',
    phone: !phone.trim() || /^\+?[0-9 ]{8,16}$/.test(phone.trim()) ? undefined : 'Enter a valid phone number.',
    code: !code.trim() || /^[A-Z0-9-]{2,24}$/i.test(code.trim()) ? undefined : 'Use 2–24 letters, digits or dashes.',
    joiningDate: !joiningDate || isDate(joiningDate) ? undefined : 'Enter a date.',
  };
  const branchChoices = branches.filter((b) => b.status === 'ACTIVE' && (scope === 'ALL' || scope.includes(b.id)));
  const departments = (lists.data?.departments ?? []).filter((d) => (d.status === 'ACTIVE' || d.id === departmentId) && (!d.branchId || d.branchId === branchId));
  const designations = (lists.data?.designations ?? []).filter((d) => d.status === 'ACTIVE' || d.id === designationId);
  // People added in this sitting are offered too: the next hire may report to one of them.
  const directory = [...(people ?? lists.data?.people ?? []), ...added];
  const managers = directory.filter((p, i) => p.id !== employee?.id && p.status !== 'OFFBOARDED' && directory.findIndex((x) => x.id === p.id) === i);
  const listsMissing = !lists.data;
  const managersMissing = !hasDirectory && listsMissing;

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
    };
    if (employee) {
      await command('employees-update', { ...body, employeeId: employee.id, effectiveDate, note: note.trim() });
      onSaved(employee.id);
    } else {
      // No requestId of our own: each person added is a new request (one shared id would replay the first).
      const res = await command<{ employeeId: string; code: string; linked: boolean }>('employees-create', { ...body, employeeId: code.trim().toUpperCase() });
      if (again) {
        // The placement stays for the next person; who they are starts empty. The access step is not offered here.
        setAdded((list) => [...list, { id: res.employeeId, fullName: body.fullName, code: res.code, status: 'DRAFT' }]);
        setAddedNote((res.linked ? ht.addedOneLinked : ht.addedOne)(body.fullName, res.code));
        setFullName('');
        setEmail('');
        setPhone('');
        setCode('');
        setTouched(false);
        onAddedAnother?.();
        form.current?.querySelector('input')?.focus();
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
        {addedNote && <Notice tone="ok">{addedNote}</Notice>}
        <FormSection title={ht.sectionPerson}>
          <div className="form-grid">
            <TextField name="fullName" label={ht.fullName} value={fullName} onChange={setFullName} error={touched ? errors.fullName : undefined} autoComplete="off" />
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
            {!employee && <TextField name="employeeId" label={lt.employeeId} value={code} onChange={setCode} hint={ht.employeeIdHint} error={touched ? errors.code : undefined} />}
          </div>
        </FormSection>
        <FormSection title={ht.sectionWork}>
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
              name="departmentId"
              label={ht.department}
              value={departmentId}
              onChange={setDepartmentId}
              disabled={lists.loading}
              options={withCurrent([{ value: '', label: ht.none }, ...departments.map((d) => ({ value: d.id, label: d.name }))], listsMissing, employee?.departmentId, employee?.departmentName)}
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
            <TextField name="joiningDate" label={ht.joiningDate} type="date" value={joiningDate} onChange={setJoiningDate} error={touched ? errors.joiningDate : undefined} />
            {employee && (
              <>
                <TextField name="effectiveDate" label={ht.effectiveDate} type="date" value={effectiveDate} onChange={setEffectiveDate} hint={ht.effectiveHint} />
                <TextField name="note" label={ht.changeNote} value={note} onChange={setNote} />
              </>
            )}
          </div>
        </FormSection>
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

export function PeoplePage() {
  const { claims } = useAuth();
  const { org, branches, branchName, modules } = useWorkspace();
  const navigate = useNavigate();
  const scope = org ? branchScope(claims, org.id) : 'ALL';
  const people = useAsync(() => (org ? listEmployees(org.id, scope) : Promise.resolve([])), [org?.id, JSON.stringify(scope)]);
  const canEdit = !!org && can(claims, 'employees.edit', org.id);
  const canAdd = !!org && can(claims, 'employees.add', org.id);
  // After adding someone with a StoryMaze account: the optional "give access" step.
  const [access, setAccess] = useState<{ id: string; email: string; branchId: string | null } | null>(null);
  const canGrant = !!org && can(claims, 'staff.manageRoles', org.id) && grantableRoles(claims, org.id, org.type).length > 0;
  // Staff with roles but no record (added before People existed); org-wide editors can fix it. The directory
  // above is the same read for them, so only the roles are read here, once.
  const seesStaff = !!org && canEdit && scope === 'ALL' && can(claims, 'staff.view', org.id);
  const staff = useAsync(() => (org && seesStaff ? listStaff(org.id, 'ALL') : Promise.resolve([])), [org?.id, seesStaff]);
  const unrecorded = useMemo(() => {
    if (!seesStaff || !staff.data || !people.data) return 0;
    const have = new Set(people.data.map((r) => r.uid));
    return staff.data.filter((s) => s.status === 'ACTIVE' && !have.has(s.uid)).length;
  }, [seesStaff, staff.data, people.data]);

  const [q, setQ] = useState('');
  const [status, setStatus] = useState<string>('CURRENT');
  const [branchFilter, setBranchFilter] = useState('');
  const [adding, setAdding] = useState(false);
  // People added with "Add and add another" while the dialog was open: the list is read again once, when it closes.
  const addedHere = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  const backfill = useSubmit(async () => {
    if (!org) return;
    const res = await command<{ created: number; linked: number }>('employees-backfill', { orgId: org.id });
    setNotice(ht.backfillDone(res.created, res.linked));
    people.reload();
  });

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const p of people.data ?? []) c[p.status] = (c[p.status] ?? 0) + 1;
    return c;
  }, [people.data]);
  const shown = (people.data ?? []).filter((p) => {
    if (status === 'CURRENT' ? p.status === 'OFFBOARDED' : status && p.status !== status) return false;
    if (branchFilter && (branchFilter === 'HO' ? p.branchId !== null : p.branchId !== branchFilter)) return false;
    const s = q.trim().toLowerCase();
    return !s || p.fullName.toLowerCase().includes(s) || p.code.toLowerCase().includes(s) || (p.email ?? '').includes(s);
  });

  // Bulk actions on the people chosen with the tick boxes, and ID cards for everyone the filters show.
  const choice = useRowChoice(shown);
  const cards = useBulkIdCards();

  if (!org) return <NoOrgState />;
  const branchOptions = branches.filter((b) => scope === 'ALL' || scope.includes(b.id));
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
  });
  // Each card works at the kiosk: a kiosk card code is given first to whoever has none, where the person printing may
  // give codes (D140). Not for a list too long to print anyway.
  const mayGive = (branchId: string | null) => can(claims, 'kiosks.manage', org.id, branchId ?? undefined) && moduleStateAt(modules, 'kiosk', branchId) === 'ON';
  const coded = async (list: Employee[]) => (list.filter((p) => WORKING.includes(p.status)).length > MAX_CARDS ? list : withCardCodes(org.id, list, mayGive));
  // Only someone working here has a card to hand out.
  const cardsFor = (list: Employee[]) => ({ cards: list.filter((p) => WORKING.includes(p.status)).map(cardOf), skipped: list.filter((p) => !WORKING.includes(p.status)).length });
  const cardsName = exportName('staff-id-cards', org.name);
  const bulkActions = [
    {
      key: 'cards',
      label: rc.idCards,
      icon: 'badge' as const,
      disabledReason: choice.rows.length && !choice.rows.some((p) => WORKING.includes(p.status)) ? rc.onlyWorking : null,
      onSelect: () => {
        const rows = choice.rows;
        cards.makeFrom(async () => ({ ...cardsFor(await coded(rows)), over: false }), cardsName);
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
          if (cardsFor(shown).cards.length > MAX_CARDS) return { ...cardsFor(shown), over: true };
          return { ...cardsFor(await coded(shown)), over: false };
        }, cardsName),
    },
  ];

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

      <div className="filter-chips" role="group" aria-label={ht.colStatus}>
        {(['CURRENT', ...EMPLOYEE_STATUSES] as string[]).map((s) => (
          <button key={s} type="button" className="chip" aria-pressed={status === s} onClick={() => setStatus(s)}>
            {s === 'CURRENT' ? ht.allStatuses : ht.status[s]}
            <span className="chip-count">{s === 'CURRENT' ? (people.data ?? []).filter((p) => p.status !== 'OFFBOARDED').length : (counts[s] ?? 0)}</span>
          </button>
        ))}
      </div>
      <div className="toolbar">
        <input className="search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={ht.searchEmployees} aria-label={ht.searchEmployees} />
        {branchOptions.length > 1 || scope === 'ALL' ? (
          <select value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} aria-label={ht.branch}>
            <option value="">{ht.allBranchesFilter}</option>
            {scope === 'ALL' && <option value="HO">{ht.headOffice}</option>}
            {branchOptions.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        ) : null}
        {shown.length > 0 && (
          <div className="list-actions">
            <div className="action-group">
              <BulkMenu count={choice.rows.length} noneChosen={rc.noneEmployees} actions={bulkActions} listActions={listActions} />
              <BulkIdCardsNote state={cards} />
            </div>
          </div>
        )}
      </div>

      {!people.loading && shown.length > 0 && (
        <ListScope count={shown.length} what={ht.peopleShown} where={branchFilter ? branchName(branchFilter) : scope === 'ALL' ? t.allBranches : scope.map(branchName).join(', ')} />
      )}
      {people.loading ? (
        <SkeletonRows />
      ) : people.error ? (
        <ErrorState message={people.error} onRetry={people.reload} />
      ) : !shown.length ? (
        <EmptyState icon="people" title={people.data?.length ? ht.noEmployees : ht.noEmployeesYet} message="" />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col" className="choose-col">
                  <ChooseAll choice={choice} label={rc.chooseAllShown} />
                </th>
                <th scope="col">{ht.colName}</th>
                <th scope="col">{lt.employeeId}</th>
                <th scope="col">{ht.colDesignation}</th>
                <th scope="col">{ht.colBranch}</th>
                <th scope="col">{ht.colJoined}</th>
                <th scope="col">{ht.colStatus}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id}>
                  <td className="choose-col">
                    <input type="checkbox" checked={choice.has(p.id)} onChange={() => choice.toggle(p.id)} aria-label={rc.choose(p.fullName)} />
                  </td>
                  <td>
                    <span className="person-cell">
                      <EmployeeAvatar employee={p} />
                      <span>
                        <Link to={paths.adminEmployee(p.id)}>{p.fullName}</Link>
                        <span className="muted small" style={{ display: 'block' }}>
                          {p.email ?? ''}
                        </span>
                      </span>
                    </span>
                  </td>
                  <td className="mono nowrap">{p.code}</td>
                  <td>
                    {p.designationName ?? '—'}
                    {p.departmentName && <div className="muted small">{p.departmentName}</div>}
                  </td>
                  <td>{p.branchId ? branchName(p.branchId) : ht.headOffice}</td>
                  <td className="nowrap">{p.joiningDate ?? '—'}</td>
                  <td>
                    <EmployeeStatusBadge status={p.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {adding && (
        <EmployeeDialog
          org={org}
          people={people.data ?? []}
          onAddedAnother={() => {
            addedHere.current += 1;
          }}
          onClose={() => {
            setAdding(false);
            if (addedHere.current) people.reload();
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
