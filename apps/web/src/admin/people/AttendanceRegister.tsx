// Attendance → Register: a branch's month, people by days (docs/HRMS.md §8, Register). Read from the server
// (attendance-register), printable with the organization's look and exportable.
import { useState } from 'react';
import { Link } from 'react-router';

import { attendanceRegister, previousMonth, type Register, type RegisterCell, type RegisterPerson } from '../../data/attendance';
import { monthIST } from '../../shared/dates';
import { paths } from '../../paths';
import { ErrorState, Icon, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import type { Sheet } from '../../shared/xlsx';
import { t } from '../../strings';
import { atx } from '../../strings/attendance';
import { ft } from '../../strings/files';
import { ht } from '../../strings/hr';
import { ExportMenu } from '../components/ExportMenu';
import { Notice } from '../components/kit';
import { exportName } from '../exports';
import { posterBrand } from '../feedback/Posters';
import { useWorkspace } from '../Workspace';

const TOTALS = ['present', 'halfDays', 'absent', 'leaveDays', 'weeklyOffs', 'holidays', 'lateDays', 'latePenaltyDays', 'missedCheckouts', 'payableDays'] as const;
const WEEKDAY_LETTER: Record<string, string> = { MON: 'M', TUE: 'T', WED: 'W', THU: 'T', FRI: 'F', SAT: 'S', SUN: 'S' };

/** The cell's marks, as characters beside its letter and as words for its label. */
function marksOf(cell: RegisterCell): { chars: string; words: string[] } {
  const m = atx.marks;
  const pairs: [boolean | undefined, string, string][] = [
    [cell.late, '•', m.late],
    [cell.missed, '!', m.missed],
    [cell.none, '', m.none],
    [cell.halfLeave, '½', m.halfLeave],
    [cell.field === 'F', 'F', m.fieldF],
    [cell.field === 'B', 'B', m.fieldB],
    [cell.edited, '*', m.edited],
    // The leave policy's rules and the branch's calendar (docs/HRMS.md §8, §9), each with its reason in words.
    [cell.sandwich, 'S', m.sandwich],
    [!!cell.short, '⏱', cell.short ? m.short(cell.short) : ''],
    [!!cell.penalty, '₹', cell.penalty ? m.penalty(cell.penalty.n, cell.penalty.allowed) : ''],
    [cell.halfWorking, '◐', m.halfWorking],
    [cell.madeWorking, '+', m.madeWorking],
  ];
  const on = pairs.filter(([is]) => is);
  return { chars: on.map(([, c]) => c).join(''), words: on.map(([, , w]) => w) };
}

/** What a day of a person says in words (its label, and the export). */
export const cellWords = (cell: RegisterCell) => [atx.codes[cell.c], ...marksOf(cell).words].join(', ');

function Cell({ cell, date }: { cell: RegisterCell; date: string }) {
  const { chars } = marksOf(cell);
  const label = atx.cellLabel(date, cellWords(cell));
  return (
    <td className={`reg-cell reg-${cell.c || 'future'}${cell.none ? ' reg-none' : ''}`} title={label}>
      <span aria-hidden="true">
        {cell.c === '-' || cell.c === '' ? '' : cell.c}
        {chars && <sup>{chars}</sup>}
      </span>
      <span className="sr-only">{label}</span>
    </td>
  );
}

/** The register as a sheet: a row per person, a column per day (its letter and marks), then the totals. */
export function registerSheet(r: Register, where: string): Sheet {
  return {
    name: atx.sheetName(r.month),
    rows: [
      [ft.employeeCode, ft.name, ft.branch, ...r.days.map((d) => d.date.slice(8)), ...TOTALS.map((k) => atx.totals[k])],
      ...r.people.map((p) => [p.code, p.name, where, ...p.cells.map((c) => (c.c === '-' || c.c === '' ? '' : `${c.c}${marksOf(c).chars}`)), ...TOTALS.map((k) => p.totals[k])]),
    ],
  };
}

function RegisterTable({ register }: { register: Register }) {
  const present = register.days.map((_, i) => register.people.filter((p) => ['P', 'H', 'IN'].includes(p.cells[i].c)).length);
  return (
    <TableWrap>
      <table className="table compact register">
        <caption className="sr-only">{atx.tabRegister}</caption>
        <thead>
          <tr>
            <th scope="col" className="reg-name">
              {atx.colPerson}
            </th>
            {register.days.map((d) => (
              <th
                key={d.date}
                scope="col"
                className={`reg-day${d.holiday || d.branchDay?.kind === 'HOLIDAY' ? ' reg-holiday' : ''}`}
                title={[d.holiday, d.branchDay ? atx.branchDayTitle(d.branchDay.kind, d.branchDay.reason) : null].filter(Boolean).join(' · ') || undefined}
              >
                <span aria-hidden="true">
                  {Number(d.date.slice(8))}
                  <br />
                  {WEEKDAY_LETTER[d.weekday]}
                </span>
                <span className="sr-only">{d.date}</span>
              </th>
            ))}
            {TOTALS.map((k) => (
              <th key={k} scope="col" className="num">
                <abbr title={atx.totals[k]}>{atx.totalsShort[k]}</abbr>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {register.people.map((p) => (
            <tr key={p.employeeId} className={p.look.flagged ? 'reg-flagged' : undefined}>
              <th scope="row" className="reg-name">
                <Link to={paths.adminEmployee(p.employeeId)}>{p.name}</Link>
                <div className="muted small">
                  {[
                    p.code,
                    p.movedAway ? atx.movedAway : '',
                    p.fieldDays ? atx.fieldDaysN(p.fieldDays) : '',
                    p.exceptions ? atx.exceptionsN(p.exceptions) : '',
                    p.summary ? atx.finalPayable(p.summary.payableDays, p.summary.stale) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </th>
              {p.cells.map((c, i) => (
                <Cell key={register.days[i].date} cell={c} date={register.days[i].date} />
              ))}
              {TOTALS.map((k) => (
                <td key={k} className="num">
                  {p.totals[k]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className="reg-name">
              {atx.presentRow}
            </th>
            {present.map((n, i) => (
              <td key={register.days[i].date} className="num">
                {register.days[i].date > register.today ? '' : n}
              </td>
            ))}
            <td colSpan={TOTALS.length} />
          </tr>
        </tfoot>
      </table>
    </TableWrap>
  );
}

function Legend() {
  return (
    <section className="register-legend" aria-label={atx.legendTitle}>
      <ul className="inline-list">
        {(['P', 'H', 'A', 'L', 'WO', 'HO', 'IN'] as const).map((c) => (
          <li key={c}>
            <span className={`reg-chip reg-${c}`}>{c}</span> {atx.codes[c]}
          </li>
        ))}
      </ul>
      <p className="small muted">{atx.legendMarks}</p>
    </section>
  );
}

function Look({ people }: { people: RegisterPerson[] }) {
  const flagged = people.filter((p) => p.look.flagged);
  return (
    <section className="section" aria-labelledby="register-look">
      <h2 id="register-look">{atx.lookTitle}</h2>
      <p className="muted small">{atx.lookIntro}</p>
      {!flagged.length ? (
        <p>{atx.lookNone}</p>
      ) : (
        <ul className="plain-list">
          {flagged.map((p) => (
            <li key={p.employeeId}>
              <span>
                <strong>{p.name}</strong>: {atx.lookLine(p.totals.absent, p.look.mondaysFridays, p.look.nextToBreaks, p.totals.lateDays, p.totals.missedCheckouts)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function RegisterView({ orgId, scope }: { orgId: string; scope: string[] | 'ALL' }) {
  const { org, myBranches, branch } = useWorkspace();
  const [month, setMonth] = useState(previousMonth(monthIST()));
  const choices = [...myBranches.map((b) => ({ value: b.id, label: b.name })), ...(scope === 'ALL' ? [{ value: 'HO', label: ht.headOffice }] : [])];
  const [where, setWhere] = useState(branch?.id ?? choices[0]?.value ?? 'HO');
  const branchId = where === 'HO' ? null : where;
  const whereLabel = choices.find((c) => c.value === where)?.label ?? '';
  const data = useAsync(() => attendanceRegister(orgId, branchId, month), [orgId, month, where]);
  const brand = org ? posterBrand(org) : null;
  const print = () => {
    const title = document.title;
    document.title = `${atx.tabRegister} ${whereLabel} ${month}`;
    window.print();
    document.title = title;
  };
  const register = data.data && data.data.month === month && data.data.branchId === branchId ? data.data : null;
  return (
    <>
      <div className="toolbar no-print">
        <label className="field-inline">
          {ht.monthLabel}
          <input type="month" value={month} max={monthIST()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
        {choices.length > 1 && (
          <label className="field-inline">
            {atx.registerFor}
            <select value={where} onChange={(e) => setWhere(e.target.value)}>
              {choices.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {register && register.people.length > 0 && (
          <div className="list-actions">
            <button type="button" className="btn btn-outlined" onClick={print}>
              <Icon name="print" /> {atx.print}
            </button>
            <ExportMenu
              what={`${atx.tabRegister} · ${month} · ${whereLabel}`}
              build={() => ({ baseName: exportName('attendance-register', month, whereLabel), sheet: registerSheet(register, whereLabel) })}
            />
          </div>
        )}
      </div>
      <p className="muted no-print">{atx.registerIntro}</p>
      {data.loading && !register ? (
        <SkeletonRows rows={6} />
      ) : data.error || !register ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : !register.people.length ? (
        <p>{atx.registerEmpty}</p>
      ) : (
        <div className="register-sheet">
          {brand && (
            <header className="print-only register-print-head" style={{ borderColor: brand.color }}>
              <img src={brand.logoUrl} alt="" />
              <div>
                <strong>{brand.name}</strong>
                <div>
                  {atx.tabRegister} · {whereLabel} · {month}
                </div>
              </div>
            </header>
          )}
          <Notice tone={register.finalized ? 'ok' : 'warn'}>{register.finalized ? atx.registerFinalized : atx.registerOpen}</Notice>
          <Legend />
          <RegisterTable register={register} />
          <Look people={register.people} />
        </div>
      )}
    </>
  );
}
