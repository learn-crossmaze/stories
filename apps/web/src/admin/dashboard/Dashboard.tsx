import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { catalogueCounts } from '../../data/catalogue';
import { todayCounts } from '../../data/circulation';
import { previousMonth, waitingCalendarCount } from '../../data/attendance';
import { waitingCount } from '../../data/leave';
import { monthIST } from '../../shared/dates';
import { documentQueue, listDocumentTypes } from '../../data/hrDocuments';
import { CheckInCard } from '../people/MyAttendance';
import { memberCounts, RENEWAL_DUE_DAYS, type RenewalFilter } from '../../data/members';
import { dt } from '../../strings/delivery';
import { listStaff } from '../../data/org';
import { ht } from '../../strings/hr';
import { useAsync } from '../../shared/useAsync';
import { paths } from '../../paths';
import { t } from '../../strings';
import { Icon, type IconName, SkeletonRows } from '../../shared/ui';
import { Stat } from '../components/kit';
import { ct } from '../../strings/control';
import { lr } from '../../strings/leaveRules';
import { lt } from '../../strings/library';
import { useWaiting, waiting } from '../attention';
import { pageOn, visibleNav } from '../nav';
import { useWorkspace } from '../Workspace';
import { useTeamPaths } from '../view';
import { useMyOnboarding } from '../people/OnboardingReminder';
import { SecondStepOffCard } from './SecondStepCard';
import { DashboardCards } from './Cards';
import { inUse, moduleStateAt } from '../../data/modules';
import { SummaryCard } from '../insights/DailySummary';
import { BranchesSideBySide } from '../insights/SideBySide';
import { birthdayCounts, employeeNeeds, employeesMissingAny, indexRecords, memberNeeds, membersMissingAny } from '../../data/records';
import { rc } from '../../strings/records';
import { todayChecklists } from '../../data/checklists';
import { myCirculars } from '../../data/circulars';
import { listAssets } from '../../data/assets';
import { uk } from '../../strings/upkeep';
import { ck } from '../../strings/checklists';
import { cc } from '../../strings/circulars';
import { ar } from '../../strings/assets';

const membersWith = (renewal: RenewalFilter) => `${paths.adminMembers}?renewal=${renewal}`;

const approverOk = <T,>(ok: boolean, load: () => Promise<T>) => (ok ? load() : Promise.resolve(null));

const today = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

interface Todo {
  label: string;
  to: string;
  icon: IconName;
  /** How many wait (none for a one-off step, which shows as "To do"). */
  n?: number;
}

/** One line of "Your day": an icon in a soft square, what waits, when, how many, and a chevron (as LITMUS's). */
function DayLine({ todo }: { todo: Todo }) {
  const now = todo.n !== undefined;
  return (
    <li>
      <Link to={todo.to} className={`dash-line${now ? ' today' : ''}`}>
        <span className="dash-line-icon" aria-hidden="true">
          <Icon name={todo.icon} />
        </span>
        <span className="dash-line-title">{todo.label}</span>
        <span className="dash-line-when" aria-hidden="true">
          {now ? t.dashWhenToday : t.dashWhenToDo}
        </span>
        {now && (
          <span className="dash-pill" aria-hidden="true">
            {todo.n}
          </span>
        )}
        <span className="dash-chevron" aria-hidden="true">
          <Icon name="chevronRight" />
        </span>
      </Link>
    </li>
  );
}

