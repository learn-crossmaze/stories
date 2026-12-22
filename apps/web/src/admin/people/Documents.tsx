// HR's document queue: waiting for verification, expiring soon, expired.
import { PageTitle } from '../../shared/pageTitle';
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope } from '../../auth/claims';
import { errorText } from '../../data/api';
import { documentQueue, type EmployeeDocument, listDocumentTypes } from '../../data/hrDocuments';
import { viewFiles } from '../../shared/fileView';
import { paths } from '../../paths';
import { day } from '../../shared/format';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { ht } from '../../strings/hr';
import { FormError } from '../components/Dialog';
import { TabPanel, Tabs } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { DocumentBadge, documentFiles, documentKey, DocumentReviewDialog, ExpiryNote, useDocumentReview } from './EmployeeDocuments';

type Queue = 'pending' | 'expiring' | 'expired';

export function DocumentsPage() {
  const { claims, user } = useAuth();
  const { org, branchName } = useWorkspace();
  const scope = org ? branchScope(claims, org.id) : 'ALL';
  const data = useAsync(async () => {
    if (!org) return null;
    const types = await listDocumentTypes(org.id);
    return { types, queue: await documentQueue(org.id, scope, types) };
  }, [org?.id, JSON.stringify(scope)]);
  const [tab, setTab] = useState<Queue>('pending');
  const tabsId = useId();
  const [openError, setOpenError] = useState<string | null>(null);
  // Documents reviewed on this page. They leave the pending list at once and never come back to it: a read that
  // began before a decision was saved can still list the document as pending.
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const markDone = (d: EmployeeDocument) => setDone((s) => new Set(s).add(documentKey(d)));
  const review = useDocumentReview(org?.id ?? '', (d) => {
    markDone(d);
    data.reload();
  });
  // The review dialog: where it starts in the list of documents waiting for this viewer, and whether it decided any.
  const [reviewing, setReviewing] = useState<number | null>(null);
  const decided = useRef(false);
  if (!org) return <NoOrgState />;

  const loaded = data.data?.queue;
  const q = loaded && { ...loaded, pending: loaded.pending.filter((d) => !done.has(documentKey(d))) };
  // Never one's own upload: someone else verifies those (the server refuses it too).
  const reviewable = (q?.pending ?? []).filter((d) => d.uploadedBy !== user?.uid);
  const reminder = new Map((data.data?.types ?? []).map((x) => [x.id, x.reminderDays]));
  const rows: EmployeeDocument[] = q ? q[tab] : [];
  const open = async (d: EmployeeDocument) => {
    setOpenError(null);
    try {
      // In the viewer, with Previous and Next through the documents on this tab.
      await viewFiles(documentFiles(org.id, rows), rows.indexOf(d));
    } catch (e) {
      setOpenError(errorText(e));
    }
  };

  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <PageTitle>{ht.documentsTitle}</PageTitle>
          <p className="muted">{ht.documentsIntro}</p>
        </div>
        {reviewable.length > 0 && (
          <button type="button" className="btn btn-filled" onClick={() => setReviewing(0)}>
            {ht.reviewPending(reviewable.length)}
          </button>
        )}
      </header>
      <Tabs
        idBase={tabsId}
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'pending' as const, label: ht.queuePending, count: q?.pending.length },
          { value: 'expiring' as const, label: ht.queueExpiring, count: q?.expiring.length },
          { value: 'expired' as const, label: ht.queueExpired, count: q?.expired.length },
        ]}
      />
      <TabPanel idBase={tabsId} value={tab}>
        <FormError error={openError ?? review.error} />
        {data.loading ? (
          <SkeletonRows />
        ) : data.error ? (
          <ErrorState message={data.error} onRetry={data.reload} />
        ) : !rows.length ? (
          <EmptyState icon="check" title={ht.queueEmpty[tab]} message="" />
        ) : (
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{ht.employeeCol}</th>
                  <th scope="col">{ht.documentCol}</th>
                  <th scope="col">{ht.datesCol}</th>
                  <th scope="col">{ht.colStatus}</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={`${d.employeeId}/${d.id}`}>
                    <td>
                      <Link to={paths.adminEmployee(d.employeeId)}>{d.employeeName}</Link>
                      <div className="muted small">
                        <span className="mono">{d.employeeCode}</span> · {d.branchId ? branchName(d.branchId) : ht.headOffice}
                      </div>
                    </td>
                    <td>
                      <div>{d.typeName}</div>
                      <div className="muted small">{d.selfUploaded ? ht.selfUploaded : d.fileName}</div>
                    </td>
                    <td>
                      <ExpiryNote doc={d} reminderDays={reminder.get(d.typeId)} />
                      {d.uploadedAt && <div className="muted small">{day(d.uploadedAt)}</div>}
                    </td>
                    <td>
                      <DocumentBadge status={d.status} />
                    </td>
                    <td className="cell-actions">
                      <button type="button" className="btn btn-text" onClick={() => void open(d)} aria-label={`${ht.open} ${d.typeName}, ${d.employeeName}`}>
                        {ht.open}
                      </button>
                      {d.status === 'PENDING' && d.uploadedBy !== user?.uid && (
                        <>
                          <button type="button" className="btn btn-text" onClick={() => setReviewing(Math.max(0, reviewable.indexOf(d)))} aria-label={`${ht.review} ${d.typeName}, ${d.employeeName}`}>
                            {ht.review}
                          </button>
                          <button type="button" className="btn btn-text" disabled={review.busy} onClick={() => void review.verify(d)} aria-label={`${ht.verify} ${d.typeName}, ${d.employeeName}`}>
                            {ht.verify}
                          </button>
                          <button type="button" className="btn btn-text" onClick={() => review.reject(d)} aria-label={`${ht.reject} ${d.typeName}, ${d.employeeName}`}>
                            {ht.reject}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        {review.dialog}
        {reviewing !== null && (
          <DocumentReviewDialog
            orgId={org.id}
            documents={reviewable}
            start={reviewing}
            onReviewed={(d) => {
              decided.current = true;
              markDone(d);
            }}
            onClose={() => {
              setReviewing(null);
              // One refresh for the whole sitting: verifying replaces older copies, which sit in the other two lists.
              if (decided.current) data.reload();
              decided.current = false;
            }}
          />
        )}
      </TabPanel>
    </>
  );
}
