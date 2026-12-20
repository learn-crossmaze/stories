import { useState } from 'react';
import { useSearchParams } from 'react-router';

import { BookCover } from '../shared/BookCover';
import { call } from '../data/api';
import { type Book, searchBooks } from '../data/catalogue';
import { label } from '../data/common';
import { type Membership, reserveBook } from '../data/me';
import { useAction } from '../shared/Dialog';
import { useAsync } from '../shared/useAsync';
import { useDebounced } from '../shared/useDebounced';
import { usePagedQuery } from '../shared/usePagedQuery';
import { t } from '../strings';
import { mt } from '../strings/member';
import { EmptyState, ErrorState, SkeletonRows } from '../shared/ui';
import { useMemberData } from './memberData';
import { Page, ReservationCount, reservationAllowance, reservationsOn, WithMembership } from './common';

// Browse the catalogue and reserve a title at the member's home branch (business rule D11: members reserve and
// borrow at their home branch; other branches' shelves are shown for information).
interface Availability {
  branches: { branchId: string; branchName: string; available: number; total: number }[];
}

export function ExplorePage() {
  return (
    <Page title={t.navExplore}>
      <WithMembership>{(m) => <ExploreBody m={m} />}</WithMembership>
    </Page>
  );
}

function ExploreBody({ m }: { m: Membership }) {
  const { overview } = useMemberData();
  // The website's book quick-view links here with the title filled in (?q=).
  const [params] = useSearchParams();
  const [q, setQ] = useState(() => params.get('q') ?? '');
  const debounced = useDebounced(q);
  const [open, setOpen] = useState<string | null>(null);
  const list = usePagedQuery<Book>((after) => searchBooks(debounced, m.member.audience === 'ADULTS' ? '' : m.member.audience, after, 'ACTIVE'), [debounced, m.member.audience]);
  const books = list.items;
  return (
    <>
      <div className="toolbar">
        <input className="search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.meSearchBooks} aria-label={t.meSearchBooks} />
      </div>
      {m.member.audience !== 'ADULTS' && <p className="muted small">{t.meShowingFor(label(m.member.audience))}</p>}
      {reservationsOn(m) && <ReservationCount m={m} />}
      {list.error && !books.length ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : list.loading && !books.length && !list.hasMore ? (
        <SkeletonRows rows={5} />
      ) : !books.length && list.hasMore ? (
        // A search of several words stops after a few pages: none matched so far, and there are more to read.
        <>
          <EmptyState icon="book" title={t.searchNoneYet} message={t.searchNoneYetHint} />
          <button type="button" className="btn btn-outlined load-more" disabled={list.loading} onClick={list.loadMore}>
            {list.loading ? t.loading : t.keepLooking}
          </button>
        </>
      ) : !books.length ? (
        <EmptyState icon="book" title={t.meNoBooksFound} message="" />
      ) : (
        <>
          <ul className="book-list">
            {books.map((b) => (
              <li key={b.id}>
                <button type="button" className="book-row book-row-button" aria-expanded={open === b.id} onClick={() => setOpen(open === b.id ? null : b.id)}>
                  <BookCover title={b.title} seed={b.id} url={b.coverUrl} size="sm" />
                  <span className="book-main">
                    <span className="book-title">{b.title}</span>
                    <span className="muted small">{b.authorNames.join(', ')}</span>
                  </span>
                  <span className="book-meta small">{b.genres.map(label).join(', ')}</span>
                </button>
                {open === b.id && <BookPanel m={m} book={b} onReserved={overview.reload} />}
              </li>
            ))}
          </ul>
          {list.error && (
            <p className="form-error" role="alert">
              {list.error}
            </p>
          )}
          {list.hasMore && (
            <button type="button" className="btn btn-outlined load-more" disabled={list.loading} onClick={list.loadMore}>
              {list.loading ? t.loading : t.loadMore}
            </button>
          )}
        </>
      )}
    </>
  );
}

/**
 * Synopsis, where copies are, and Reserve (or Join the queue) at the member's home branch. Other branches are
 * information only: the server refuses a reservation anywhere else, and its message is shown if it does.
 */
function BookPanel({ m, book, onReserved }: { m: Membership; book: Book; onReserved: () => void }) {
  const avail = useAsync(() => call<Availability>('copies-availability', { orgId: m.orgId, bookId: book.id }), [m.orgId, book.id]);
  const action = useAction();
  const [reserved, setReserved] = useState<string | null>(null);
  const already = m.reservations.some((r) => r.bookId === book.id && (r.status === 'WAITING' || r.status === 'ALLOCATED'));
  const { blocked } = reservationAllowance(m);
  // Reservations switched off at the home branch: where copies are is still shown, with nothing to reserve.
  const canReserve = reservationsOn(m);
  const home = m.branch.id;
  const branches = avail.data ? [...avail.data.branches].sort((a, b) => Number(b.branchId === home) - Number(a.branchId === home)) : [];
  if (avail.data && !branches.some((b) => b.branchId === home)) branches.unshift({ branchId: home, branchName: m.branch.name, available: 0, total: 0 });
  const reserve = async () => {
    setReserved(null);
    const ok = await action.run(async () => {
      const r = await reserveBook(m, book.id, home);
      setReserved(r.status === 'ALLOCATED' ? t.meReservedHeld : t.meReservedWaiting);
    }, home);
    // Either way the counts may have moved (a refusal can mean the limit was reached in another tab).
    onReserved();
    return ok;
  };
  return (
    <div className="book-panel">
      {book.synopsis && <p className="synopsis">{book.synopsis}</p>}
      {avail.loading ? (
        <SkeletonRows rows={1} />
      ) : avail.error || !avail.data ? (
        // Unknown availability is not "not stocked": say so, and offer to try again.
        <p className="form-error" role="alert">
          {avail.error ?? t.errorLoad}{' '}
          <button type="button" className="btn btn-text" onClick={avail.reload}>
            {t.retry}
          </button>
        </p>
      ) : (
        <>
          <ul className="plain-list">
            {branches.map((b) => (
              <li key={b.branchId}>
                <span>
                  <strong>{b.branchName}</strong> <span className="muted small">· {b.branchId === home ? mt.reserveHomeBranch : mt.reserveOtherBranch}</span>
                  <br />
                  <span className={b.available ? 'ok small' : 'muted small'}>{b.total ? t.meOnShelf(b.available, b.total) : b.branchId === home ? t.meNotStocked : mt.notStockedThere}</span>
                </span>
                {b.branchId !== home || !canReserve ? null : already ? (
                  <span className="muted small">{t.meAlreadyReserved}</span>
                ) : (
                  <button type="button" className="btn btn-outlined" disabled={action.busy || !!blocked} onClick={() => void reserve()}>
                    {action.pending === home ? t.saving : b.available ? t.meReserveHere : t.meJoinQueue}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {canReserve && branches.length > 1 && <p className="muted small">{mt.reserveHomeOnly(m.branch.name)}</p>}
          {canReserve && !already && blocked && <p className="muted small">{blocked}</p>}
        </>
      )}
      {reserved && (
        <p className="form-notice" role="status">
          {reserved}
        </p>
      )}
      {action.error && (
        <p className="form-error" role="alert">
          {action.error}
        </p>
      )}
    </div>
  );
}
