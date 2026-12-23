import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { brandingOf } from '../../data/org';
import { type BirthdayPerson, type BirthdayRange, BIRTHDAY_LIMIT, daysTo, indexRecords, memberBirthdays, staffBirthdays } from '../../data/records';
import { firstName } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { PhoneLink } from '../../shared/PhoneLink';
import { useAsync } from '../../shared/useAsync';
import { EmptyState, ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { paths } from '../../paths';
import { rc } from '../../strings/records';
import { NeedBranch } from '../components/kit';
import { useWorkspace } from '../Workspace';

const RANGES: BirthdayRange[] = ['today', 'week', 'month'];
const dayMonth = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', timeZone: 'UTC' });
/** "18 December" for '12-18' (any leap year will do: the year is never shown). */
const shown = (md: string) => dayMonth.format(new Date(`2024-${md}T00:00:00Z`));

/**
 * Asks the server once per branch to fill in the birthday and missing-details fields of records made before they
 * existed (functions/src/records/details.ts; `indexRecords` asks once a session); `onChanged` runs when it did, so the
 * page reads again.
 */
export function useRecordsIndex(orgId: string, branchId: string, who: { members: boolean; staff: boolean }, onChanged: () => void) {
  useEffect(() => {
    if (!who.members && !who.staff) return;
    indexRecords(orgId, branchId, who).then(
      (changed) => changed && onChanged(),
      (e: unknown) => console.warn('records index', e),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, branchId, who.members, who.staff]);
}

function When({ md }: { md: string }) {
  const n = daysTo(md);
  return (
    <>
      <span className="nowrap">{shown(md)}</span>
      <div className="muted small">{n === 0 ? rc.birthdayToday : n > 31 ? rc.birthdayPast : rc.birthdayInDays(n)}</div>
    </>
  );
}

function People({ title, people, from, loading, error, retry }: { title: string; people: BirthdayPerson[] | null; from: string; loading: boolean; error: string | null; retry: () => void }) {
  return (
    <section className="section" aria-label={title}>
      <h2>{title}</h2>
      {error && !people ? (
        <ErrorState message={error} onRetry={retry} />
      ) : loading && !people ? (
        <SkeletonRows rows={3} />
      ) : !people?.length ? (
        <p className="muted">{rc.birthdayNone}</p>
      ) : (
        <>
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{rc.birthdayPerson}</th>
                  <th scope="col">{rc.birthdayWhen}</th>
                  <th scope="col">{rc.birthdayContact}</th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => {
                  const phone = p.guardian ? p.guardian.phone : p.phone;
                  return (
                    <tr key={p.id}>
                      <td>
                        <Link to={p.kind === 'member' ? paths.adminMember(p.id) : paths.adminEmployee(p.id)}>{p.fullName}</Link>
                        <div className="muted small">
                          <span className="mono">{p.code}</span>
                          {p.designation && ` · ${p.designation}`}
                          {p.guardian && ` · ${rc.birthdayChild(p.guardian.name)}`}
                        </div>
                      </td>
                      <td>
                        <When md={p.birthMD} />
                      </td>
                      <td className="nowrap">
                        <PhoneLink
                          number={phone}
                          name={p.guardian ? p.guardian.name : p.fullName}
                          message={rc.birthdayWish(firstName(p.fullName), from)}
                          empty={<span className="muted">{rc.birthdayNoPhone}</span>}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
          {people.length >= BIRTHDAY_LIMIT && <p className="muted small">{rc.birthdayCapped(BIRTHDAY_LIMIT)}</p>}
        </>
      )}
    </section>
  );
}

function BranchBirthdays({ orgId, branchId }: { orgId: string; branchId: string }) {
  const { claims } = useAuth();
  const { org, branchName } = useWorkspace();
  // The greeting is signed with the organization's own name, as its ID cards are.
  const from = brandingOf(org).shortName || org?.name || '';
  const who = { members: can(claims, 'members.view', orgId, branchId), staff: can(claims, 'employees.view', orgId, branchId) };
  const [range, setRange] = useState<BirthdayRange>('today');
  const [attempt, setAttempt] = useState(0);
  useRecordsIndex(orgId, branchId, who, () => setAttempt((n) => n + 1));
  const sort = (list: BirthdayPerson[]) => [...list].sort((a, b) => daysTo(a.birthMD) - daysTo(b.birthMD) || a.fullName.localeCompare(b.fullName));
  const members = useAsync(async () => (who.members ? sort(await memberBirthdays(orgId, branchId, range)) : null), [orgId, branchId, range, who.members, attempt]);
  const staff = useAsync(async () => (who.staff ? sort(await staffBirthdays(orgId, branchId, range)) : null), [orgId, branchId, range, who.staff, attempt]);
  return (
    <>
      <p className="muted">{rc.birthdaysLede(branchName(branchId))}</p>
      <div className="filter-chips" role="group" aria-label={rc.birthdayWhen}>
        {RANGES.map((r) => (
          <button key={r} type="button" className="chip" aria-pressed={range === r} onClick={() => setRange(r)}>
            {rc.birthdayRanges[r]}
          </button>
        ))}
      </div>
      {who.members && <People title={rc.birthdayMembers} people={members.data ?? null} from={from} loading={members.loading} error={members.error} retry={members.reload} />}
      {who.staff && <People title={rc.birthdayStaff} people={staff.data ?? null} from={from} loading={staff.loading} error={staff.error} retry={staff.reload} />}
      {!who.members && !who.staff && <EmptyState icon="person" title={rc.birthdayNone} message="" />}
      <p className="muted small">{rc.birthdaysWishesNote}</p>
    </>
  );
}

export function BirthdaysPage() {
  const { org } = useWorkspace();
  return (
    <>
      <header className="page-header">
        <PageTitle>{rc.birthdaysTitle}</PageTitle>
      </header>
      <NeedBranch>{(branchId) => org && <BranchBirthdays orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}
