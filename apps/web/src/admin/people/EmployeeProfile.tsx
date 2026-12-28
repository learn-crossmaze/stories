import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { type Employee, getEmployee, getPrivateProfile, idTail, type IdValues, listHistory, NEXT_STEPS, type PrivateProfile, revealIds, type Transition } from '../../data/hr';
import { withCards } from '../../data/idCards';
import { staffCardQr } from '../../data/kiosk';
import { todayIST } from '../../shared/dates';
import { PhoneLink } from '../../shared/PhoneLink';
import { useAsync } from '../../shared/useAsync';
import { day, when } from '../../shared/format';
import type { Permission } from '../../generated/rbac';
import { paths } from '../../paths';
import { t } from '../../strings';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { ht } from '../../strings/hr';
import { Notice, TabPanel, Tabs } from '../components/kit';
import { lt } from '../../strings/library';
import { useWorkspace } from '../Workspace';
import { EmployeeAttendancePanel } from './EmployeeAttendance';
import { EmployeeLeavePanel } from './EmployeeLeave';
import { EmployeeSalaryPanel } from './EmployeeSalary';
import { EmployeeDocumentsPanel } from './EmployeeDocuments';
import { EmployeeOffersPanel } from './OfferLetters';
import { EmployeeDialog } from './People';
import { DeleteRecordDialog } from '../components/DeleteRecord';
import { type MenuAction, MoreMenu } from '../components/ActionMenu';
import { Dialog, FormError, useAction } from '../components/Dialog';
import { type IdCardInfo, IdCardPanel } from '../../shared/IdCard';
import { brandingOf } from '../../data/org';
import { WORKING } from '../../data/records';
import { rc } from '../../strings/records';
import { ct } from '../../strings/control';
import { EmployeeStatusBadge } from '../components/statusBadges';
import { PersonalDialog, TransitionDialog } from './employeeDialogs';
import { AccessPanel, BankPanel, Checklist, Fact } from './employeePanels';
import { ExitDeductionCard, JoiningLinkCard } from './JoiningLink';
import { useControl } from '../useControl';
import { EmployeePhoto } from './EmployeePhoto';
import { AssetsHeldCard } from '../assets/MyAssets';
import { onSomewhere } from '../../data/modules';
import { Badge } from '../../shared/ui';

type Tab = 'profile' | 'documents' | 'identity' | 'offers' | 'attendance' | 'leave' | 'salary' | 'lifecycle' | 'history' | 'access';
/** Tabs as they were named before the profile followed LITMUS (2026-12-24): links to them still open the right one. */
const OLD_TABS: Record<string, Tab> = { overview: 'profile', personal: 'profile', bank: 'identity' };
const tabAsked = (v: string | null): Tab => (v ? (OLD_TABS[v] ?? (v as Tab)) : 'profile');

