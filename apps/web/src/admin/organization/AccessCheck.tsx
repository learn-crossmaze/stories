import { useState } from 'react';

import { type Org } from '../../data/org';
import { listRoles } from '../../data/roles';
import { type AccessGiven, type AccessRow, accessCheck, applyFix } from '../../data/users';
import { ROLES } from '../../generated/rbac';
import { ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { ux } from '../../strings/users';
import { ConfirmWithReason } from '../components/Dialog';
import { useWorkspace } from '../Workspace';

/**
 * Organisation → Users → Access check (LITMUS's, D96): run on request, as it reads every employee and sign-in. Lists
 * people whose access doesn't match their job title's default access (HR settings → Job titles), and leavers who can
 * still sign in, each with a one-click fix that calls the same action as doing it by hand, with a reason.
 */
export function AccessCheck({ org, onFixed }: { org: Org; onFixed: (message: string) => void }) {
  const { branchName } = useWorkspace();
  const [asked, setAsked] = useState(0);
  const check = useAsync(() => (asked ? accessCheck(org.id) : Promise.resolve(null)), [org.id, asked]);
  // The names of the organisation's own roles, for "Has now" and "Job title gives".
  const own = useAsync(() => (asked ? listRoles(org.id).then((r) => new Map(r.custom.map((c) => [c.id, c.name]))) : Promise.resolve(new Map<string, string>())), [org.id, asked]);
  const [fixing, setFixing] = useState<AccessRow | null>(null);

  const describe = (a: AccessGiven | null) => {
    if (!a) return ux.nothing;
    const names = [...a.roles.map((r) => ROLES[r]?.label ?? r), ...a.customRoles.map((r) => own.data?.get(r) ?? r)].join(', ') || ux.nothing;
    return `${names} · ${a.branchIds.includes('*') ? ux.allBranches : a.branchIds.map(branchName).join(', ')}`;
  };

  return (
    <section aria-labelledby="access-check">
      <div className="page-header-row">
        <h2 id="access-check">{ux.checkTitle}</h2>
        <button type="button" className="btn btn-outlined" onClick={() => setAsked((n) => n + 1)} disabled={check.loading}>
          {asked ? ux.checkAgain : ux.checkRun}
        </button>
      </div>
      <p className="muted">{ux.checkIntro}</p>
      {!asked ? null : check.loading ? (
        <SkeletonRows rows={2} />
      ) : check.error || !check.data ? (
        <ErrorState message={check.error ?? ''} onRetry={check.reload} />
      ) : !check.data.rows.length ? (
        <p role="status">{ux.checkClean}</p>
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ux.colPerson}</th>
                <th scope="col">{ux.colTitle}</th>
                <th scope="col">{ux.colIssue}</th>
                <th scope="col">{ux.colHas}</th>
                <th scope="col">{ux.colShould}</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {check.data.rows.map((r) => (
                <tr key={`${r.issue}:${r.employeeId ?? r.uid}`}>
                  <td>
                    <div>{r.name}</div>
                    <div className="muted small">{[r.email, r.branchId && branchName(r.branchId)].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td>{r.designationName ?? ux.nothing}</td>
                  <td>{ux.issues[r.issue]}</td>
                  <td>{describe(r.current)}</td>
                  <td>{describe(r.expected)}</td>
                  <td className="cell-actions">
                    {r.fix && (
                      <button type="button" className="btn btn-text" onClick={() => setFixing(r)} aria-label={ux.fixFor(r.name)}>
                        {ux.fix}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {fixing?.fix && (
        <ConfirmWithReason
          title={ux.fixTitle(fixing.name)}
          body={ux.fixBody[fixing.issue] ?? ''}
          confirmLabel={ux.fix}
          onClose={() => setFixing(null)}
          onConfirm={async (reason) => {
            await applyFix(org.id, fixing.fix!, reason);
            const name = fixing.name;
            setFixing(null);
            onFixed(ux.fixed(name));
            check.reload();
          }}
        />
      )}
    </section>
  );
}
