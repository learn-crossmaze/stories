import { useState } from 'react';

import { type CallSpeed, loadSpeed, mostReads, slowest, SPEED_DAYS, type SpeedDays } from '../../data/speed';
import { SelectField } from '../../shared/fields';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { ct } from '../../strings/control';

// Master control → Speed (Super Admins; docs/ARCHITECTURE.md §5, Speed figures): the slowest and the most read-heavy
// work on the live site over the last days, so the slow parts can be found and made faster. Numbers only: nobody's
// calls are listed. Server: functions/src/platform/speed.ts.

/** Rows per table: the top of each list is what is worth looking at. */
const TOP = 15;

const count = new Intl.NumberFormat('en-IN');
const oneDecimal = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
const dateFmt = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' });
/** "18 Dec 2026" for an India date (YYYY-MM-DD), the same in every time zone. */
const dayName = (date: string) => dateFmt.format(new Date(`${date}T00:00:00Z`));

/** An action by its own name (what the code and the logs call it); anything else in words. */
function CallName({ name }: { name: string }) {
  const words = ct.speedNames[name] ?? (name.startsWith('job:') ? ct.speedJob(name.slice(4)) : null);
  return words ? <>{words}</> : <code>{name}</code>;
}

function SlowestTable({ calls, slowMs }: { calls: CallSpeed[]; slowMs: number }) {
  return (
    <TableWrap>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{ct.speedColName}</th>
            <th scope="col" className="num">
              {ct.speedColAvg}
            </th>
            <th scope="col" className="num">
              {ct.speedColMax}
            </th>
            <th scope="col" className="num">
              {ct.speedColCalls}
            </th>
            <th scope="col" className="num">
              {ct.speedColSlow(ct.speedMs(slowMs))}
            </th>
            <th scope="col" className="num">
              {ct.speedColFailed}
            </th>
          </tr>
        </thead>
        <tbody>
          {calls.map((c) => (
            <tr key={c.name}>
              <td>
                <CallName name={c.name} />
              </td>
              <td className="num">{ct.speedMs(c.avgMs)}</td>
              <td className="num">{ct.speedMs(c.maxMs)}</td>
              <td className="num">{count.format(c.calls)}</td>
              <td className="num">{count.format(c.slow)}</td>
              <td className="num">{count.format(c.failed)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function ReadsTable({ calls }: { calls: CallSpeed[] }) {
  return (
    <TableWrap>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{ct.speedColName}</th>
            <th scope="col" className="num">
              {ct.speedColReads}
            </th>
            <th scope="col" className="num">
              {ct.speedColAvgReads}
            </th>
            <th scope="col" className="num">
              {ct.speedColMaxReads}
            </th>
            <th scope="col" className="num">
              {ct.speedColCalls}
            </th>
          </tr>
        </thead>
        <tbody>
          {calls.map((c) => (
            <tr key={c.name}>
              <td>
                <CallName name={c.name} />
              </td>
              <td className="num">{count.format(c.reads)}</td>
              <td className="num">{oneDecimal.format(c.avgReads)}</td>
              <td className="num">{count.format(c.maxReads)}</td>
              <td className="num">{count.format(c.calls)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

export function SpeedPage() {
  const [days, setDays] = useState<SpeedDays>(7);
  const data = useAsync(() => loadSpeed(days), [days]);
  const report = data.data;
  const total = report?.calls.reduce((sum, c) => sum + c.calls, 0) ?? 0;
  return (
    <>
      <header className="page-header">
        <PageTitle>{ct.speedTitle}</PageTitle>
        <p className="muted">{ct.speedIntro}</p>
      </header>
      <div className="toolbar">
        <SelectField<string>
          label={ct.speedPeriod}
          name="days"
          value={String(days)}
          onChange={(v) => setDays(Number(v) as SpeedDays)}
          options={SPEED_DAYS.map((d) => ({ value: String(d), label: ct.speedDays[d] }))}
        />
      </div>
      {data.loading ? (
        <SkeletonRows />
      ) : data.error || !report ? (
        <ErrorState message={data.error ?? ''} onRetry={data.reload} />
      ) : !report.calls.length ? (
        <EmptyState icon="speed" title={ct.speedEmptyTitle} message={ct.speedEmptyMessage} />
      ) : (
        <>
          <p>{ct.speedSummary(count.format(total), dayName(report.from), dayName(report.to))}</p>
          <section className="section" aria-labelledby="speed-slowest">
            <h2 id="speed-slowest">{ct.speedSlowestHeading}</h2>
            <p className="muted">{ct.speedSlowestIntro(ct.speedMs(report.slowMs))}</p>
            <SlowestTable calls={slowest(report.calls, TOP)} slowMs={report.slowMs} />
          </section>
          <section className="section" aria-labelledby="speed-reads">
            <h2 id="speed-reads">{ct.speedReadsHeading}</h2>
            <p className="muted">{ct.speedReadsIntro}</p>
            <ReadsTable calls={mostReads(report.calls, TOP)} />
          </section>
        </>
      )}
    </>
  );
}
