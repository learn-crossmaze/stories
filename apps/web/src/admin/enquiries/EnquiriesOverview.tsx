// Members → Enquiries overview (docs/ENQUIRIES.md §8): how the enquiries that came in over the last months turned
// out, per source and per member of staff, for one branch or every branch. Server: `enquiries-overview`.
import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { enquiriesOverview, type Overview } from '../../data/enquiries';
import { choiceWords } from '../../data/control';
import { inUse, moduleStateAt } from '../../data/modules';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { eq } from '../../strings/enquiries';
import { SelectField } from '../components/Dialog';
import { Stat } from '../components/kit';
import { useControl } from '../useControl';
import { useWorkspace } from '../Workspace';
import './enquiries.css';

const PERIODS: Overview['months'][] = [1, 3, 6, 12];

function Figures({ data }: { data: Overview }) {
  const { sources: list } = useControl();
  const sources = data.bySource.filter((s) => s.created > 0 || s.joined > 0 || s.lost > 0);
  if (!data.total.created && !sources.length) return <EmptyState icon="insights" title={eq.noFigures} message={eq.overviewIntro} />;
  return (
    <>
      <div className="enq-figures">
        <Stat label={eq.statCame} value={data.total.created} />
        <Stat label={eq.statJoined} value={data.total.joined} />
        <Stat label={eq.statLost} value={data.total.lost} />
        <Stat label={eq.statOpen} value={data.total.open} />
        <Stat label={eq.statRate} value={eq.rate(data.total.rate)} />
      </div>
      <section aria-labelledby="enq-by-source">
        <h2 id="enq-by-source">{eq.bySource}</h2>
        <TableWrap label={eq.bySource}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{eq.colSource}</th>
                <th scope="col" className="num">
                  {eq.colCame}
                </th>
                <th scope="col" className="num">
                  {eq.colJoined}
                </th>
                <th scope="col" className="num">
                  {eq.colLost}
                </th>
                <th scope="col" className="num">
                  {eq.colOpen}
                </th>
                <th scope="col" className="num">
                  {eq.colRate}
                </th>
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => (
                <tr key={s.source}>
                  <th scope="row">{choiceWords(eq.source, list, s.source)}</th>
                  <td className="num">{s.created}</td>
                  <td className="num">{s.joined}</td>
                  <td className="num">{s.lost}</td>
                  <td className="num">{s.open}</td>
                  <td className="num">{eq.rate(s.rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </section>
      {data.byOwner.length > 0 && (
        <section aria-labelledby="enq-by-owner">
          <h2 id="enq-by-owner">{eq.byOwner}</h2>
          <TableWrap label={eq.byOwner}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{eq.colOwner}</th>
                  <th scope="col" className="num">
                    {eq.colAssigned}
                  </th>
                  <th scope="col" className="num">
                    {eq.colJoined}
                  </th>
                  <th scope="col" className="num">
                    {eq.colLost}
                  </th>
                  <th scope="col" className="num">
                    {eq.colRate}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.byOwner.map((o) => (
                  <tr key={o.uid}>
                    <th scope="row">{o.name}</th>
                    <td className="num">{o.assigned}</td>
                    <td className="num">{o.joined}</td>
                    <td className="num">{o.lost}</td>
                    <td className="num">{eq.rate(o.rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </section>
      )}
    </>
  );
}

export function EnquiriesOverviewPage() {
  const { org, branch, myBranches, modules } = useWorkspace();
  const { claims } = useAuth();
  const [months, setMonths] = useState<Overview['months']>(3);
  // Every branch together needs access to all of them; otherwise one of the person's branches.
  const allowedAll = !!org && can(claims, 'enquiries.view', org.id) && branchScope(claims, org.id) === 'ALL';
  const [scope, setScope] = useState<string>(() => (allowedAll ? '' : (branch?.id ?? '')));
  const data = useAsync(() => (org && (scope || allowedAll) ? enquiriesOverview(org.id, scope || null, months) : Promise.resolve(null)), [org?.id, scope, months, allowedAll]);
  if (!org) return <NoOrgState />;
  const branches = myBranches.filter((b) => can(claims, 'enquiries.view', org.id, b.id) && inUse(moduleStateAt(modules, 'enquiries', b.id)));
  return (
    <>
      <header className="page-header">
        <PageTitle>{eq.navOverview}</PageTitle>
        <p className="muted">{eq.overviewIntro}</p>
      </header>
      <div className="toolbar">
        <SelectField
          label={eq.scope}
          value={scope}
          onChange={setScope}
          options={[...(allowedAll ? [{ value: '', label: eq.allBranches }] : []), ...branches.map((b) => ({ value: b.id, label: b.name }))]}
        />
        <SelectField label={eq.period} value={String(months)} onChange={(v) => setMonths(Number(v) as Overview['months'])} options={PERIODS.map((m) => ({ value: String(m), label: eq.months[m] }))} />
      </div>
      {data.loading && !data.data ? <SkeletonRows /> : data.error && !data.data ? <ErrorState message={data.error} onRetry={data.reload} /> : data.data ? <Figures data={data.data} /> : null}
    </>
  );
}
