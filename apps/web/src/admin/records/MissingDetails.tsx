import { useId, useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import {
  type EmployeeDetail,
  employeeMissingCounts,
  employeeNeeds,
  employeesMissing,
  LIST_LIMIT,
  MEMBER_DETAILS,
  type MemberDetail,
  memberMissingCounts,
  memberNeeds,
  membersMissing,
  saveMemberNeeds,
} from '../../data/records';
import { PageTitle } from '../../shared/pageTitle';
import { useAsync } from '../../shared/useAsync';
import { EmptyState, ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { paths } from '../../paths';
import { rc } from '../../strings/records';
import { Dialog, DialogActions, FormError, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice, TabPanel, Tabs } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { useRecordsIndex } from './Birthdays';

type Kind = 'members' | 'employees';

/** Which member details the organization needs (Master control people: `config.manage`). */
function NeedsDialog({ orgId, needs, onClose, onSaved }: { orgId: string; needs: MemberDetail[]; onClose: () => void; onSaved: () => void }) {
  const [chosen, setChosen] = useState<Set<MemberDetail>>(() => new Set(needs));
  const { busy, error, submit } = useSubmit(async () => {
    await saveMemberNeeds(
      orgId,
      MEMBER_DETAILS.filter((d) => chosen.has(d)),
    );
    onSaved();
    onClose();
  });
  return (
    <Dialog title={rc.needsTitle} onClose={onClose} busy={busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset className="choices">
          <legend className="muted">{rc.needsHint}</legend>
          {MEMBER_DETAILS.map((d) => (
            <label key={d} className="check">
              <input
                type="checkbox"
                checked={chosen.has(d)}
                onChange={() =>
                  setChosen((now) => {
                    const next = new Set(now);
                    if (next.has(d)) next.delete(d);
                    else next.add(d);
                    return next;
                  })
                }
              />{' '}
              {rc.memberDetails[d]}
            </label>
          ))}
        </fieldset>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={rc.needsSave} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

function MissingList({ orgId, branchId, kind, attempt }: { orgId: string; branchId: string; kind: Kind; attempt: number }) {
  const { claims } = useAuth();
  const [detail, setDetail] = useState('');
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [changed, setChanged] = useState(0);
  const names = kind === 'members' ? rc.memberDetails : rc.employeeDetails;
  const needs = useAsync(async () => (kind === 'members' ? memberNeeds(orgId) : employeeNeeds(orgId)), [orgId, kind, changed]);
  const n = needs.data ?? null;
  const counts = useAsync(
    async () => (n ? (kind === 'members' ? memberMissingCounts(orgId, branchId, n as MemberDetail[]) : employeeMissingCounts(orgId, branchId, n as EmployeeDetail[])) : null),
    [orgId, branchId, kind, JSON.stringify(n), attempt],
  );
  const chosen = n?.includes(detail as never) ? detail : '';
  const list = useAsync(
    async () =>
      n
        ? kind === 'members'
          ? membersMissing(orgId, branchId, n as MemberDetail[], (chosen || undefined) as MemberDetail | undefined)
          : employeesMissing(orgId, branchId, n as EmployeeDetail[], (chosen || undefined) as EmployeeDetail | undefined)
        : null,
    [orgId, branchId, kind, JSON.stringify(n), chosen, attempt],
  );
  const failed = needs.error ?? list.error;
  const rows = list.data?.rows ?? [];
  const c = counts.data;

  return (
    <>
      {kind === 'members' ? (
        can(claims, 'config.manage', orgId) && (
          <div className="toolbar">
            <button type="button" className="btn btn-outlined" onClick={() => setEditing(true)}>
              {rc.needsButton}
            </button>
          </div>
        )
      ) : (
        <p className="muted small">{rc.employeeNeedsNote}</p>
      )}
      {saved && <Notice tone="ok">{rc.needsSaved}</Notice>}
      {n && n.length > 0 && (
        <div className="filter-chips" role="group" aria-label={rc.missingFilter}>
          <button type="button" className="chip" aria-pressed={!chosen} onClick={() => setDetail('')}>
            {rc.missingAny}
            {c && <span className="chip-count">{c.any}</span>}
          </button>
          {n.map((d) => (
            <button key={d} type="button" className="chip" aria-pressed={chosen === d} onClick={() => setDetail(d)}>
              {names[d]}
              {c && <span className="chip-count">{c.each[d] ?? 0}</span>}
            </button>
          ))}
        </div>
      )}
      {failed && !list.data ? (
        <ErrorState
          message={failed}
          onRetry={() => {
            needs.reload();
            list.reload();
          }}
        />
      ) : (needs.loading || list.loading) && !list.data ? (
        <SkeletonRows rows={4} />
      ) : n && !n.length ? (
        <EmptyState icon="check" title={rc.missingNoNeeds} message="" />
      ) : !rows.length ? (
        <EmptyState icon="check" title={rc.missingNone} message="" />
      ) : (
        <>
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{kind === 'members' ? rc.missingMembers : rc.missingEmployees}</th>
                  <th scope="col">{rc.missingColumn}</th>
                  <th scope="col">
                    <span className="sr-only">{rc.missingFixShort}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const to = kind === 'members' ? paths.adminMember(r.id) : paths.adminEmployee(r.id);
                  return (
                    <tr key={r.id}>
                      <td>
                        <Link to={to}>{r.fullName}</Link>
                        <div className="muted small">
                          <span className="mono">{r.code}</span>
                          {r.isMinor && ` · ${rc.missingChild}`}
                        </div>
                      </td>
                      <td>{r.missing.map((m) => names[m] ?? m).join(', ')}</td>
                      <td className="nowrap">
                        <Link className="btn btn-text" to={to} aria-label={rc.missingFix(r.fullName)}>
                          {rc.missingFixShort}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
          {list.data?.more && <p className="muted small">{rc.missingMore(LIST_LIMIT)}</p>}
        </>
      )}
      {editing && kind === 'members' && (
        <NeedsDialog
          orgId={orgId}
          needs={(n ?? []) as MemberDetail[]}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setSaved(true);
            setChanged((x) => x + 1);
          }}
        />
      )}
    </>
  );
}

function BranchMissing({ orgId, branchId }: { orgId: string; branchId: string }) {
  const { claims } = useAuth();
  const { branchName } = useWorkspace();
  const who = { members: can(claims, 'members.view', orgId, branchId), staff: can(claims, 'employees.view', orgId, branchId) };
  const [attempt, setAttempt] = useState(0);
  useRecordsIndex(orgId, branchId, who, () => setAttempt((x) => x + 1));
  const kinds: { value: Kind; label: string }[] = [
    ...(who.members ? [{ value: 'members' as const, label: rc.missingMembers }] : []),
    ...(who.staff ? [{ value: 'employees' as const, label: rc.missingEmployees }] : []),
  ];
  const [tab, setTab] = useState<Kind>(kinds[0]?.value ?? 'members');
  const idBase = useId();
  if (!kinds.length) return <EmptyState icon="person" title={rc.missingNone} message="" />;
  return (
    <>
      <p className="muted">{rc.missingLede(branchName(branchId))}</p>
      {kinds.length > 1 ? (
        <>
          <Tabs idBase={idBase} tabs={kinds} value={tab} onChange={(v) => setTab(v)} label={rc.missingTitle} />
          {kinds.map((k) => (
            <TabPanel key={k.value} idBase={idBase} value={k.value} hidden={tab !== k.value}>
              {tab === k.value && <MissingList orgId={orgId} branchId={branchId} kind={k.value} attempt={attempt} />}
            </TabPanel>
          ))}
        </>
      ) : (
        <MissingList orgId={orgId} branchId={branchId} kind={kinds[0].value} attempt={attempt} />
      )}
    </>
  );
}

export function MissingDetailsPage() {
  const { org } = useWorkspace();
  return (
    <>
      <header className="page-header">
        <PageTitle>{rc.missingTitle}</PageTitle>
      </header>
      <NeedBranch>{(branchId) => org && <BranchMissing orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}