/** A side card's figures: what each counts and its number, each opening its page. */
function Figures({ id, title, rows }: { id: string; title: string; rows: { label: string; value: number; to: string }[] }) {
  if (!rows.length) return null;
  return (
    <section className="card dash-card" aria-labelledby={id}>
      <div className="dash-card-head">
        <h2 id={id}>{title}</h2>
      </div>
      <ul className="dash-figures">
        {rows.map((r) => (
          <li key={r.label}>
            <Link to={r.to}>
              <span>{r.label}</span>
              <strong>{r.value}</strong>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Answers "what do I need to do now?" from real data: the items waiting on
 * this person, then today's numbers for their branch and its members.
 */
export function DashboardPage() {
  const team = useTeamPaths();
  const { claims, user } = useAuth();
  const { org, orgs, orgsLoading, branches, branchesLoading, branch, myBranches, modulesLoading, moduleState, modules, allBranches } = useWorkspace();
  const uid = user?.uid ?? '';
  // Master Control → Modules: what belongs to a module that isn't On where the person works is neither read nor shown,
  // and nothing of a module is read before the switches are in (each read below asks again once they are).
  const usable = (to: string) => !modulesLoading && pageOn(to, moduleState);
  // Every read here paints what it showed on the last visit while it reads again (`cache`). What the menu also
  // counts is asked through `waiting`, so opening the console asks for it once, not once each.
  const staffVisible = !!org && can(claims, 'staff.view', org.id);
  const staff = useAsync(() => (org && staffVisible ? listStaff(org.id, branchScope(claims, org.id)) : Promise.resolve(null)), [org?.id, staffVisible], { cache: 'dash.staff' });

  const desk = !!org && !!branch && can(claims, 'members.view', org.id, branch.id);
  const approver = !!org && can(claims, 'deposits.approve', org.id);
  const counts = useAsync(
    async () => {
      if (!org || !branch || !desk) return null;
      const [waits, today] = await Promise.all([waiting.branch(uid, org.id, branch.id, approver, branchScope(claims, org.id)), todayCounts(org.id, branch.id)]);
      return { ...today, ...waits };
    },
    [org?.id, branch?.id, desk, approver],
    { cache: 'dash.counts' },
  );
  const cataloguer = !!org && can(claims, 'books.edit', org.id);
  const catalogue = useAsync(() => (cataloguer ? catalogueCounts(monthIST()) : Promise.resolve(null)), [cataloguer], { cache: 'dash.catalogue' });
  const members = useAsync(() => (org && branch && desk ? memberCounts(org.id, branch.id) : Promise.resolve(null)), [org?.id, branch?.id, desk], { cache: 'dash.members' });
  // New and returned books that are back on the floor but not on a shelf yet.
  const shelver = !!org && !!branch && can(claims, 'copies.manage', org.id, branch.id);
  const unshelved = useAsync(() => (org && branch && shelver ? waiting.unshelved(uid, org.id, branch.id) : Promise.resolve(null)), [org?.id, branch?.id, shelver], { cache: 'dash.unshelved' });

  // Home deliveries waiting to go out or to be received back.
  const dispatcher = !!org && !!branch && can(claims, 'delivery.manage', org.id, branch.id) && usable(paths.opsDeliveries);
  const deliveries = useAsync(() => (org && branch && dispatcher ? waiting.deliveries(uid, org.id, branch.id) : Promise.resolve(null)), [org?.id, branch?.id, dispatcher], {
    cache: 'dash.deliveries',
  });

  const verifier = !!org && can(claims, 'documents.verify', org.id) && usable(paths.adminDocuments);
  const docs = useAsync(
    async () => {
      if (!org || !verifier) return null;
      return documentQueue(org.id, branchScope(claims, org.id), await listDocumentTypes(org.id));
    },
    [org?.id, verifier],
    { cache: 'dash.docs' },
  );

  const attendanceOn = usable(paths.adminAttendance);
  const correctionsApprover = !!org && can(claims, 'corrections.approve', org.id) && attendanceOn;
  const finalizer = !!org && !!branch && can(claims, 'attendance.finalize', org.id, branch.id) && attendanceOn;
  const leaveApprover = !!org && can(claims, 'leave.approve', org.id) && usable(paths.adminLeave);
  const payrollApprover = !!org && can(claims, 'payroll.approve', org.id) && usable(paths.adminPayroll);
  // Waits for the branch: asked while it is still loading, this would run once without it and again with it.
  const att = useAsync(
    async () => {
      if (!org || branchesLoading) return null;
      const scope = branchScope(claims, org.id);
      const [corrections, lock, leave, runs] = await Promise.all([
        approverOk(correctionsApprover, () => waiting.corrections(uid, org.id, scope)),
        finalizer && branch ? waiting.lock(uid, org.id, previousMonth(monthIST()), branch.id) : Promise.resolve(undefined),
        approverOk(leaveApprover, () => waiting.leave(uid, org.id, scope)),
        approverOk(payrollApprover, () => waiting.payroll(uid, org.id, scope)),
      ]);
      return {
        corrections: corrections?.filter((c) => c.employeeUid !== user?.uid).length ?? 0,
        unfinalized: lock !== undefined && lock?.status !== 'FINALIZED',
        leave: leave?.filter((r) => r.employeeUid !== user?.uid).length ?? 0,
        payroll: runs?.filter((r) => r.preparedBy !== user?.uid && r.submittedBy !== user?.uid).length ?? 0,
      };
    },
    [org?.id, branch?.id, branchesLoading, uid, correctionsApprover, finalizer, leaveApprover, payrollApprover],
    { cache: 'dash.att' },
  );

  // Short leave and comp-off waiting for those who decide leave, and calendar change requests for HR (who decides them
  // for every branch): count() reads only, each where its module is on (docs/HRMS.md §8, §9).
  const seesAttendance = !!org && can(claims, 'attendance.view', org.id);
  const shortDecider = leaveApprover && seesAttendance;
  const calendarDecider = !!org && seesAttendance && can(claims, 'hr.config', org.id) && branchScope(claims, org.id) === 'ALL' && usable(paths.adminHolidayCalendar);
  const asks = useAsync(
    async () => {
      if (!org || branchesLoading) return null;
      const scope = branchScope(claims, org.id);
      const [short, compOff, calendar] = await Promise.all([
        approverOk(shortDecider, () => waitingCount(org.id, 'shortLeaves', scope, uid)),
        approverOk(shortDecider, () => waitingCount(org.id, 'compOffs', scope, uid)),
        approverOk(calendarDecider, () => waitingCalendarCount(org.id, uid)),
      ]);
      return { short: short ?? 0, compOff: compOff ?? 0, calendar: calendar ?? 0 };
    },
    [org?.id, branchesLoading, uid, shortDecider, calendarDecider],
    { cache: 'dash.asks' },
  );

  // Birthdays and records missing details at the branch: members' for those who see members, staff's for those who
  // see employees (counts only; the pages list them). The branch's older records are filled in first (once a session,
  // shared with both pages), so the figures count them too; if that fails, what is there is counted.
  const seesMembers = !!org && !!branch && can(claims, 'members.view', org.id, branch.id);
  const seesStaff = !!org && !!branch && can(claims, 'employees.view', org.id, branch.id);
  const recordsReady = (orgId: string, branchId: string) => indexRecords(orgId, branchId, { members: seesMembers, staff: seesStaff }).catch(() => false);
  const birthdaysOn = (seesMembers || seesStaff) && usable(paths.adminBirthdays);
  const birthdays = useAsync(
    async () => {
      if (!org || !branch || !birthdaysOn) return null;
      await recordsReady(org.id, branch.id);
      return birthdayCounts(org.id, branch.id, { members: seesMembers, staff: seesStaff });
    },
    [org?.id, branch?.id, birthdaysOn, seesMembers, seesStaff],
    { cache: 'dash.birthdays' },
  );
  const missingOn = (seesMembers || seesStaff) && usable(paths.adminMissingDetails);
  const missing = useAsync(
    async () => {
      if (!org || !branch || !missingOn) return null;
      await recordsReady(org.id, branch.id);
      // One count each: the page counts each detail.
      const [members, employees] = await Promise.all([
        seesMembers ? memberNeeds(org.id).then((n) => membersMissingAny(org.id, branch.id, n)) : null,
        seesStaff ? employeeNeeds(org.id).then((n) => employeesMissingAny(org.id, branch.id, n)) : null,
      ]);
      return { members, employees };
    },
    [org?.id, branch?.id, missingOn, seesMembers, seesStaff],
    { cache: 'dash.missing' },
  );

  // Looking after the branch (docs/BRANCH_OPS.md): upkeep tasks waiting on the person, today's checklists, the
  // circulars they haven't acknowledged and the warranties and AMCs about to end. Each only where its module is on.
  const upkeepOn =
    !!org &&
    !!branch &&
    (can(claims, 'upkeep.report', org.id, branch.id) || can(claims, 'upkeep.work', org.id, branch.id) || can(claims, 'upkeep.manage', org.id, branch.id)) &&
    usable(paths.opsFacility);
  const checklistsOn =
    !!org &&
    !!branch &&
    (can(claims, 'checklists.fill', org.id, branch.id) || can(claims, 'checklists.manage', org.id, branch.id) || can(claims, 'checklists.review', org.id, branch.id)) &&
    usable(paths.opsChecklists);
  const circularsOn = !!org && usable(paths.adminMyCirculars);
  const assetsOn = !!org && !!branch && can(claims, 'assets.view', org.id, branch.id) && usable(paths.opsAssets);
  const branchOps = useAsync(
    async () => {
      if (!org || !branch) return null;
      const [upkeep, checklists, circulars, assets] = await Promise.all([
        upkeepOn ? waiting.facility(uid, org.id, branch.id) : null,
        checklistsOn ? todayChecklists(org.id, branch.id).then((r) => ({ manager: r.manager, ...r.counts, toReview: r.toReview.length, sentBack: r.returned.length })) : null,
        circularsOn ? myCirculars(org.id).then((r) => r.pending) : null,
        assetsOn ? listAssets(org.id, branch.id, 'LIVE').then((r) => r.counts.endingSoon) : null,
      ]);
      return { upkeep, checklists, circulars, assets };
    },
    [org?.id, branch?.id, upkeepOn, checklistsOn, circularsOn, assetsOn],
    { cache: 'dash.branchOps' },
  );

  const onboarding = useMyOnboarding();
  // What waits under Master Control, as the menu loaded it (the same answer, so the two always agree).
  const { setup, total } = useWaiting();

  if (orgsLoading || branchesLoading || modulesLoading) return <SkeletonRows rows={3} />;

  // "All clear" only once everything has loaded; a part that fails says so instead of hiding its items.
  const parts = [staff, counts, members, unshelved, deliveries, catalogue, docs, att, birthdays, missing, branchOps];
  const loading = parts.some((p) => p.loading) || (!!org && !setup);
  const failed = parts.some((p) => p.error);
  const retry = () => parts.filter((p) => p.error).forEach((p) => p.reload());

  const activeBranches = branches.filter((b) => b.status === 'ACTIVE');
  // Branch staff count only the branches they work at.
  const shownBranches = org && branchScope(claims, org.id) === 'ALL' ? activeBranches : myBranches;
  const activeStaff = staff.data?.filter((m) => m.status === 'ACTIVE') ?? null;
  const todos: Todo[] = [];
  if (user && !user.emailVerified) todos.push({ label: t.todoVerifyEmail, to: paths.setup, icon: 'alert' });
  if (onboarding.data?.missing.length) todos.push({ label: ht.obTodo(onboarding.data.missing.length), to: paths.adminMyOnboarding, icon: 'person' });
  if (claims.sa && orgs.length === 0) todos.push({ label: t.todoCreateOrg, to: paths.adminOrgs, icon: 'building' });
  if (org && can(claims, 'branches.manage', org.id) && activeBranches.length === 0) {
    todos.push({ label: t.todoCreateBranch, to: paths.adminBranches, icon: 'store' });
  }
  if (org && can(claims, 'staff.manageRoles', org.id) && activeStaff && activeStaff.length <= 1) {
    todos.push({ label: t.todoAddStaff, to: paths.adminStaff, icon: 'key' });
  }
  const c = counts.data;
  if (c?.inspection) todos.push({ label: `${c.inspection} ${lt.awaitingInspection.toLowerCase()}`, to: paths.adminDesk, icon: 'scan', n: c.inspection });
  if (unshelved.data) todos.push({ label: lt.todoUnshelved(unshelved.data), to: paths.adminShelve, icon: 'shelves', n: unshelved.data });
  if (c?.incoming) todos.push({ label: `${c.incoming} ${lt.incomingTransfers.toLowerCase()}`, to: paths.adminTransfers, icon: 'truck', n: c.incoming });
  if (deliveries.data?.requested) todos.push({ label: dt.todoDispatch(deliveries.data.requested), to: paths.opsDeliveries, icon: 'parcel', n: deliveries.data.requested });
  if (deliveries.data?.returning) todos.push({ label: dt.todoReceive(deliveries.data.returning), to: `${paths.opsDeliveries}?tab=RETURNING`, icon: 'parcel', n: deliveries.data.returning });
  const d = docs.data;
  if (d?.pending.length) todos.push({ label: ht.todoDocsPending(d.pending.length), to: paths.adminDocuments, icon: 'folder', n: d.pending.length });
  if (d?.expired.length) todos.push({ label: ht.todoDocsExpired(d.expired.length), to: paths.adminDocuments, icon: 'alert', n: d.expired.length });
  if (d?.expiring.length) todos.push({ label: ht.todoDocsExpiring(d.expiring.length), to: paths.adminDocuments, icon: 'folder', n: d.expiring.length });
  if (att.data?.corrections) todos.push({ label: ht.todoCorrections(att.data.corrections), to: team.attendance, icon: 'clock', n: att.data.corrections });
  if (att.data?.payroll) todos.push({ label: ht.todoPayroll(att.data.payroll), to: paths.adminPayroll, icon: 'payments', n: att.data.payroll });
  if (att.data?.leave) todos.push({ label: ht.todoLeave(att.data.leave), to: team.leave, icon: 'calendar', n: att.data.leave });
  if (asks.data?.short) todos.push({ label: lr.todoShort(asks.data.short), to: `${paths.adminLeave}?tab=short`, icon: 'calendar', n: asks.data.short });
  if (asks.data?.compOff) todos.push({ label: lr.todoCompOff(asks.data.compOff), to: `${paths.adminLeave}?tab=compoff`, icon: 'calendar', n: asks.data.compOff });
  if (asks.data?.calendar) todos.push({ label: lr.todoCalendar(asks.data.calendar), to: paths.adminHolidayCalendar, icon: 'calendar', n: asks.data.calendar });
  if (att.data?.unfinalized) todos.push({ label: ht.todoFinalize(previousMonth(monthIST())), to: team.attendance, icon: 'clock' });
  const ops = branchOps.data;
  if (ops?.circulars) todos.push({ label: cc.todoRead(ops.circulars), to: paths.adminMyCirculars, icon: 'megaphone', n: ops.circulars });
  if (ops?.checklists) {
    const k = ops.checklists;
    const open = k.due - k.submitted;
    if (k.late) todos.push({ label: ck.todoLate(k.late), to: paths.opsChecklists, icon: 'checklist', n: k.late });
    else if (open > 0) todos.push({ label: ck.todoDue(open), to: paths.opsChecklists, icon: 'checklist', n: open });
    if (k.sentBack) todos.push({ label: ck.todoSentBack(k.sentBack), to: paths.opsChecklists, icon: 'checklist', n: k.sentBack });
    if (k.toReview) todos.push({ label: ck.todoReview(k.toReview), to: paths.opsChecklists, icon: 'checklist', n: k.toReview });
    if (k.manager && k.flagged) todos.push({ label: ck.todoFlagged(k.flagged), to: paths.opsFacilityCompliance, icon: 'alert' });
  }
  if (ops?.upkeep) {
    const u = ops.upkeep;
    if (u.manager && u.toAssign) todos.push({ label: uk.todoAssign(u.toAssign), to: paths.opsFacilityReports, icon: 'wrench', n: u.toAssign });
    if (u.overdue) todos.push({ label: uk.todoOverdue(u.overdue), to: `${paths.opsFacility}?overdue=1`, icon: 'alert', n: u.overdue });
    if (u.toSignOff) todos.push({ label: uk.todoSignOff(u.toSignOff), to: paths.opsFacility, icon: 'wrench', n: u.toSignOff });
    if (u.mine) todos.push({ label: uk.todoMine(u.mine), to: `${paths.opsFacility}?who=mine`, icon: 'wrench', n: u.mine });
  }
  if (ops?.assets) todos.push({ label: ar.todoEnding(ops.assets), to: paths.opsAssetReport, icon: 'laptop' });
  if (c?.approvals) todos.push({ label: `${c.approvals} ${lt.approvalsPending.toLowerCase()}`, to: paths.adminDeposits, icon: 'wallet', n: c.approvals });
  const mc = members.data;
  if (mc?.DUE) todos.push({ label: t.todoRenewals(mc.DUE, RENEWAL_DUE_DAYS), to: membersWith('DUE'), icon: 'card', n: mc.DUE });
  // Master Control: only what is missing or broken there, in the menu's order.
  for (const year of setup?.holidayYears ?? []) todos.push({ label: ct.todoHolidays(year), to: paths.adminSettingsSchedule, icon: 'calendar' });
  if (setup?.noLeaveType) todos.push({ label: ct.todoLeaveTypes, to: paths.adminSettingsLeave, icon: 'calendar' });
  if (setup?.letterDrafts) todos.push({ label: ct.todoLetterDrafts(setup.letterDrafts), to: paths.adminSettingsLetters, icon: 'folder' });
  if (setup?.payrollUnconfirmed) todos.push({ label: ct.todoPayrollSettings, to: paths.adminSettingsPayroll, icon: 'payments' });
  if (setup?.whatsapp) todos.push({ label: ct.todoWhatsApp(setup.whatsapp), to: paths.adminSettingsWhatsApp, icon: 'chat' });
  if (setup?.courierTests) todos.push({ label: ct.todoCourierTest(setup.courierTests), to: paths.adminSettingsDelivery, icon: 'parcel' });
  if (setup?.noAlertRecipients) todos.push({ label: ct.todoAlerts, to: paths.adminWebsiteConnections, icon: 'bell' });

  const firstName = (user?.displayName ?? '').split(' ')[0];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? t.goodMorning : hour < 17 ? t.goodAfternoon : t.goodEvening;
  const orgWide = !!org && branchScope(claims, org.id) === 'ALL';
  const where = allBranches ? t.allBranches : (branch?.name ?? org?.name);
  // Branches side by side: for those who see reports for every branch, once the overviews are On at one of them.
  const sideBySide = orgWide && can(claims, 'reports.view', org.id) && activeBranches.some((b) => inUse(moduleStateAt(modules, 'insights', b.id)));

  // Quick actions (as LITMUS's): the most used pages this person's menu has, the main one last.
  const menu = visibleNav(claims, org?.id ?? null, moduleState);
  const inMenu = (to: string) => menu.some((i) => i.to === to);
  const actions = [
    { to: paths.adminDesk, label: t.dashActDesk },
    { to: paths.adminMembers, label: t.dashActMembers },
    { to: paths.adminBooksBulk, label: t.dashActReceive },
    { to: paths.adminPeople, label: t.dashActPeople },
  ].filter((a) => inMenu(a.to));
  const shown = actions.length >= 3 || !usable(paths.adminMyLeave) ? actions.slice(0, 3) : [...actions, { to: paths.adminMyLeave, label: t.dashActLeave }];
  const [main, ...others] = shown;
  const due = todos.filter((x) => usable(x.to));

  const tiles = [
    c && { label: lt.issuedToday, value: c.issuedToday, to: paths.adminDesk, note: t.dashExchanges(c.exchangesToday), tone: 'muted' as const },
    c && { label: lt.holdsReady, value: c.holds, to: paths.adminReservations, note: t.dashHoldsWaiting(c.waiting), tone: c.waiting ? ('warn' as const) : ('muted' as const) },
    mc && { label: t.dashActiveMembers, value: mc.ACTIVE, to: membersWith('ACTIVE'), note: t.dashDue(mc.DUE, RENEWAL_DUE_DAYS), tone: mc.DUE ? ('warn' as const) : ('good' as const) },
    catalogue.data && { label: t.dashboardTitles, value: catalogue.data.titles, to: paths.adminBooks, note: t.dashAddedMonth(catalogue.data.addedThisMonth), tone: 'good' as const },
    !c && org && (orgWide || activeStaff) && { label: t.navBranches, value: shownBranches.length, to: paths.adminBranches },
    !c && activeStaff && { label: t.dashboardStaffWithAccess, value: activeStaff.length, to: paths.adminStaff },
  ]
    .filter((x) => !!x)
    .filter((x) => usable(x.to));

  return (
    <div className="dash">
      <header className="dash-welcome">
        <div>
          <p className="dash-eyebrow">{[where, today.format(new Date())].filter(Boolean).join(' · ')}</p>
          <h1>{firstName ? `${greeting}, ${firstName}` : greeting}</h1>
          <p className="lede">{t.dashWaiting(total)}</p>
        </div>
        <nav className="dash-actions" aria-label={t.dashQuickActions}>
          {others.map((a) => (
            <Link key={a.to} className="btn btn-outlined" to={a.to}>
              {a.label}
            </Link>
          ))}
          {main && (
            <Link className="btn btn-filled" to={main.to}>
              {main.label}
            </Link>
          )}
        </nav>
      </header>

      {tiles.length > 0 && (
        <div className="stats dash-stats">
          {tiles.map((tile) => (
            <Stat key={tile.label} {...tile} />
          ))}
        </div>
      )}

      {org && (branch || allBranches) && <DashboardCards orgId={org.id} branchId={allBranches ? null : (branch?.id ?? null)} usable={usable} />}

      <div className="dash-columns">
        <section className="card dash-card dash-main" aria-labelledby="dash-attention">
          <div className="dash-card-head">
            <h2 id="dash-attention">{t.dashYourDay}</h2>
          </div>
          {failed && (
            <p className="notice notice-warn" role="alert">
              {t.dashboardPartial}{' '}
              <button type="button" className="btn btn-text" onClick={retry}>
                {t.retry}
              </button>
            </p>
          )}
          {due.length === 0 && loading ? (
            <SkeletonRows rows={2} />
          ) : due.length === 0 ? (
            <p className="all-clear">
              <Icon name="check" /> {t.dashboardAllClear}
            </p>
          ) : (
            <ul className="todo-list dash-lines">
              {due.map((todo) => (
                <DayLine key={todo.label} todo={todo} />
              ))}
            </ul>
          )}
        </section>

        <div className="dash-side">
          {claims.sa && <SecondStepOffCard />}
          {usable(paths.adminMyAttendance) && <CheckInCard compact />}
          <SummaryCard />
          {c && branch && (
            <Figures
              id="dash-today"
              title={t.dashboardToday(branch.name)}
              rows={[
                { label: lt.exchangesToday, value: c.exchangesToday, to: paths.adminDesk },
                { label: lt.waitingReservations, value: c.waiting, to: paths.adminReservations },
                { label: lt.awaitingInspection, value: c.inspection, to: paths.adminDesk },
                ...(unshelved.data != null ? [{ label: lt.unshelved, value: unshelved.data, to: paths.adminShelve }] : []),
                { label: lt.incomingTransfers, value: c.incoming, to: paths.adminTransfers },
              ].filter((r) => usable(r.to))}
            />
          )}
          {mc && branch && (
            <Figures
              id="dash-members"
              title={t.dashboardMembers(branch.name)}
              rows={[
                { label: lt.subDue(RENEWAL_DUE_DAYS), value: mc.DUE, to: membersWith('DUE') },
                { label: lt.subExpired, value: mc.EXPIRED, to: membersWith('EXPIRED') },
                { label: lt.allMembers, value: mc.ALL, to: paths.adminMembers },
              ]}
            />
          )}
          {birthdays.data && (
            <Figures
              id="dash-birthdays"
              title={rc.dashBirthdays}
              rows={[
                { label: rc.dashBirthdaysToday, value: birthdays.data.today, to: paths.adminBirthdays },
                { label: rc.dashBirthdaysWeek, value: birthdays.data.week, to: paths.adminBirthdays },
              ]}
            />
          )}
          {missing.data && (
            <Figures
              id="dash-missing"
              title={rc.dashMissing}
              rows={[
                ...(missing.data.members !== null ? [{ label: rc.dashMissingMembers, value: missing.data.members, to: paths.adminMissingDetails }] : []),
                ...(missing.data.employees !== null ? [{ label: rc.dashMissingEmployees, value: missing.data.employees, to: paths.adminMissingDetails }] : []),
              ]}
            />
          )}
          {catalogue.data && (
            <Figures
              id="dash-catalogue"
              title={t.navCatalogue}
              rows={[
                { label: t.dashboardTitles, value: catalogue.data.titles, to: paths.adminBooks },
                { label: t.dashboardAddedThisMonth, value: catalogue.data.addedThisMonth, to: paths.adminBooks },
              ]}
            />
          )}
          {org && (orgWide || activeStaff) && (
            <Figures
              id="dash-org"
              title={org.name}
              rows={[
                { label: t.navBranches, value: shownBranches.length, to: paths.adminBranches },
                ...(activeStaff ? [{ label: t.dashboardStaffWithAccess, value: activeStaff.length, to: paths.adminStaff }] : []),
              ]}
            />
          )}
        </div>
      </div>

      {sideBySide && org && <BranchesSideBySide orgId={org.id} />}
    </div>
  );
}