/** Whole years from a date of birth to today (India time); null without one. */
function ageOf(dob: string | undefined): number | null {
  if (!dob) return null;
  const [y, m, d] = todayIST().split('-').map(Number);
  const [by, bm, bd] = dob.split('-').map(Number);
  if (!by) return null;
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/** Years and months from the joining date to the exit date, or to today. */
function timeWithUs(from: string | null, to: string | null): { years: number; months: number } | null {
  if (!from) return null;
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = (to ?? todayIST()).split('-').map(Number);
  let months = (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
  if (months < 0) return null;
  const years = Math.floor(months / 12);
  months -= years * 12;
  return { years, months };
}

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : (ht.status[String(v)] ?? ht.employmentType[String(v)] ?? String(v)));

export function EmployeeProfilePage() {
  const { employeeId = '' } = useParams();
  const { claims, user } = useAuth();
  const { org, branches, branchName, modules } = useWorkspace();
  const orgId = org?.id ?? '';
  const employee = useAsync(() => (orgId ? getEmployee(orgId, employeeId) : Promise.resolve(null)), [orgId, employeeId]);
  const e = employee.data;
  // Records without a branch (head office) need the permission across all branches.
  const perm = (p: Permission) => !!e && (e.branchId ? can(claims, p, orgId, e.branchId) : can(claims, p, orgId) && branchScope(claims, orgId) === 'ALL');
  const canPrivate = !!e && perm('employees.privateData');
  const canBank = !!e && perm('employees.bank');
  // Master Control → Staff details: bank accounts not collected leave the panel off unless one is on file.
  const bankAsked = useControl().idDetails.bank !== 'OFF';
  const self = !!e?.uid && e.uid === user?.uid;
  // The private profile holds the masked identity numbers, never the full ones (those come only through the audited
  // employees-revealIds). Read by HR, finance and the person themselves.
  const profile = useAsync(() => (e && (canPrivate || canBank || self) ? getPrivateProfile(orgId, e.id) : Promise.resolve({} as PrivateProfile)), [orgId, e?.id, canPrivate, canBank, self]);
  // Read once per employee; what writes history (edit, a status change, linking the account) reloads it below.
  const history = useAsync(() => (e ? listHistory(orgId, e.id) : Promise.resolve([])), [orgId, e?.id]);
  // ?tab=access (from Organisation → Users) opens a tab directly; ?step= (the People list's next steps) opens that
  // status change, ?card=1 the ID card.
  const [search] = useSearchParams();
  const [tab, setTab] = useState<Tab>(tabAsked(search.get('tab')));
  const tabsId = useId();
  const [dialog, setDialog] = useState<'edit' | 'personal' | 'idCard' | 'delete' | Transition | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Checklist ticks still on their way: a status change pressed now would not see them yet.
  const [ticking, setTicking] = useState(false);
  const navigate = useNavigate();
  const asked = useRef(false);
  useEffect(() => {
    if (!e || asked.current) return;
    asked.current = true;
    const step = search.get('step') as Transition | null;
    if (step && perm('employees.lifecycle') && NEXT_STEPS[e.status].includes(step) && !(self && !claims.sa)) {
      setTab('lifecycle');
      setDialog(step);
    } else if (search.get('card') === '1') setDialog('idCard');
    // Once, when the record first arrives: the address said what to open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [e]);

  if (!org) return <NoOrgState />;
  if (employee.loading && !employee.data) return <SkeletonRows rows={5} />;
  // A refresh that failed keeps the record on screen (and whatever is open over it), with a note; see below.
  if (employee.error && !e) return <ErrorState message={employee.error} onRetry={employee.reload} />;
  if (!e) return <EmptyState page icon="person" title={t.notFoundTitle} message="" />;

  const canEdit = perm('employees.edit') && e.status !== 'OFFBOARDED';
  const canLifecycle = perm('employees.lifecycle');
  const canVerifyDocs = perm('documents.verify');
  const canManageDocs = canVerifyDocs || perm('employees.edit');
  const canViewAttendance = perm('attendance.view');
  const canManageAttendance = perm('attendance.manage');
  const seesPersonal = canPrivate || self;
  const seesSalary = perm('salary.view') || self;
  const refresh = () => {
    employee.reload();
    profile.reload();
  };
  const p = profile.data ?? {};
  const age = seesPersonal ? ageOf(p.dob) : null;
  const withUs = e.status === 'DRAFT' ? null : timeWithUs(e.joiningDate, e.status === 'OFFBOARDED' ? e.exitDate : null);
  const where = e.branchId ? branchName(e.branchId) : ht.headOffice;
  const openList = e.status === 'ONBOARDING' ? 'onboarding' : e.status === 'OFFBOARDING' ? 'offboarding' : null;
  // The page's other actions, in the More menu (Edit details stays on the page).
  const more: MenuAction[] = [
    { key: 'idCard', label: rc.staffIdCard, icon: 'badge', onSelect: () => setDialog('idCard'), disabledReason: WORKING.includes(e.status) ? null : rc.onlyWorking },
    // Super Admins: someone added by mistake, never paid and not signing in with roles here.
    ...(perm('records.delete') ? [{ key: 'delete', label: ct.recordDeleteRecord, onSelect: () => setDialog('delete'), danger: true }] : []),
  ];

  return (
    <>
      <p className="breadcrumb">
        <Link to={paths.adminPeople}>{ht.employeesTitle}</Link> / <span className="mono">{e.code}</span>
      </p>
      <header className="profile-hero">
        <EmployeePhoto orgId={orgId} employee={e} canEdit={(canEdit || self) && e.status !== 'OFFBOARDED'} onChanged={employee.reload} />
        <div className="hero-main">
          <h1>{e.fullName}</h1>
          <div className="hero-badges">
            <EmployeeStatusBadge status={e.status} />
            {e.designationName && <span className="pill">{e.designationName}</span>}
            {e.employmentType === 'CONTRACT' && <Badge tone="muted">{e.agency ? `${ht.contractBadge} · ${e.agency}` : ht.contractBadge}</Badge>}
            {e.card && <Badge tone="ok">{rc.idCardNo(e.card.cardNo)}</Badge>}
            <span className="mono muted small">{e.code}</span>
          </div>
          <dl className="hero-facts">
            {age !== null && (
              <div>
                <dt>{ht.factAge}</dt>
                <dd>{ht.ageYears(age)}</dd>
              </div>
            )}
            {withUs && (
              <div>
                <dt>{ht.factWithUs}</dt>
                <dd>{ht.withUsFor(withUs.years, withUs.months)}</dd>
              </div>
            )}
            <div>
              <dt>{ht.branch}</dt>
              <dd>{where}</dd>
            </div>
            {e.joiningDate && (
              <div>
                <dt>{ht.factJoined}</dt>
                <dd>{day(new Date(e.joiningDate))}</dd>
              </div>
            )}
          </dl>
          {e.status === 'NOTICE_PERIOD' && e.noticeEndDate && <p className="small">{ht.noticeUntil(e.noticeEndDate)}</p>}
          {(e.status === 'OFFBOARDING' || e.status === 'OFFBOARDED') && e.exitDate && <p className="small">{ht.exitOn(e.exitDate)}</p>}
        </div>
        <div className="row">
          {canEdit && (
            <button type="button" className="btn btn-outlined" onClick={() => setDialog('edit')}>
              {ht.editDetails}
            </button>
          )}
          <MoreMenu what={e.fullName} actions={more} />
        </div>
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {employee.error && (
        <Notice tone="error">
          {employee.error}{' '}
          <button type="button" className="btn btn-text" onClick={employee.reload}>
            {t.retry}
          </button>
        </Notice>
      )}

      <Tabs
        idBase={tabsId}
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'profile' as const, label: ht.tabProfile },
          ...(canManageDocs || self ? [{ value: 'documents' as const, label: ht.tabDocsPhotos }] : []),
          ...(canPrivate || canBank || self ? [{ value: 'identity' as const, label: ht.tabIdentity }] : []),
          ...(perm('offers.release') || perm('letters.issue') ? [{ value: 'offers' as const, label: ht.tabOffers }] : []),
          ...(canViewAttendance || self ? [{ value: 'attendance' as const, label: ht.tabAttendance }] : []),
          ...(canViewAttendance || self ? [{ value: 'leave' as const, label: ht.tabLeave }] : []),
          ...(seesSalary ? [{ value: 'salary' as const, label: ht.tabSalary }] : []),
          { value: 'lifecycle' as const, label: ht.tabLifecycle },
          { value: 'history' as const, label: ht.tabHistory, count: history.data?.length },
          { value: 'access' as const, label: ht.tabAccess },
        ]}
      />
      <TabPanel idBase={tabsId} value={tab}>
        {tab === 'profile' && (
          <>
            <div className="info-grid">
              <section className="card">
                <h2>{ht.aboutCard}</h2>
                <dl className="facts">
                  <Fact label={ht.fullName} value={e.fullName} />
                  {seesPersonal && <Fact label={ht.gender} value={p.gender ? ht.genders[p.gender] : null} />}
                  {seesPersonal && <Fact label={ht.dob} value={p.dob ? day(new Date(p.dob)) : null} />}
                  {seesPersonal && <Fact label={ht.bloodGroup} value={p.bloodGroup} />}
                  <Fact label={ht.remark} value={e.remark} />
                </dl>
              </section>
              <section className="card">
                <h2>{ht.employmentCard}</h2>
                <dl className="facts">
                  <Fact label={ht.designation} value={e.designationName} />
                  <Fact label={ht.department} value={e.departmentName} />
                  <Fact label={ht.manager} value={e.managerId ? <Link to={paths.adminEmployee(e.managerId)}>{e.managerName}</Link> : null} />
                  <Fact label={ht.employmentTypeLabel} value={ht.employmentType[e.employmentType]} />
                  {e.employmentType === 'CONTRACT' && <Fact label={ht.agency} value={e.agency} />}
                  <Fact label={lt.employeeId} value={<span className="mono">{e.code}</span>} />
                </dl>
              </section>
              <section className="card">
                <h2>{ht.homeCard}</h2>
                {seesPersonal ? (
                  profile.loading ? (
                    <SkeletonRows rows={2} />
                  ) : profile.error ? (
                    <ErrorState message={profile.error} onRetry={profile.reload} />
                  ) : (
                    <dl className="facts">
                      <Fact label={ht.currentAddress} value={p.currentAddress} />
                      <Fact label={ht.permanentAddress} value={p.permanentAddress} />
                    </dl>
                  )
                ) : (
                  <p className="muted">{ht.noPrivateAccess}</p>
                )}
              </section>
            </div>
            <section className="section" aria-labelledby="contact-tiles">
              <h2 id="contact-tiles">{ht.contactTiles}</h2>
              <div className="contact-tiles">
                <div className="contact-tile">
                  <h3>{ht.contactSelf}</h3>
                  {e.phone && <PhoneLink number={e.phone} name={e.fullName} />}
                  {e.email && <a href={`mailto:${e.email}`}>{e.email}</a>}
                  {seesPersonal && p.personalPhone && <PhoneLink number={p.personalPhone} name={e.fullName} />}
                  {seesPersonal && p.personalEmail && <a href={`mailto:${p.personalEmail}`}>{p.personalEmail}</a>}
                  {!e.phone && !e.email && <span className="muted">{ht.notSet}</span>}
                </div>
                <div className="contact-tile">
                  <h3>{ht.contactEmergency}</h3>
                  {!seesPersonal ? (
                    <span className="muted">{ht.noPrivateAccess}</span>
                  ) : p.emergencyName ? (
                    <>
                      <strong>{`${p.emergencyName}${p.emergencyRelation ? ` (${p.emergencyRelation})` : ''}`}</strong>
                      {p.emergencyPhone && <PhoneLink number={p.emergencyPhone} name={p.emergencyName} />}
                    </>
                  ) : (
                    <span className="muted">{ht.noEmergency}</span>
                  )}
                </div>
              </div>
            </section>
            <section className="card">
              <h2>{ht.timingsCard}</h2>
              <dl className="facts">
                <Fact label={ht.shiftLabel} value={e.shiftName ?? ht.branchShift} />
                <Fact label={ht.offsLabel} value={e.weeklyOffs?.length ? e.weeklyOffs.map((d) => ht.weekdays[d]).join(', ') : ht.branchOffs} />
              </dl>
            </section>
            {/* What they hold from the asset register: an asset counts by its own branch, so wherever the register is On. */}
            {onSomewhere(modules, 'assets') && (canLifecycle || perm('assets.view') || self) && <AssetsHeldCard orgId={orgId} employeeId={e.id} linked={perm('assets.view')} />}
            {canPrivate && e.status !== 'OFFBOARDED' && (
              <div className="row">
                <button type="button" className="btn btn-outlined" onClick={() => setDialog('personal')}>
                  {ht.editPersonal}
                </button>
              </div>
            )}
            {(canPrivate || canBank || self) && <p className="muted small">{ht.identityNote}</p>}
          </>
        )}

        {tab === 'identity' && (
          <>
            {(canPrivate || self) && (
              <IdentityPanel orgId={orgId} employee={e} profile={p} loading={profile.loading} canEdit={canPrivate && e.status !== 'OFFBOARDED'} onEdit={() => setDialog('personal')} />
            )}
            {canBank && (bankAsked || !!p.bank?.last4) && <BankPanel orgId={orgId} employee={e} profile={p} canEdit={e.status !== 'OFFBOARDED'} onSaved={refresh} />}
            {canPrivate && perm('employees.edit') && (e.joiningLink || ['DRAFT', 'ONBOARDING', 'ACTIVE'].includes(e.status)) && (
              <JoiningLinkCard orgId={orgId} employee={e} self={self && !claims.sa} onChanged={refresh} />
            )}
            {seesSalary && (
              <section className="card">
                <h2>{ht.payCard}</h2>
                <p className="muted">{ht.payIntro}</p>
                <div className="row">
                  <button type="button" className="btn btn-outlined" onClick={() => setTab('salary')}>
                    {ht.openSalary}
                  </button>
                </div>
              </section>
            )}
          </>
        )}

        {tab === 'offers' && <EmployeeOffersPanel orgId={orgId} employee={e} />}

        {tab === 'documents' && <EmployeeDocumentsPanel orgId={orgId} employee={e} canManage={canManageDocs} canVerify={canVerifyDocs} onChanged={employee.reload} />}

        {tab === 'attendance' && <EmployeeAttendancePanel orgId={orgId} employee={e} canManage={canManageAttendance} onChanged={employee.reload} />}

        {tab === 'leave' && <EmployeeLeavePanel orgId={orgId} employee={e} canApprove={perm('leave.approve')} canAdjust={perm('leave.adjust')} />}

        {tab === 'salary' && <EmployeeSalaryPanel orgId={orgId} employee={e} canView={perm('salary.view')} canEdit={perm('salary.edit')} canSeePayslips={perm('payslips.viewAll')} />}

        {tab === 'lifecycle' && (
          <>
            <section className="card">
              <h2>
                {ht.colStatus}: <EmployeeStatusBadge status={e.status} />
              </h2>
              {canLifecycle ? (
                <div className="row">
                  {NEXT_STEPS[e.status].map((step, i) => (
                    <button
                      key={step}
                      type="button"
                      className={`btn ${i === 0 ? 'btn-filled' : 'btn-outlined'}`}
                      onClick={() => setDialog(step)}
                      disabled={ticking || (e.uid === user?.uid && !claims.sa)}
                    >
                      {ht.steps[step]}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="muted">{ht.noLifecycleAccess}</p>
              )}
            </section>
            {openList ? (
              <Checklist key={e.id} orgId={orgId} employee={e} list={openList} editable={canLifecycle} onChanged={employee.reload} onSaving={setTicking} />
            ) : (
              <>
                <p className="muted">{ht.checklistClosed}</p>
                {e.onboarding && e.status !== 'DRAFT' && <Checklist orgId={orgId} employee={e} list="onboarding" editable={false} onChanged={employee.reload} />}
                {e.offboarding && <Checklist orgId={orgId} employee={e} list="offboarding" editable={false} onChanged={employee.reload} />}
              </>
            )}
            {/* What they must hand back before the exit completes (docs/BRANCH_OPS.md §4): an asset counts by its own
                branch, so wherever the register is On, not only at the employee's. */}
            {['NOTICE_PERIOD', 'OFFBOARDING', 'OFFBOARDED'].includes(e.status) && perm('salary.view') && !self && (
              <ExitDeductionCard orgId={orgId} employee={e} canEdit={perm('salary.edit') && e.status !== 'OFFBOARDED'} />
            )}
            {(e.status === 'NOTICE_PERIOD' || e.status === 'OFFBOARDING') && onSomewhere(modules, 'assets') && (canLifecycle || perm('assets.view')) && (
              <AssetsHeldCard orgId={orgId} employeeId={e.id} linked={perm('assets.view')} />
            )}
          </>
        )}

        {tab === 'history' &&
          (history.loading ? (
            <SkeletonRows />
          ) : history.error ? (
            <ErrorState message={history.error} onRetry={history.reload} />
          ) : !history.data?.length ? (
            <EmptyState icon="history" title={ht.historyEmpty} message="" />
          ) : (
            <ol className="timeline">
              {history.data.map((h) => (
                <li key={h.id}>
                  <strong>{ht.historyType[h.type] ?? h.type}</strong> <span className="muted small">{ht.effective(h.effectiveDate)}</span>
                  <div className="small">
                    {Object.entries(h.changes).map(([k, v]) => (
                      <div key={k}>
                        {ht.field[k] ?? k}: {k === 'branchId' ? (v.from ? branchName(String(v.from)) : ht.headOffice) : show(v.from)} →{' '}
                        {k === 'branchId' ? (v.to ? branchName(String(v.to)) : ht.headOffice) : show(v.to)}
                      </div>
                    ))}
                  </div>
                  {h.note && <p className="small">{h.note}</p>}
                  <p className="muted small">
                    {h.byEmail ?? ''} · {h.at ? when(h.at) : ''}
                  </p>
                </li>
              ))}
            </ol>
          ))}

        {tab === 'access' && (
          <AccessPanel
            org={org}
            employee={e}
            onChanged={() => {
              employee.reload();
              history.reload();
            }}
          />
        )}

        {dialog === 'edit' && (
          <EmployeeDialog
            org={org}
            employee={e}
            onClose={() => setDialog(null)}
            onSaved={() => {
              employee.reload();
              history.reload();
            }}
          />
        )}
        {dialog === 'personal' && <PersonalDialog orgId={orgId} employee={e} profile={p} onClose={() => setDialog(null)} onSaved={profile.reload} />}
        {dialog === 'idCard' && (
          <Dialog
            title={rc.staffIdCard}
            onClose={() => {
              setDialog(null);
              // A card may have been issued for it: the record shows it.
              employee.reload();
            }}
            narrow
          >
            <StaffIdCard
              orgId={orgId}
              employee={e}
              mayIssue={perm('idcards.manage')}
              info={{
                kind: 'staff',
                orgName: org.name,
                branchName: e.branchId ? branchName(e.branchId) : ht.headOffice,
                branchPhone: branches.find((x) => x.id === e.branchId)?.contact.phone ?? null,
                fullName: e.fullName,
                code: e.code,
                qr: staffCardQr(e),
                role: e.designationName,
                brand: brandingOf(org),
                cardNo: e.card?.cardNo ?? null,
              }}
            />
          </Dialog>
        )}
        {dialog === 'delete' && (
          <DeleteRecordDialog kind="employee" orgId={orgId} recordId={e.id} onClose={() => setDialog(null)} onDeleted={() => void navigate(paths.adminPeople, { replace: true })} />
        )}
        {dialog && dialog !== 'edit' && dialog !== 'personal' && dialog !== 'idCard' && dialog !== 'delete' && (
          <TransitionDialog
            orgId={orgId}
            employee={e}
            step={dialog}
            onClose={() => setDialog(null)}
            onDone={() => {
              setNotice(`${ht.steps[dialog]} ✓`);
              employee.reload();
              history.reload();
            }}
          />
        )}
      </TabPanel>
    </>
  );
}

/**
 * A staff ID card with its numbered card (docs/HRMS.md §17, D142): one is issued first to someone without, so the card
 * works at the kiosk, by whoever may issue cards at their branch; for others the card is shown as it is.
 */
function StaffIdCard({ orgId, employee, mayIssue, info }: { orgId: string; employee: Employee; mayIssue: boolean; info: IdCardInfo }) {
  const carded = useAsync(async () => (await withCards(orgId, [employee], () => mayIssue))[0], [orgId, employee.id, mayIssue]);
  if (carded.loading) return <SkeletonRows rows={3} />;
  if (carded.error || !carded.data) return <ErrorState message={carded.error ?? t.errorGeneric} onRetry={carded.reload} />;
  return (
    <>
      <IdCardPanel info={{ ...info, qr: staffCardQr(carded.data), cardNo: carded.data.card?.cardNo ?? null }} />
      {!carded.data.cardCode && !mayIssue && <p className="muted small">{ht.idCardsNoRight}</p>}
    </>
  );
}

/**
 * The identity numbers, masked (the last four characters, from the private profile). "Show the values" asks the server
 * for the full numbers (employees-revealIds), which records the view in the audit log with who looked; "Hide the
 * values" masks them again. Nothing full is kept anywhere a browser reads.
 */
function IdentityPanel({ orgId, employee, profile, loading, canEdit, onEdit }: { orgId: string; employee: Employee; profile: PrivateProfile; loading: boolean; canEdit: boolean; onEdit: () => void }) {
  const [values, setValues] = useState<IdValues | null>(null);
  // Master Control → Staff details: a number not asked for is left off, unless one is on file already.
  const { idDetails } = useControl();
  const act = useAction();
  const tails = { pan: idTail(profile, 'pan'), aadhaar: profile.aadhaarLast4 ?? null, uan: idTail(profile, 'uan'), esiNumber: idTail(profile, 'esiNumber') };
  const any = Object.values(tails).some(Boolean);
  const shown = (key: keyof typeof tails) => {
    const full = values?.[key];
    if (full) return <span className="mono">{full}</span>;
    const tail = tails[key];
    return tail ? <span className="mono">{ht.masked(tail)}</span> : null;
  };
  return (
    <section className="card">
      <h2>{ht.identityTitle}</h2>
      <p className="muted">{ht.identityIntro}</p>
      {loading ? (
        <SkeletonRows rows={3} />
      ) : (
        <dl className="facts">
          {(['pan', 'aadhaar', 'uan', 'esiNumber'] as const)
            .filter((k) => idDetails[k] !== 'OFF' || tails[k])
            .map((k) => (
              <Fact key={k} label={idDetails[k] === 'REQUIRED' && !tails[k] ? ht.neededLabel(ht[k]) : ht[k]} value={shown(k)} />
            ))}
        </dl>
      )}
      <div className="row">
        {any &&
          (values ? (
            <button type="button" className="btn btn-text" onClick={() => setValues(null)}>
              {ht.hideValues}
            </button>
          ) : (
            <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => void act.run(async () => setValues(await revealIds(orgId, employee.id)))}>
              {act.busy ? ht.showingValues : ht.showValues}
            </button>
          ))}
        {canEdit && (
          <button type="button" className="btn btn-outlined" onClick={onEdit}>
            {ht.editPersonal}
          </button>
        )}
      </div>
      <FormError error={act.error} />
    </section>
  );
}
