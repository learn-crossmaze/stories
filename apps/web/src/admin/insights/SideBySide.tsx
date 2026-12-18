// The Dashboard's "Branches side by side" (docs/INSIGHTS.md): for people who see reports for every branch, each
// branch's day, this month against its targets, staff today and this week, from one call
// (functions/src/insights/branches.ts). Every column is there only for those who may see what it counts.
import { Link } from 'react-router';

import { type BranchRow, branchesSideBySide, type SideBySide } from '../../data/insights';
import { paths } from '../../paths';
import { ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { rt } from '../../strings/insights';
import { Columns, PartsBar, TargetMeter } from './charts';
import { daysIn, monthGauge, rateGauge, renewalRate, staffSegments } from './gauge';

const dayName = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' });
const dayLong = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const dayShort = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const at = (day: string) => new Date(`${day}T12:00:00Z`);

/** A figure, or a dash that says (to screen readers and on pointing) why there is none. */
function Cell({ value }: { value: number | string | null }) {
  if (value !== null) return <td className="num">{value}</td>;
  return (
    <td className="num" title={rt.notCountedHelp}>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{rt.notCounted}</span>
    </td>
  );
}

interface Column {
  key: string;
  label: string;
  value: (r: BranchRow) => number | null;
  text?: (r: BranchRow) => string | null;
}

function columnsFor(sees: SideBySide['sees']): Column[] {
  const cols: Column[] = [];
  if (sees.members) {
    cols.push(
      { key: 'issued', label: rt.colIssued, value: (r) => r.issuedToday },
      { key: 'returned', label: rt.colReturned, value: (r) => r.returnedToday },
      { key: 'active', label: rt.colActive, value: (r) => r.activeMembers },
      { key: 'renewals', label: rt.colRenewals, value: (r) => r.renewalsWeek },
      { key: 'reservations', label: rt.colReservations, value: (r) => r.reservationsWaiting },
    );
  }
  if (sees.deliveries) cols.push({ key: 'deliveries', label: rt.colDeliveries, value: (r) => r.openDeliveries });
  if (sees.staff) {
    cols.push({
      key: 'staff',
      label: rt.colStaff,
      value: (r) => r.staff?.present ?? null,
      text: (r) => (r.staff ? rt.staffOf(r.staff.present, r.staff.expected) : null),
    });
  }
  return cols;
}

function Table({ data }: { data: SideBySide }) {
  const cols = columnsFor(data.sees);
  const total = (c: Column) => {
    const vals = data.branches.map(c.value).filter((v): v is number => v !== null);
    return vals.length ? vals.reduce((n, v) => n + v, 0) : null;
  };
  const staffTotal = data.branches.reduce((n, r) => ({ present: n.present + (r.staff?.present ?? 0), expected: n.expected + (r.staff?.expected ?? 0) }), { present: 0, expected: 0 });
  return (
    <TableWrap label={rt.sideTitle}>
      <table className="table side-table">
        <thead>
          <tr>
            <th scope="col">{rt.colBranch}</th>
            {cols.map((c) => (
              <th scope="col" key={c.key} className="num">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.branches.map((r) => (
            <tr key={r.branchId}>
              <th scope="row">{r.name}</th>
              {cols.map((c) => (
                <Cell key={c.key} value={c.text ? c.text(r) : c.value(r)} />
              ))}
            </tr>
          ))}
        </tbody>
        {data.branches.length > 1 && (
          <tfoot>
            <tr>
              <th scope="row">{rt.total}</th>
              {cols.map((c) => (
                <Cell key={c.key} value={c.key === 'staff' ? (total(c) === null ? null : rt.staffOf(staffTotal.present, staffTotal.expected)) : total(c)} />
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </TableWrap>
  );
}

/** Each branch this month against its own targets. */
function Targets({ data }: { data: SideBySide }) {
  const rows = data.branches.filter((r) => r.kpi);
  if (!rows.length) return null;
  const day = Number(data.day.slice(8, 10));
  return (
    <section className="card" aria-labelledby="side-targets">
      <div className="dash-card-head">
        <h3 id="side-targets">{rt.targetsTitle}</h3>
        {data.mayEditTargets && (
          <Link to={paths.adminTargets} className="btn btn-text">
            {rt.setTargets}
          </Link>
        )}
      </div>
      <p className="muted small">{rt.targetsNote(day, daysIn(data.month))}</p>
      <ul className="target-list">
        {rows.map((r) => {
          const k = r.kpi!;
          const rate = renewalRate(k.renewalsDue, k.renewed);
          const count = (v: number, target: number | null) => (target === null ? String(v) : rt.kpiOf(v, target));
          return (
            <li key={r.branchId}>
              <h4>{r.name}</h4>
              <TargetMeter label={rt.kpiNewMembers} value={count(k.newMembers, r.targets.newMembers)} gauge={monthGauge(k.newMembers, r.targets.newMembers, data.month, data.day)} />
              {k.issues === null ? (
                <TargetMeter label={rt.kpiIssues} value={rt.notCounted} gauge={null} note={rt.kpiDeskOff} />
              ) : (
                <TargetMeter label={rt.kpiIssues} value={count(k.issues, r.targets.issues)} gauge={monthGauge(k.issues, r.targets.issues, data.month, data.day)} />
              )}
              <TargetMeter
                label={rt.kpiRenewalRate}
                value={rate === null ? rt.kpiNoneDue : r.targets.renewalRate === null ? `${rate}%` : rt.kpiRateOf(rate, r.targets.renewalRate)}
                gauge={rateGauge(rate, r.targets.renewalRate)}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function StaffToday({ data }: { data: SideBySide }) {
  const rows = data.branches.filter((r) => r.staff);
  if (!data.sees.staff || !rows.length) return null;
  return (
    <section className="card" aria-labelledby="side-staff">
      <h3 id="side-staff">{rt.staffTitle}</h3>
      <ul className="staff-list">
        {rows.map((r) => (
          <li key={r.branchId}>
            <h4>{r.name}</h4>
            {r.staff!.expected + r.staff!.present + r.staff!.onLeave === 0 ? (
              <p className="muted small">{rt.staffNone}</p>
            ) : (
              <PartsBar label={`${rt.staffTitle}, ${r.name}`} parts={staffSegments(r.staff!)} names={rt.staffParts} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ThisWeek({ week }: { week: NonNullable<SideBySide['week']> }) {
  const holidays = week.days.flatMap((d) => d.holidays.map((name) => ({ day: d.day, name })));
  const sum = (k: 'issued' | 'returned') => week.days.reduce((n, d) => n + (d[k] ?? 0), 0);
  return (
    <section className="card" aria-labelledby="side-week">
      <h3 id="side-week">{rt.weekTitle}</h3>
      {week.branches === 0 ? (
        <p className="muted small">{rt.weekNotCounted}</p>
      ) : (
        <>
          <p className="muted small">{rt.weekIntro}</p>
          <Columns
            title={rt.weekTitle}
            summary={rt.weekChart(sum('issued'), sum('returned'))}
            keyLabel={rt.day}
            points={week.days.map((d) => ({ key: d.day, axis: dayName.format(at(d.day)), name: dayLong.format(at(d.day)) }))}
            series={[
              { name: rt.issuedSeries, values: week.days.map((d) => d.issued) },
              { name: rt.returnedSeries, values: week.days.map((d) => d.returned) },
            ]}
            latest={(s) => rt.weekSoFar(s.values.reduce<number>((n, v) => n + (v ?? 0), 0))}
            height={140}
          />
        </>
      )}
      {holidays.length + week.coming.length === 0 ? (
        <p className="muted small">{rt.weekNoHolidays}</p>
      ) : (
        <>
          {holidays.length > 0 && (
            <>
              <h4>{rt.weekHolidays}</h4>
              <ul className="plain-list">
                {holidays.map((h) => (
                  <li key={`${h.day}-${h.name}`}>{rt.holidayOn(dayShort.format(at(h.day)), h.name)}</li>
                ))}
              </ul>
            </>
          )}
          {week.coming.length > 0 && (
            <>
              <h4>{rt.weekComing}</h4>
              <ul className="plain-list">
                {week.coming.map((h) => (
                  <li key={`${h.day}-${h.name}`}>{rt.holidayOn(dayShort.format(at(h.day)), h.name)}</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}

/** The Dashboard's section; shown by the Dashboard only to people who see reports for every branch. */
export function BranchesSideBySide({ orgId }: { orgId: string }) {
  const data = useAsync(() => branchesSideBySide(orgId), [orgId], { cache: `dash.side.${orgId}` });
  const d = data.data;
  return (
    <section className="section side-by-side" aria-labelledby="dash-side">
      <div className="dash-card-head">
        <h2 id="dash-side">{rt.sideTitle}</h2>
      </div>
      {data.loading && !d ? (
        <SkeletonRows rows={3} />
      ) : !d ? (
        <ErrorState message={data.error ?? rt.sideFailed} onRetry={data.reload} />
      ) : !d.branches.length ? (
        <p className="muted">{rt.noBranches}</p>
      ) : (
        <>
          <p className="muted">{rt.sideIntro(dayShort.format(at(d.day)))}</p>
          <Table data={d} />
          <div className="overview-grid">
            <Targets data={d} />
            <StaffToday data={d} />
            {d.week && <ThisWeek week={d.week} />}
          </div>
        </>
      )}
      {data.error && d && (
        <p className="notice notice-warn" role="alert">
          {t.dashboardPartial}{' '}
          <button type="button" className="btn btn-text" onClick={data.reload}>
            {t.retry}
          </button>
        </p>
      )}
    </section>
  );
}
