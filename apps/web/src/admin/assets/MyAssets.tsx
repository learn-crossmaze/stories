// The assets a person holds (docs/BRANCH_OPS.md §4): their own, under My profile → My assets; and, on an employee's
// Lifecycle tab while they serve notice or are leaving, the ones to take back before they go (completing the exit is
// refused while any are held). Server: functions/src/assets/register.ts (assets-mine, assets-held).
import { PageTitle } from '../../shared/pageTitle';
import { Link } from 'react-router';

import { assetsHeld, type HeldAsset, myAssets } from '../../data/assets';
import { paths } from '../../paths';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { ar } from '../../strings/assets';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';

function HeldTable({ rows, linked }: { rows: HeldAsset[]; linked: boolean }) {
  return (
    <TableWrap label={ar.heldTitle}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{ar.colTag}</th>
            <th scope="col">{ar.colName}</th>
            <th scope="col">{ar.colCategory}</th>
            <th scope="col">{ar.colSince}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.assetId}>
              <td className="nowrap mono">
                {linked ? (
                  <Link to={paths.opsAsset(a.assetId)} aria-label={ar.open(a.tag)}>
                    {a.tag}
                  </Link>
                ) : (
                  a.tag
                )}
              </td>
              <td>
                {a.name}
                {a.serial && <div className="small muted">{a.serial}</div>}
              </td>
              <td>{ar.category[a.category]}</td>
              <td className="nowrap">{dayWords(a.since)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

/** On an employee's Lifecycle tab: what they still hold, each opening its page for those who see assets there. */
export function AssetsHeldCard({ orgId, employeeId, linked }: { orgId: string; employeeId: string; linked: boolean }) {
  const held = useAsync(() => assetsHeld(orgId, employeeId), [orgId, employeeId]);
  const rows = held.data ?? [];
  return (
    <section className="card" aria-labelledby="assets-held">
      <h2 id="assets-held">{ar.heldTitle}</h2>
      {held.loading && !held.data ? (
        <SkeletonRows rows={2} />
      ) : held.error && !held.data ? (
        <ErrorState message={held.error} onRetry={held.reload} />
      ) : !rows.length ? (
        <p className="muted">{ar.heldNone}</p>
      ) : (
        <>
          <Notice tone="warn">{ar.heldExit(rows.length)}</Notice>
          <HeldTable rows={rows} linked={linked} />
        </>
      )}
    </section>
  );
}

export function MyAssetsPage() {
  const { org } = useWorkspace();
  const mine = useAsync(() => (org ? myAssets(org.id) : Promise.resolve([])), [org?.id]);
  if (!org) return <NoOrgState />;
  const rows = mine.data ?? [];
  return (
    <>
      <header className="page-header">
        <PageTitle>{ar.navMine}</PageTitle>
        <p className="muted">{ar.mineIntro}</p>
      </header>
      {mine.loading && !mine.data ? (
        <SkeletonRows rows={3} />
      ) : mine.error && !mine.data ? (
        <ErrorState message={mine.error} onRetry={mine.reload} />
      ) : !rows.length ? (
        <EmptyState icon="laptop" title={ar.mineEmpty} message={ar.mineEmptyHint} />
      ) : (
        <HeldTable rows={rows} linked={false} />
      )}
    </>
  );
}
