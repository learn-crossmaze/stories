// My employment → My interviews (docs/HIRING.md §3; docs/DECISIONS.md D66): the interviews someone was chosen for.
// Being chosen is what lets them open the candidate's CV and give their own notes and rating once it has started;
// no hiring permission is needed. When every interviewer has given theirs, the application moves to interviewed.
import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { giveFeedback, type Interview, myInterviews, openCv } from '../../data/hiring';
import { when } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { hg } from '../../strings/hiring';
import { Dialog, DialogActions, Form, FormError, SelectField, TextArea, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

const RATINGS = ['1', '2', '3', '4', '5'] as const;

function FeedbackDialog({ orgId, iv, uid, onClose, onDone }: { orgId: string; iv: Interview; uid: string; onClose: () => void; onDone: (done: boolean) => void }) {
  const mine = iv.feedback[uid];
  const [rating, setRating] = useState<(typeof RATINGS)[number]>(mine ? (String(mine.rating) as (typeof RATINGS)[number]) : '3');
  const [notes, setNotes] = useState(mine?.notes ?? '');
  const [touched, setTouched] = useState(false);
  const notesError = notes.trim().length < 3 ? hg.notesError : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (notesError) return;
    const r = await giveFeedback(orgId, iv.id, Number(rating), notes.trim());
    onDone(r.done);
  });
  return (
    <Dialog title={hg.feedbackTitle(iv.candidateName)} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <SelectField label={hg.rating} name="rating" value={rating} onChange={setRating} options={RATINGS.map((r) => ({ value: r, label: hg.ratingLabel(Number(r)) }))} />
        <TextArea label={hg.feedbackNotes} name="notes" value={notes} onChange={setNotes} hint={hg.feedbackNotesHint} error={touched ? notesError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

export function MyInterviewsPage() {
  const { user } = useAuth();
  const { org } = useWorkspace();
  const list = useAsync(() => (org && user ? myInterviews(org.id, user.uid) : Promise.resolve([])), [org?.id, user?.uid]);
  const [giving, setGiving] = useState<Interview | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const act = useAction();
  if (!org || !user) return <NoOrgState />;
  const now = Date.now();
  return (
    <>
      <header className="page-header">
        <PageTitle>{hg.navMyInterviews}</PageTitle>
        <p className="muted">{hg.myIntro}</p>
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={act.error} />
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !list.data?.length ? (
        <EmptyState icon="calendar" title={hg.noMine} message={hg.noMineHint} />
      ) : (
        <TableWrap label={hg.navMyInterviews}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{hg.candidate}</th>
                <th scope="col">{hg.colWhen}</th>
                <th scope="col">{hg.colStatus}</th>
                <th scope="col">
                  <span className="sr-only">{hg.actions}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((iv) => {
                const mine = iv.feedback[user.uid];
                const started = !!iv.at && iv.at.getTime() <= now;
                return (
                  <tr key={iv.id}>
                    <td data-label={hg.candidate}>
                      <strong>{iv.candidateName}</strong>
                      <div className="muted small">{iv.openingTitle}</div>
                    </td>
                    <td data-label={hg.colWhen}>
                      {iv.at ? when(iv.at) : '—'}
                      <div className="muted small">
                        {iv.minutes} min · {iv.place}
                      </div>
                    </td>
                    <td data-label={hg.colStatus}>
                      <Badge tone={iv.status === 'BOOKED' ? 'info' : iv.status === 'DONE' ? 'ok' : 'muted'}>{hg.interviewStatus[iv.status]}</Badge>
                      {mine && <div className="small">{hg.yours(mine.rating)}</div>}
                    </td>
                    <td className="cell-actions">
                      {iv.status !== 'CANCELLED' && (
                        <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void act.run(() => openCv(org.id, iv.applicationId), iv.id)}>
                          {act.pending === iv.id ? t.loading : hg.openCv}
                        </button>
                      )}
                      {iv.status === 'BOOKED' &&
                        (started ? (
                          <button type="button" className="btn btn-filled" onClick={() => setGiving(iv)} aria-label={`${mine ? hg.changeFeedback : hg.giveFeedback}: ${iv.candidateName}`}>
                            {mine ? hg.changeFeedback : hg.giveFeedback}
                          </button>
                        ) : (
                          <span className="muted small">{hg.notYet}</span>
                        ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {giving && (
        <FeedbackDialog
          orgId={org.id}
          iv={giving}
          uid={user.uid}
          onClose={() => setGiving(null)}
          onDone={(done) => {
            setGiving(null);
            setNotice(hg.feedbackSaved(done));
            list.reload();
          }}
        />
      )}
    </>
  );
}
