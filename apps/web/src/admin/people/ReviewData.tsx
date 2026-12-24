// People → Review data (docs/HRMS.md §19; D147): every branch's staff in one table, with the emails and mobiles that
// look shared (the same on two records) or made up (test@…, 9999999999), corrected in place through the same action
// as Edit details (employees-update), so history and the audit log record each change as they would there.
import { useMemo, useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope } from '../../auth/claims';
import { command } from '../../data/api';
import { type Employee, listEmployees } from '../../data/hr';
import { contactFlags, flagged, type ContactFlags } from '../../data/reviewData';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { jn } from '../../strings/joining';
import { FormError, useAction } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

function Flags({ f }: { f: ContactFlags | undefined }) {
  if (!f) return null;
  return (
    <span className="chip-list">
      {f.sharedEmail > 0 && <Badge tone="warn">{jn.flagSharedEmail(f.sharedEmail)}</Badge>}
      {f.placeholderEmail && <Badge tone="warn">{`${jn.colEmail}: ${jn.flagPlaceholderEmail}`}</Badge>}
      {f.sharedPhone > 0 && <Badge tone="warn">{jn.flagSharedPhone(f.sharedPhone)}</Badge>}
      {f.placeholderPhone && <Badge tone="warn">{`${jn.colPhone}: ${jn.flagPlaceholderPhone}`}</Badge>}
    </span>
  );
}

/** One row's correction: the record's other details go back as they are, so only the email and mobile change. */
function EditRow({ orgId, p, onDone, onCancel }: { orgId: string; p: Employee; onDone: () => void; onCancel: () => void }) {
  const [email, setEmail] = useState(p.email ?? '');
  const [phone, setPhone] = useState(p.phone ?? '');
  const act = useAction();
  const linked = !!p.uid;
  const save = () =>
    act.run(async () => {
      await command('employees-update', {
        orgId,
        employeeId: p.id,
        fullName: p.fullName,
        email: linked ? '' : email.trim(),
        phone: phone.trim(),
        branchId: p.branchId ?? null,
        departmentId: p.departmentId ?? null,
        designationId: p.designationId ?? null,
        managerId: p.managerId ?? null,
        employmentType: p.employmentType,
        joiningDate: p.joiningDate ?? null,
        note: jn.reviewDataTitle,
      });
      onDone();
    });
  return (
    <>
      <td data-label={jn.colEmail}>
        {linked ? (
          <span title={jn.linkedEmail}>{p.email}</span>
        ) : (
          <input className="input" type="email" aria-label={`${jn.colEmail}, ${p.fullName}`} value={email} onChange={(e) => setEmail(e.target.value)} />
        )}
      </td>
      <td data-label={jn.colPhone}>
        <input className="input" type="tel" aria-label={`${jn.colPhone}, ${p.fullName}`} value={phone} onChange={(e) => setPhone(e.target.value)} />
        <FormError error={act.error} />
      </td>
      <td />
      <td className="cell-actions">
        <button type="button" className="btn btn-filled" disabled={act.busy} onClick={() => void save()} aria-label={jn.save(p.fullName)}>
          {act.busy ? t.saving : t.save}
        </button>
        <button type="button" className="btn btn-text" disabled={act.busy} onClick={onCancel}>
          {jn.cancel}
        </button>
      </td>
    </>
  );
}

export function ReviewDataPage() {
  const { claims } = useAuth();
  const { org, branchName } = useWorkspace();
  const orgId = org?.id ?? '';
  const all = !!org && branchScope(claims, org.id) === 'ALL';
  const list = useAsync(() => (all ? listEmployees(orgId, 'ALL') : Promise.resolve([] as Employee[])), [orgId, all]);
  const [onlyFlagged, setOnlyFlagged] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Offboarded records are kept as they were (the server refuses to change them), so they are left out.
  const people = useMemo(() => (list.data ?? []).filter((p) => p.status !== 'OFFBOARDED'), [list.data]);
  const flags = useMemo(() => contactFlags(people), [people]);
  const count = people.filter((p) => flagged(flags.get(p.id))).length;
  const shown = onlyFlagged ? people.filter((p) => flagged(flags.get(p.id)) || p.id === editing) : people;
  // Rows that share an address sit together, so the two records are compared side by side.
  const sorted = [...shown].sort((a, b) => (a.email ?? '').toLowerCase().localeCompare((b.email ?? '').toLowerCase()) || a.fullName.localeCompare(b.fullName));

  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{jn.reviewDataTitle}</PageTitle>
        <p className="muted">{jn.reviewDataIntro}</p>
      </header>
      {!all ? (
        <Notice tone="warn">{jn.needAll}</Notice>
      ) : list.loading && !list.data ? (
        <SkeletonRows rows={6} />
      ) : list.error ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : (
        <>
          {notice && <Notice tone="ok">{notice}</Notice>}
          <div className="filters">
            <label className="check">
              <input type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} /> {jn.flagsOnly}
            </label>
            <span className="muted">{jn.flagCount(count)}</span>
          </div>
          {!sorted.length ? (
            <EmptyState icon="check" title={jn.noFlags} message="" />
          ) : (
            <TableWrap>
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{jn.colName}</th>
                    <th scope="col">{jn.colBranch}</th>
                    <th scope="col">{jn.colEmail}</th>
                    <th scope="col">{jn.colPhone}</th>
                    <th scope="col">{jn.colFlags}</th>
                    <th scope="col">
                      <span className="sr-only">{t.edit}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((p) => (
                    <tr key={p.id}>
                      <td data-label={jn.colName}>
                        <Link to={paths.adminEmployee(p.id)}>{p.fullName}</Link>
                        <span className="muted small mono review-cell-flag">{p.code}</span>
                      </td>
                      <td data-label={jn.colBranch}>{p.branchId ? branchName(p.branchId) : ht.headOffice}</td>
                      {editing === p.id ? (
                        <EditRow
                          orgId={orgId}
                          p={p}
                          onCancel={() => setEditing(null)}
                          onDone={() => {
                            setEditing(null);
                            setNotice(jn.saved(p.fullName));
                            list.reload();
                          }}
                        />
                      ) : (
                        <>
                          <td data-label={jn.colEmail}>{p.email ?? <span className="muted">—</span>}</td>
                          <td data-label={jn.colPhone}>{p.phone || <span className="muted">—</span>}</td>
                          <td data-label={jn.colFlags}>
                            <Flags f={flags.get(p.id)} />
                          </td>
                          <td className="cell-actions">
                            <button type="button" className="btn btn-text" onClick={() => setEditing(p.id)} disabled={editing !== null} aria-label={jn.edit(p.fullName)}>
                              {t.edit}
                            </button>
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </>
      )}
    </>
  );
}
