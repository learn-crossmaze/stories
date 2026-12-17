import { useState } from 'react';
import { Link } from 'react-router';

import { label } from '../data/common';
import { cancelMyReservation, type Membership, type MyReservation } from '../data/me';
import { day, when } from '../shared/format';
import { paths } from '../paths';
import { t } from '../strings';
import { mt } from '../strings/member';
import { useMemberData } from './memberData';
import { ConfirmDialog, Page, ReservationCount, reservationsOn, WithMembership, LoanList } from './common';
import { HomeDelivery } from './HomeDelivery';

// Books on loan, reservations and reading history.
export function MyBooksPage() {
  return (
    <Page title={t.navMyBooks}>
      <WithMembership>{(m) => <MyBooksBody m={m} />}</WithMembership>
    </Page>
  );
}

function MyBooksBody({ m }: { m: Membership }) {
  const { overview } = useMemberData();
  // The reservation the member asked to cancel: they confirm first (it can't be undone, and the queue place is lost).
  const [cancelling, setCancelling] = useState<MyReservation | null>(null);
  const borrowed = m.loans.filter((l) => l.status === 'ACTIVE');
  const past = m.loans.filter((l) => l.status !== 'ACTIVE');
  const open = m.reservations.filter((r) => r.status === 'WAITING' || r.status === 'ALLOCATED');
  const closed = m.reservations.filter((r) => r.status !== 'WAITING' && r.status !== 'ALLOCATED');
  return (
    <>
      <section className="section">
        <h2>{t.meBorrowedNow}</h2>
        {borrowed.length ? <LoanList loans={borrowed} /> : <p className="muted">{t.meNothingBorrowed}</p>}
      </section>
      {/* Reservations switched off at the home branch (Master control → Modules): the section is left out. */}
      {reservationsOn(m) && (
        <section className="section">
          <h2>{t.meReservations}</h2>
          <ReservationCount m={m} explain={false} />
          {!open.length ? (
            <p className="muted">
              {t.meNoReservations} <Link to={paths.explore}>{t.meFindBooks}</Link>
            </p>
          ) : (
            <ul className="plain-list">
              {open.map((r) => (
                <li key={r.id}>
                  <span>
                    <strong>{r.bookTitle}</strong>
                    <br />
                    <span className={r.status === 'ALLOCATED' ? 'ok small' : 'muted small'}>
                      {r.status === 'ALLOCATED' ? t.meHeldUntil(r.holdUntil ? when(r.holdUntil) : '') : t.meWaitingSince(day(r.queuedAt))}
                    </span>
                  </span>
                  <button type="button" className="btn btn-text" aria-label={`${t.cancel}: ${r.bookTitle}`} onClick={() => setCancelling(r)}>
                    {t.cancel}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {cancelling && (
            <ConfirmDialog
              title={mt.cancelReservationTitle}
              body={mt.cancelReservationBody(cancelling.bookTitle)}
              confirmLabel={mt.cancelReservationYes}
              onConfirm={async () => {
                await cancelMyReservation(m, cancelling.id);
                overview.reload();
              }}
              onClose={() => setCancelling(null)}
            />
          )}
        </section>
      )}
      <HomeDelivery m={m} />
      <section className="section">
        <h2>{t.meHistory}</h2>
        {!past.length && !closed.length ? (
          <p className="muted">{t.meNoHistory}</p>
        ) : (
          <>
            {!!past.length && <LoanList loans={past} />}
            {!!closed.length && (
              <ul className="plain-list">
                {closed.map((r) => (
                  <li key={r.id}>
                    <span>{r.bookTitle}</span>
                    <span className="muted small">{t.meReservationClosed(label(r.status === 'FULFILLED' ? 'COLLECTED' : r.status), day(r.queuedAt))}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
    </>
  );
}
