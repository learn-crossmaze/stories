// Organization → Monthly report (docs/INSIGHTS.md): one month at the branch chosen in the top bar beside the month
// before it, and what needs attention. Printed, or saved as a PDF, from the browser: the print stylesheet leaves out
// the menu, the top bar and the controls. Server: functions/src/insights/report.ts.
import { useState } from 'react';
import { Link } from 'react-router';

import { type Attention, branchReport, type BranchReport, type MonthFigures } from '../../data/insights';
import { paths } from '../../paths';
import { monthIST } from '../../shared/dates';
import { money, when } from '../../shared/format';
import { Icon, NoOrgState, ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { rt } from '../../strings/insights';
import { SelectField } from '../components/Dialog';
import { NeedBranch } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { addMonths, change, longMonth, renewalRate } from './gauge';

/** Months a report can be asked for, newest first (reports start in January 2024). */
const FIRST_MONTH = '2024-01';
const MONTHS_LISTED = 24;

export function monthChoices(now: string): string[] {
  return Array.from({ length: MONTHS_LISTED }, (_, i) => addMonths(now, -i)).filter((m) => m >= FIRST_MONTH);
}

interface Row {
  label: string;
  now: number | null;
  before: number | null;
  target?: number | null;
  /** How to show a value (a sum of money, a share). */
  format?: (v: number) => string;
  /** Changes said in money. */
  money?: boolean;
}

function changeText(r: Row): string {
  if (r.now === null || r.before === null) return '';
  const c = change(r.now, r.before);
  if (c.direction === 'same') return rt.sameAsBefore;
  if (r.money) return c.direction === 'up' ? rt.upMoney(c.delta) : rt.downMoney(-c.delta);
  return c.direction === 'up' ? rt.up(c.delta, c.percent) : rt.down(-c.delta, c.percent);
}

function sections(now: MonthFigures, before: MonthFigures, targets: BranchReport['targets']): { title: string; rows: Row[]; note?: string }[] {
  const out: { title: string; rows: Row[]; note?: string }[] = [];
  const pct = (v: number) => `${v}%`;
  if (now.members) {
    const b = before.members;
    out.push({
      title: rt.sectionMembers,
      rows: [
        { label: rt.rowJoined, now: now.members.joined, before: b?.joined ?? null, target: targets.newMembers },
        { label: rt.rowRenewalsDue, now: now.members.renewalsDue, before: b?.renewalsDue ?? null },
        { label: rt.rowRenewed, now: now.members.renewed, before: b?.renewed ?? null },
        {
          label: rt.rowRenewalRate,
          now: renewalRate(now.members.renewalsDue, now.members.renewed),
          before: b ? renewalRate(b.renewalsDue, b.renewed) : null,
          target: targets.renewalRate,
          format: pct,
        },
      ],
    });
  }
  if (now.lending) {
    const b = before.lending;
    out.push({
      title: rt.sectionLending,
      rows: [
        { label: rt.rowIssued, now: now.lending.issued, before: b?.issued ?? null, target: targets.issues },
        { label: rt.rowReturned, now: now.lending.returned, before: b?.returned ?? null },
        { label: rt.rowExchanges, now: now.lending.exchanges, before: b?.exchanges ?? null },
      ],
    });
  }
  if (now.payments) {
    const b = before.payments;
    out.push({
      title: rt.sectionPayments,
      rows: [
        { label: rt.rowPayments, now: now.payments.payments, before: b?.payments ?? null },
        { label: rt.rowAmount, now: now.payments.amountMinor, before: b?.amountMinor ?? null, format: money, money: true },
      ],
    });
  }
  if (now.deliveries) {
    const b = before.deliveries;
    out.push({
      title: rt.sectionDeliveries,
      rows: [
        { label: rt.rowRequested, now: now.deliveries.requested, before: b?.requested ?? null },
        { label: rt.rowCompleted, now: now.deliveries.completed, before: b?.completed ?? null },
      ],
    });
  }
  if (now.attendance) {
    const a = now.attendance;
    const b = before.attendance;
    out.push({
      title: rt.sectionAttendance,
      note: a.finalized ? undefined : rt.attendanceDraft,
      rows: [
        ...(a.people !== null ? [{ label: rt.rowPeople, now: a.people, before: b?.people ?? null }] : []),
        { label: rt.rowPresent, now: a.presentDays, before: b?.presentDays ?? null },
        { label: rt.rowLate, now: a.lateDays, before: b?.lateDays ?? null },
        { label: rt.rowLeave, now: a.leaveDays, before: b?.leaveDays ?? null },
        { label: rt.rowAbsent, now: a.absentDays, before: b?.absentDays ?? null },
      ],
    });
  }
  return out;
}

const ATTENTION_LINK: Partial<Record<Attention['key'], string>> = {
  lapsed: `${paths.adminMembers}?renewal=EXPIRED`,
  attendanceNotFinalized: paths.adminAttendance,
};

function Report({ report }: { report: BranchReport }) {
  const parts = sections(report.current, report.before, report.targets);
  const hidden = Object.values(report.sees).some((v) => !v);
  const asOf = when(report.asOf);
  return (
    <article className="report" aria-labelledby="report-title">
      <header className="report-head">
        <h2 id="report-title">{rt.reportTitle(report.branch.name, longMonth(report.month))}</h2>
        <p className="muted small">{report.complete ? rt.reportDone(asOf) : rt.reportSoFar(asOf)}</p>
      </header>

      <section className="report-attention" aria-labelledby="report-attention">
        <h3 id="report-attention">{rt.attentionTitle}</h3>
        {report.attention.length ? (
          <ul className="attention-list">
            {report.attention.map((a) => {
              const link = ATTENTION_LINK[a.key];
              const text = rt.attention[a.key](a);
              return (
                <li key={a.key}>
                  <Icon name="alert" /> {link ? <Link to={link}>{text}</Link> : <span>{text}</span>}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="all-clear">
            <Icon name="check" /> {rt.attentionNone}
          </p>
        )}
      </section>

      {/* Months side by side don't fold into cards: on a phone the table scrolls sideways in its own box. */}
      <TableWrap cards={false}>
        <table className="table report-table">
          <caption className="sr-only">{rt.reportTitle(report.branch.name, longMonth(report.month))}</caption>
          <thead>
            <tr>
              <th scope="col">{rt.colWhat}</th>
              <th scope="col" className="num">
                {longMonth(report.month)}
              </th>
              <th scope="col" className="num">
                {longMonth(report.previous)}
              </th>
              {report.complete && (
                <th scope="col" className="num">
                  {rt.colChange}
                </th>
              )}
              <th scope="col" className="num">
                {rt.colTarget}
              </th>
            </tr>
          </thead>
          {parts.map((s) => (
            <tbody key={s.title}>
              <tr className="report-section">
                <th scope="colgroup" colSpan={report.complete ? 5 : 4}>
                  {s.title}
                  {s.note && <span className="muted small"> · {s.note}</span>}
                </th>
              </tr>
              {s.rows.map((r) => {
                const show = (v: number | null | undefined) => (v === null || v === undefined ? '—' : r.format ? r.format(v) : String(v));
                return (
                  <tr key={r.label}>
                    <th scope="row">{r.label}</th>
                    <td className="num">{show(r.now)}</td>
                    <td className="num">{show(r.before)}</td>
                    {report.complete && <td className="num">{changeText(r)}</td>}
                    <td className="num">{r.target === undefined || r.target === null ? '' : show(r.target)}</td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </TableWrap>
      {hidden && <p className="muted small">{rt.notShown}</p>}
    </article>
  );
}

function ReportFor({ orgId, branchId, month }: { orgId: string; branchId: string; month: string }) {
  const data = useAsync(() => branchReport(orgId, branchId, month), [orgId, branchId, month]);
  if (data.loading && !data.data) return <SkeletonRows rows={8} />;
  if (data.error || !data.data) return <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />;
  return <Report report={data.data} />;
}

export function BranchReportPage() {
  const { org, branch } = useWorkspace();
  const thisMonth = monthIST();
  const [month, setMonth] = useState(thisMonth);
  if (!org) return <NoOrgState />;
  const print = () => {
    // The file a PDF is saved as takes the page's title: name it after the report while printing.
    const title = document.title;
    if (branch) document.title = rt.reportTitle(branch.name, longMonth(month));
    window.print();
    document.title = title;
  };
  return (
    <>
      <header className="page-header no-print">
        <h1>{rt.navReport}</h1>
        <p className="muted">{rt.reportIntro}</p>
      </header>
      <div className="report-controls no-print">
        <SelectField label={rt.reportFor} value={month} onChange={setMonth} options={monthChoices(thisMonth).map((m) => ({ value: m, label: longMonth(m) }))} />
        <button type="button" className="btn btn-outlined" onClick={print} disabled={!branch}>
          <Icon name="print" /> {rt.print}
        </button>
      </div>
      <NeedBranch>{(branchId) => <ReportFor orgId={org.id} branchId={branchId} month={month} />}</NeedBranch>
    </>
  );
}
