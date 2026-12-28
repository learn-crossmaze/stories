// The Dashboard's cards (docs/INSIGHTS.md §Dashboard, D180), as LITMUS's at-a-glance view adapted for a library: staff
// in today, new enquiries this week against last, cash in hand with the day to hand it over by, days without an
// incident, open facility tasks and the checklists' compliance; this week's calendar; the month's enquiries against
// the target; members by plan; and for finance staff the money waiting. One call (functions/src/insights/dashboard.ts)
// that counts with count() and sum() only; each part comes only to someone with its right where its module is On. With
// "All branches" picked (D181) the tiles add every branch up and a table shows each one.
import { Link } from 'react-router';

import { type DashboardCards as Cards, dashboardCards, type DashboardRow } from '../../data/insights';
import { paths } from '../../paths';
import { money } from '../../shared/format';
import { ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { dc, rt } from '../../strings/insights';
import { Stat } from '../components/kit';
import { Bars, PartsBar } from '../insights/charts';
import { longMonth, staffSegments } from '../insights/gauge';

const at = (day: string) => new Date(`${day}T12:00:00Z`);
const dayShort = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const weekday = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' });
const short = (day: string) => dayShort.format(at(day));

type Tone = 'good' | 'warn' | 'bad' | 'muted';
interface Tile {
  label: string;
  value: number | string;
  to: string;
  note?: string;
  tone?: Tone;
}

/** The parts each row has, added up over the branches shown (null where no branch has the part). */
function together(rows: DashboardRow[]) {
  const has = <K extends keyof DashboardRow>(k: K) => rows.map((r) => r[k]).filter((v): v is NonNullable<DashboardRow[K]> => v !== null);
  const add = (values: number[]) => values.reduce((n, v) => n + v, 0);
  const staff = has('staff');
  const enquiries = has('enquiries');
  const cash = has('cash');
  const incidents = has('incidents');
  const facility = has('facility');
  const members = has('activeMembers');
  const handOver = cash.map((c) => c.handOverBy).filter((d): d is string => !!d);
  const recorded = incidents.filter((i) => i.daysWithout !== null);
  const latest = recorded.length ? recorded.reduce((a, b) => (a.daysWithout! <= b.daysWithout! ? a : b)) : null;
  return {
    staff: staff.length
      ? { expected: add(staff.map((s) => s.expected)), present: add(staff.map((s) => s.present)), late: add(staff.map((s) => s.late)), onLeave: add(staff.map((s) => s.onLeave)) }
      : null,
    enquiries: enquiries.length ? { week: add(enquiries.map((e) => e.week)), lastWeek: add(enquiries.map((e) => e.lastWeek)) } : null,
    cash: cash.length
      ? {
          inHandMinor: add(cash.map((c) => c.inHandMinor)),
          // The branch that must hand over first sets the day.
          handOverBy: handOver.length ? handOver.sort()[0] : null,
          heldSince:
            cash
              .map((c) => c.heldSince)
              .filter((d): d is string => !!d)
              .sort()[0] ?? null,
          tooLong: cash.some((c) => c.tooLong),
          overDays: cash.some((c) => c.overDays),
          overAmount: cash.some((c) => c.overAmount),
        }
      : null,
    incidents: incidents.length ? (latest ?? { daysWithout: null, lastOn: null }) : null,
    facility: facility.length ? { open: add(facility.map((f) => f.open)), overdue: add(facility.map((f) => f.overdue)) } : null,
    activeMembers: members.length ? add(members) : null,
  };
}

function tilesOf(d: Cards, usable: (to: string) => boolean): Tile[] {
  const all = together(d.rows);
  const one = d.rows.length === 1 ? d.rows[0] : null;
  const tiles: (Tile | null)[] = [
    all.staff && {
      label: dc.staffIn,
      value: all.staff.expected || all.staff.present ? dc.staffOf(all.staff.present, all.staff.expected) : '0',
      to: paths.adminAttendance,
      note: all.staff.expected || all.staff.present || all.staff.onLeave ? dc.staffNote(all.staff.late, all.staff.onLeave) : dc.noStaffToday,
      tone: all.staff.late ? 'warn' : 'muted',
    },
    all.enquiries && {
      label: dc.newEnquiries,
      value: all.enquiries.week,
      to: paths.adminEnquiries,
      note: dc.vsLastWeek(all.enquiries.week, all.enquiries.lastWeek),
      tone: all.enquiries.week >= all.enquiries.lastWeek ? 'good' : 'warn',
    },
    all.cash && {
      label: dc.cashInHand,
      value: money(all.cash.inHandMinor),
      to: paths.adminCash,
      note: !all.cash.inHandMinor
        ? dc.nothingHeld
        : all.cash.overDays && all.cash.heldSince
          ? dc.heldTooLong(short(all.cash.heldSince))
          : all.cash.overAmount
            ? dc.overLimit
            : all.cash.handOverBy
              ? dc.handOverBy(short(all.cash.handOverBy))
              : undefined,
      tone: all.cash.tooLong ? 'bad' : 'muted',
    },
    all.activeMembers !== null ? { label: dc.activeMembers, value: all.activeMembers, to: paths.adminMembers } : null,
    all.incidents && {
      label: dc.noIncident,
      value: all.incidents.daysWithout ?? '—',
      to: paths.adminIncidents,
      note: all.incidents.lastOn ? dc.lastIncident(short(all.incidents.lastOn)) : dc.noIncidentYet,
      tone: 'good',
    },
    all.facility && {
      label: dc.facilityOpen,
      value: all.facility.open,
      to: paths.opsFacility,
      note: dc.facilityOverdue(all.facility.overdue),
      tone: all.facility.overdue ? 'bad' : 'muted',
    },
    one?.compliance
      ? {
          label: dc.compliance,
          value: one.compliance.score === null ? '—' : `${one.compliance.score}%`,
          to: paths.opsFacilityCompliance,
          note: one.compliance.score === null ? dc.complianceNone : dc.complianceNote(one.compliance.missed),
          tone: one.compliance.missed ? 'warn' : 'good',
        }
      : null,
  ];
  return tiles.filter((x): x is Tile => !!x).filter((x) => usable(x.to));
}

function Week({ d, usable }: { d: Cards; usable: (to: string) => boolean }) {
  const anything = d.week.days.some((x) => x.holidays.length || x.birthdays || x.onLeave || x.checklists);
  return (
    <section className="card dash-card" aria-labelledby="dash-week">
      <div className="dash-card-head">
        <h2 id="dash-week">{dc.weekTitle}</h2>
        {usable(paths.adminHolidayCalendar) && (
          <Link to={paths.adminHolidayCalendar} className="btn btn-text">
            {dc.openCalendar}
          </Link>
        )}
      </div>
      <p className="muted small">{dc.weekIntro}</p>
      <ol className="dash-week">
        {d.week.days.map((x) => {
          const items = [
            ...x.holidays.map((h) => `${dc.weekHoliday}: ${h}`),
            ...(x.birthdays ? [dc.weekBirthdays(x.birthdays)] : []),
            ...(x.onLeave ? [dc.weekLeave(x.onLeave)] : []),
            ...(x.checklists ? [dc.weekChecklists(x.checklists)] : []),
          ];
          const isToday = x.day === d.day;
          return (
            <li key={x.day} className={`dash-day${isToday ? ' today' : ''}${x.holidays.length ? ' holiday' : ''}`} aria-current={isToday ? 'date' : undefined}>
              <span className="dash-day-name">
                {weekday.format(at(x.day))} <span className="muted">{short(x.day)}</span>
                {isToday && <span className="sr-only"> ({dc.today})</span>}
              </span>
              {items.length ? (
                <ul className="plain-list small">
                  {items.map((i) => (
                    <li key={i}>{i}</li>
                  ))}
                </ul>
              ) : (
                <span className="muted small">{anything ? dc.weekNothing : ''}</span>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Enquiries({ f }: { f: NonNullable<Cards['funnel']> }) {
  const rows = [
    { key: 'received', name: dc.stages.received, value: f.received },
    { key: 'NEW', name: dc.stages.NEW, value: f.stages.NEW },
    { key: 'CONTACTED', name: dc.stages.CONTACTED, value: f.stages.CONTACTED },
    { key: 'VISIT_BOOKED', name: dc.stages.VISIT_BOOKED, value: f.stages.VISIT_BOOKED },
    { key: 'joined', name: dc.stages.joined, value: f.joined },
    { key: 'lost', name: dc.stages.lost, value: f.lost },
  ];
  return (
    <section className="card dash-card" aria-labelledby="dash-enquiries">
      <div className="dash-card-head">
        <h2 id="dash-enquiries">{dc.enquiriesTitle(longMonth(f.month))}</h2>
        <Link to={paths.adminEnquiries} className="btn btn-text">
          {dc.openEnquiries}
        </Link>
      </div>
      <Bars rows={rows} label={dc.enquiriesTitle(longMonth(f.month))} />
      <p className="muted small">
        {f.target === null ? dc.noTarget : dc.joinedOfTarget(f.joined, f.target)} · {dc.followUpsDue(f.followUpsDue)}
      </p>
    </section>
  );
}

function Plans({ plans }: { plans: NonNullable<Cards['plans']> }) {
  return (
    <section className="card dash-card" aria-labelledby="dash-plans">
      <div className="dash-card-head">
        <h2 id="dash-plans">{dc.plansTitle}</h2>
      </div>
      {plans.length ? <Bars rows={plans.map((p) => ({ key: p.planId, name: p.name, value: p.members }))} label={dc.plansLabel} /> : <p className="muted small">{dc.plansNone}</p>}
    </section>
  );
}

function Finance({ f, usable }: { f: NonNullable<Cards['finance']>; usable: (to: string) => boolean }) {
  const tiles: Tile[] = [];
  if (f.approvals) {
    tiles.push({
      label: dc.approvalsWaiting,
      value: f.approvals.bills + f.approvals.orders,
      to: paths.adminFinance,
      note: dc.approvalsNote(f.approvals.bills, f.approvals.orders),
      tone: f.approvals.bills + f.approvals.orders ? 'warn' : 'muted',
    });
  }
  if (f.billsDue) {
    tiles.push({
      label: dc.billsToPay,
      value: f.billsDue.count,
      to: paths.adminFinance,
      note: dc.billsNote(f.billsDue.amountMinor, f.billsDue.overdue),
      tone: f.billsDue.overdue ? 'bad' : 'muted',
    });
  }
  if (f.tds) {
    tiles.push({
      label: dc.tdsToDeposit(short(f.tds.dueOn)),
      value: money(f.tds.amountMinor),
      to: paths.adminTds,
      note: dc.tdsNote(longMonth(f.tds.month), f.tds.overdueMinor ? money(f.tds.overdueMinor) : null),
      tone: f.tds.overdueMinor ? 'bad' : f.tds.amountMinor ? 'warn' : 'muted',
    });
  }
  const shown = tiles.filter((x) => usable(x.to));
  if (!shown.length) return null;
  return (
    <section className="dash-finance" aria-labelledby="dash-finance">
      <h2 id="dash-finance">{dc.financeTitle}</h2>
      <div className="stats dash-stats">
        {shown.map((x) => (
          <Stat key={x.label} {...x} />
        ))}
      </div>
    </section>
  );
}

/** A figure, or a dash that says why there is none. */
function Cell({ value }: { value: number | string | null }) {
  if (value !== null) return <td className="num">{value}</td>;
  return (
    <td className="num" title={rt.notCountedHelp}>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{rt.notCounted}</span>
    </td>
  );
}

/** Every branch side by side, while "All branches" is picked. */
function EachBranch({ rows }: { rows: DashboardRow[] }) {
  const cols: { key: string; label: string; show: boolean; value: (r: DashboardRow) => number | string | null }[] = [
    { key: 'staff', label: dc.colStaff, show: rows.some((r) => r.staff), value: (r) => (r.staff ? dc.staffOf(r.staff.present, r.staff.expected) : null) },
    { key: 'enquiries', label: dc.colEnquiries, show: rows.some((r) => r.enquiries), value: (r) => r.enquiries?.week ?? null },
    { key: 'members', label: dc.colMembers, show: rows.some((r) => r.activeMembers !== null), value: (r) => r.activeMembers },
    { key: 'cash', label: dc.colCash, show: rows.some((r) => r.cash), value: (r) => (r.cash ? money(r.cash.inHandMinor) : null) },
    { key: 'incident', label: dc.colIncident, show: rows.some((r) => r.incidents), value: (r) => (r.incidents ? (r.incidents.daysWithout ?? dc.noIncidentYet) : null) },
    { key: 'facility', label: dc.colFacility, show: rows.some((r) => r.facility), value: (r) => r.facility?.open ?? null },
    {
      key: 'compliance',
      label: dc.colCompliance,
      show: rows.some((r) => r.compliance),
      value: (r) => (r.compliance ? (r.compliance.score === null ? dc.complianceNone : `${r.compliance.score}%`) : null),
    },
  ];
  const shown = cols.filter((c) => c.show);
  if (!shown.length) return null;
  return (
    <section className="section" aria-labelledby="dash-each">
      <h2 id="dash-each">{dc.branchesTitle}</h2>
      <TableWrap label={dc.branchesTitle}>
        <table className="table side-table">
          <thead>
            <tr>
              <th scope="col">{dc.colBranch}</th>
              {shown.map((c) => (
                <th scope="col" key={c.key} className="num">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.branchId}>
                <th scope="row">{r.name}</th>
                {shown.map((c) => (
                  <Cell key={c.key} value={c.value(r)} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </section>
  );
}

/** Staff in today at each branch (one branch: its bar). */
function StaffBars({ rows }: { rows: DashboardRow[] }) {
  const withStaff = rows.filter((r) => r.staff && r.staff.expected + r.staff.present + r.staff.onLeave > 0);
  if (rows.length !== 1 || !withStaff.length) return null;
  const r = withStaff[0];
  return <PartsBar label={`${dc.staffIn}, ${r.name}`} parts={staffSegments(r.staff!)} names={rt.staffParts} />;
}

/** The cards. `branchId` null: every branch the person works at. */
export function DashboardCards({ orgId, branchId, usable }: { orgId: string; branchId: string | null; usable: (to: string) => boolean }) {
  const data = useAsync(() => dashboardCards(orgId, branchId), [orgId, branchId], { cache: `dash.cards.${orgId}.${branchId ?? '*'}` });
  const d = data.data;
  if (data.loading && !d) return <SkeletonRows rows={2} />;
  if (!d) return <ErrorState message={data.error ?? dc.failed} onRetry={data.reload} />;
  const tiles = tilesOf(d, usable);
  return (
    <>
      {tiles.length > 0 && (
        <div className="stats dash-stats" role="group" aria-label={dc.cardsLabel}>
          {tiles.map((x) => (
            <Stat key={x.label} {...x} />
          ))}
        </div>
      )}
      <StaffBars rows={d.rows} />
      {d.finance && <Finance f={d.finance} usable={usable} />}
      <div className="overview-grid dash-cards">
        <Week d={d} usable={usable} />
        {d.funnel && usable(paths.adminEnquiries) && <Enquiries f={d.funnel} />}
        {d.plans && <Plans plans={d.plans} />}
      </div>
      {d.rows.length > 1 && <EachBranch rows={d.rows} />}
      {data.error && (
        <p className="notice notice-warn" role="alert">
          {t.dashboardPartial}{' '}
          <button type="button" className="btn btn-text" onClick={data.reload}>
            {t.retry}
          </button>
        </p>
      )}
    </>
  );
}
