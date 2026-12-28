// Hiring → Website applications (docs/HIRING.md §2; docs/DECISIONS.md D66): job applications sent from the website's
// Careers form that are not yet with an opening. Those who manage hiring add each to an open opening at one of their
// branches, with its CV; the same phone or email already applying for that opening is refused.
import { useState } from 'react';
import { Link } from 'react-router';

import { takeInWebsite, type WebsiteApplication, websiteInbox } from '../../data/hiring';
import { paths } from '../../paths';
import { when } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { hg } from '../../strings/hiring';
import { Dialog, DialogActions, Form, FormError, SelectField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

function TakeInDialog({ orgId, row, onClose, onDone }: { orgId: string; row: WebsiteApplication; onClose: () => void; onDone: (applicationId: string, seen: number) => void }) {
  const first = row.openings.find((o) => o.linked) ?? row.openings[0];
  const [openingId, setOpeningId] = useState(first?.id ?? '');
  const { busy, error, issues, submit } = useSubmit(async () => {
    if (!openingId) return;
    const r = await takeInWebsite(orgId, openingId, row.id);
    onDone(r.applicationId, r.seenBefore);
  });
  return (
    <Dialog title={hg.addToFor(row.name)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        {row.openings.length ? (
          <SelectField
            label={hg.chooseOpening}
            name="openingId"
            value={openingId}
            onChange={setOpeningId}
            options={row.openings.map((o) => ({ value: o.id, label: `${o.title} · ${o.branchName}${o.linked ? ` (${hg.linked})` : ''}` }))}
          />
        ) : (
          <p className="muted">{hg.noOpenOpening}</p>
        )}
        <FormError error={error} />
        <DialogActions busy={busy || !openingId} submitLabel={hg.addTo} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

export function WebsiteApplicationsPage() {
  const { org } = useWorkspace();
  const inbox = useAsync(() => (org ? websiteInbox(org.id).then((r) => r.rows) : Promise.resolve([])), [org?.id]);
  const [taking, setTaking] = useState<WebsiteApplication | null>(null);
  const [notice, setNotice] = useState<{ text: string; applicationId: string } | null>(null);
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{hg.navWebsite}</PageTitle>
        <p className="muted">{hg.websiteIntro}</p>
      </header>
      {notice && (
        <Notice tone="ok">
          {notice.text} <Link to={paths.adminApplication(notice.applicationId)}>{hg.openApplication}</Link>
        </Notice>
      )}
      {inbox.loading && !inbox.data ? (
        <SkeletonRows />
      ) : inbox.error && !inbox.data ? (
        <ErrorState message={inbox.error} onRetry={inbox.reload} />
      ) : !inbox.data?.length ? (
        <EmptyState icon="mail" title={hg.noWebsite} message={hg.noWebsiteHint} />
      ) : (
        <TableWrap label={hg.navWebsite}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{hg.colCandidate}</th>
                <th scope="col">{hg.colApplied}</th>
                <th scope="col">{hg.details}</th>
                <th scope="col">
                  <span className="sr-only">{hg.actions}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {inbox.data.map((r) => (
                <tr key={r.id}>
                  <td data-label={hg.colCandidate}>
                    <strong>{r.name}</strong>
                    <div className="muted small">{[r.phone, r.email].filter(Boolean).join(' · ')}</div>
                    {r.hasCv && <Badge tone="info">{hg.hasCv}</Badge>}
                  </td>
                  <td data-label={hg.colApplied}>{r.createdAt ? when(r.createdAt) : '—'}</td>
                  <td data-label={hg.details}>
                    {r.jobTitle && <div>{hg.forJob(r.jobTitle)}</div>}
                    {r.experience && <div className="small">{r.experience}</div>}
                    {r.message && <div className="small muted">{r.message}</div>}
                  </td>
                  <td className="cell-actions">
                    <button type="button" className="btn btn-filled" onClick={() => setTaking(r)} aria-label={hg.addToLabel(r.name)}>
                      {hg.addTo}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {taking && (
        <TakeInDialog
          orgId={org.id}
          row={taking}
          onClose={() => setTaking(null)}
          onDone={(applicationId, seen) => {
            setTaking(null);
            setNotice({ text: seen ? hg.added(seen) : hg.takenIn, applicationId });
            inbox.reload();
          }}
        />
      )}
    </>
  );
}
