import { type ReactNode } from 'react';

import { useAuth } from '../auth/AuthContext';
import { label } from '../data/common';
import { currentTerm, type Membership } from '../data/me';
import { Dialog, useAction } from '../shared/Dialog';
import { day, relativeDays } from '../shared/format';
import { t } from '../strings';
import { mt } from '../strings/member';
import { Badge, EmptyState, ErrorState, SkeletonRows } from '../shared/ui';
import { JoinMembership } from './JoinMembership';
import { useMemberData } from './memberData';

// Building blocks shared by the member pages: the page frame, the member switcher,
// the plan badge and the loan list. Data comes from MemberDataProvider (me-overview).
export const days = (iso: string | null) => (iso ? Math.round((Date.parse(iso) - Date.now()) / 86_400_000) : null);

export function Page({ title, children, lead }: { title: string; children: ReactNode; lead?: ReactNode }) {
  return (
    <>
      <header className="page-header">
        <h1>{title}</h1>
        {lead}
      </header>
      {children}
    </>
  );
}

/** Shows the page body once memberships are loaded; explains what to do when none is linked. */
export function WithMembership({ children }: { children: (m: Membership) => ReactNode }) {
  const { overview, current } = useMemberData();
  const { user } = useAuth();
  if (overview.loading && !overview.data) return <SkeletonRows rows={4} />;
  if (overview.error) return <ErrorState message={overview.error} onRetry={overview.reload} />;
  if (!current) {
    const email = overview.data?.email ?? user?.email ?? '';
    // Signed in with a verified email but not a member yet: join a branch here.
    if (overview.data?.emailVerified) return <JoinMembership />;
    return (
      <EmptyState
        icon="card"
        title={t.noMembershipTitle}
        message={overview.data && !overview.data.emailVerified ? t.meVerifyEmail(email) : t.meNotLinked(email)}
      />
    );
  }
  return (
    <>
      <MemberSwitcher />
      {children(current)}
    </>
  );
}

/** A guardian switches between their own membership and their children's. */
export function MemberSwitcher() {
  const { overview, current, select } = useMemberData();
  const list = overview.data?.memberships ?? [];
  if (list.length < 2 || !current) return null;
  return (
    <div className="member-switch" role="group" aria-label={t.meViewing}>
      {list.map((m) => (
        <button key={m.memberId} type="button" className="chip" aria-pressed={m.memberId === current.memberId} onClick={() => select(m.memberId)}>
          {m.member.fullName.split(' ')[0]}
          {!m.self && <span className="muted small"> · {m.member.guardian?.relationship ? t.meChild : t.meFamily}</span>}
        </button>
      ))}
    </div>
  );
}

export function PlanBadge({ m }: { m: Membership }) {
  const term = currentTerm(m);
  const left = days(m.member.renewalDueAt);
  if (!term) return <Badge tone="muted">{t.meNoPlan}</Badge>;
  if (left !== null && left <= 15) return <Badge tone="warn">{t.meRenewSoon(relativeDays(m.member.renewalDueAt))}</Badge>;
  return <Badge tone="ok">{t.meActive}</Badge>;
}

export function LoanList({ loans }: { loans: Membership['loans'] }) {
  return (
    <ul className="plain-list">
      {loans.map((l) => (
        <li key={l.id}>
          <span>
            <strong>{l.bookTitle}</strong> <span className="muted small mono">{l.copyCode}</span>
          </span>
          <span className="muted small">
            {l.status === 'ACTIVE' ? t.meSince(day(l.issuedAt)) : l.status === 'RETURNED' ? t.meReturned(day(l.issuedAt), day(l.returnedAt)) : label(l.status)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Where the member stands on reservations, as the server judges it (functions/src/circulation/reservations.ts):
 * books waiting for them and copies held count against their plan's books-at-a-time; reserving needs an active
 * membership and a plan in force. `blocked` is why a new reservation would be refused (null: it wouldn't).
 */
export function reservationAllowance(m: Membership) {
  const term = currentTerm(m);
  const used = m.member.waitingCount + m.member.allocatedCount;
  const max = term?.planSnapshot.maxSimultaneousBooks ?? 0;
  const blocked =
    m.member.status === 'SUSPENDED'
      ? mt.reserveSuspended
      : m.member.status !== 'ACTIVE'
        ? mt.reserveClosed
        : !term
          ? mt.reserveNoPlan
          : used >= max
            ? mt.reserveLimitReached(max)
            : null;
  return { used, max, hasPlan: !!term, blocked };
}

/** Whether reserving is On at the member's home branch (Master control → Modules); hidden in the member app when not. */
export const reservationsOn = (m: Membership) => m.branch.modules?.reservations !== false;

/** "Reservations: 2 of 4", and why no more can be placed when that's the case. */
export function ReservationCount({ m, explain = true }: { m: Membership; explain?: boolean }) {
  const a = reservationAllowance(m);
  return (
    <div className="reservation-count">
      {a.hasPlan && <p className="small">{mt.reservationsCount(a.used, a.max)}</p>}
      {explain && a.blocked && (
        <p className="notice notice-warn small" role="status">
          {a.blocked}
        </p>
      )}
    </div>
  );
}

/**
 * Asks before something that can't be undone (cancelling a reservation or a delivery). The dialog stays open while
 * the action runs and shows the server's message if it fails.
 */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}) {
  const action = useAction();
  const confirmed = async () => {
    if (await action.run(onConfirm)) onClose();
  };
  return (
    <Dialog title={title} onClose={() => !action.busy && onClose()} narrow>
      <p>{body}</p>
      {action.error && (
        <p className="form-error" role="alert">
          {action.error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-text" onClick={onClose} disabled={action.busy} data-autofocus>
          {mt.keepIt}
        </button>
        <button type="button" className="btn btn-danger" onClick={() => void confirmed()} disabled={action.busy}>
          {action.busy ? t.saving : confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
