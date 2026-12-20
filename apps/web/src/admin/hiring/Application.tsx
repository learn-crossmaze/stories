// Hiring → an application (docs/HIRING.md §2–4; docs/DECISIONS.md D66): the candidate, their private CV, the stages
// they went through, and their interviews with each interviewer's feedback. Those who manage hiring at the branch move
// them on: shortlist, book or cancel an interview, reject with the reason, make the offer (an employee record whose
// offer letter is made on it as for anyone) and mark them joined (onboarding starts and the joining link is sent).
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import {
  type Application,
  bookInterview,
  cancelInterview,
  getApplication,
  type Interview,
  interviewsFor,
  istIso,
  listInterviewers,
  makeOffer,
  markJoined,
  moveApplication,
  openCv,
} from '../../data/hiring';
import type { Org } from '../../data/org';
import { paths } from '../../paths';
import { addDays, todayIST } from '../../shared/dates';
import { day, when } from '../../shared/format';
import { Badge, ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { hg } from '../../strings/hiring';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, MultiPick, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { useAccessChoice } from '../organization/Staff';
import { StageBadge } from './Openings';

const average = (iv: Interview) => {
  const r = Object.values(iv.feedback).map((f) => f.rating);
  return r.length ? Math.round((r.reduce((a, b) => a + b, 0) / r.length) * 10) / 10 : null;
};

function BookDialog({ orgId, app, onClose, onDone }: { orgId: string; app: Application; onClose: () => void; onDone: () => void }) {
  const people = useAsync(() => listInterviewers(orgId, app.branchId), [orgId, app.branchId]);
  const [onDay, setOnDay] = useState(addDays(todayIST(), 1));
  const [time, setTime] = useState('11:00');
  const [minutes, setMinutes] = useState('30');
  const [place, setPlace] = useState('');
  const [who, setWho] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);
  const m = Number(minutes);
  const errors = {
    day: !onDay || onDay < todayIST() ? hg.dayError : undefined,
    time: !time ? t.required : undefined,
    minutes: !Number.isInteger(m) || m < 10 || m > 480 ? hg.minutesError : undefined,
    place: place.trim().length < 2 ? t.required : undefined,
    who: !who.length ? hg.chooseInterviewers : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await bookInterview(orgId, { applicationId: app.id, at: istIso(onDay, time), minutes: m, place: place.trim(), interviewerUids: who });
    onDone();
  });
  return (
    <Dialog title={hg.bookTitle(app.name)} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField label={hg.day} name="at" type="date" value={onDay} onChange={setOnDay} error={touched ? errors.day : undefined} />
        <TextField label={hg.time} name="time" type="time" value={time} onChange={setTime} error={touched ? errors.time : undefined} />
        <TextField label={hg.minutes} name="minutes" type="number" value={minutes} onChange={setMinutes} error={touched ? errors.minutes : undefined} />
        <TextField label={hg.place} name="place" value={place} onChange={setPlace} hint={hg.placeHint} error={touched ? errors.place : undefined} />
        {people.error ? (
          <ErrorState message={people.error} onRetry={people.reload} />
        ) : (
          <MultiPick
            legend={hg.interviewers}
            name="interviewerUids"
            options={(people.data ?? []).map((p) => ({ value: p.uid, label: p.name }))}
            value={who}
            onChange={setWho}
            max={5}
            error={touched ? errors.who : undefined}
          />
        )}
        <p className="muted small">{hg.interviewersHint}</p>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={hg.bookInterview} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function DayDialog({
  title,
  body,
  submitLabel,
  initial,
  onClose,
  onSubmit,
}: {
  title: string;
  body: string;
  submitLabel: string;
  initial: string;
  onClose: () => void;
  onSubmit: (d: string) => Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  const [touched, setTouched] = useState(false);
  const dayError = !value ? t.required : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (dayError) return;
    await onSubmit(value);
  });
  return (
    <Dialog title={title} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{body}</p>
        <TextField label={hg.joiningDate} name="joiningDate" type="date" value={value} onChange={setValue} hint={hg.joiningDateHint} error={touched ? dayError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={submitLabel} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/**
 * "Joined": the joining day and, for those who give roles, the roles and branches the person signs in with. Given, an
 * invitation for their email is made in the same change and its link goes in the joining email (docs/HIRING.md §4).
 */
function JoinedDialog({ org, app, onClose, onDone }: { org: Org; app: Application; onClose: () => void; onDone: (text: string) => void }) {
  const { claims } = useAuth();
  const mayInvite = can(claims, 'staff.manageRoles', org.id) && !!app.email;
  const [value, setValue] = useState(app.joiningDate ?? todayIST());
  const [invite, setInvite] = useState(mayInvite);
  const [touched, setTouched] = useState(false);
  const access = useAccessChoice(org, { allBranches: false, picked: [app.branchId] });
  const dayError = !value ? t.required : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (dayError || (invite && (access.errors.roles || access.errors.branches))) return;
    const r = await markJoined(org.id, app.id, value, invite ? access.value() : null);
    onDone(r.invited ? hg.joinedInvited(app.email ?? '') : hg.joinedSaid(r.welcomeEmail));
  });
  return (
    <Dialog title={hg.joinedTitle(app.name)} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{hg.joinedBody}</p>
        <TextField label={hg.joiningDate} name="joiningDate" type="date" value={value} onChange={setValue} hint={hg.joiningDateHint} error={touched ? dayError : undefined} />
        {mayInvite && (
          <label className="check">
            <input type="checkbox" checked={invite} onChange={(e) => setInvite(e.target.checked)} />
            {hg.joinedInvite(app.email ?? '')}
          </label>
        )}
        {invite && access.fields(touched)}
        {!mayInvite && <p className="muted small">{app.email ? hg.joinedNoInviteRight : hg.joinedNoEmail}</p>}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={hg.markJoined} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function InterviewCard({ iv, mayManage, onCancel }: { iv: Interview; mayManage: boolean; onCancel: () => void }) {
  const avg = average(iv);
  return (
    <li className="card">
      <p>
        <strong>{iv.at ? when(iv.at) : '—'}</strong> · {iv.minutes} min · {iv.place}{' '}
        <Badge tone={iv.status === 'BOOKED' ? 'info' : iv.status === 'DONE' ? 'ok' : 'muted'}>{hg.interviewStatus[iv.status]}</Badge>
      </p>
      <ul className="plain-list">
        {iv.interviewers.map((p) => {
          const f = iv.feedback[p.uid];
          return (
            <li key={p.uid}>
              {f ? (
                <>
                  <strong>{hg.feedbackBy(p.name, f.rating)}</strong>
                  {f.notes && <div className="small">{f.notes}</div>}
                </>
              ) : (
                <span className="muted">{hg.waitingFeedback(p.name)}</span>
              )}
            </li>
          );
        })}
      </ul>
      {avg !== null && <p className="muted small">{hg.average(avg)}</p>}
      {iv.status === 'CANCELLED' && iv.cancelReason && <p className="muted small">{iv.cancelReason}</p>}
      {mayManage && iv.status === 'BOOKED' && (
        <button type="button" className="btn btn-text" onClick={onCancel}>
          {hg.cancelInterview}
        </button>
      )}
    </li>
  );
}

type DialogKind = 'book' | 'reject' | 'offer' | 'joined' | { cancel: Interview } | null;

export function ApplicationPage() {
  const { applicationId = '' } = useParams();
  const { claims } = useAuth();
  const { org, branchName } = useWorkspace();
  const navigate = useNavigate();
  const data = useAsync(async () => {
    if (!org) return null;
    const app = await getApplication(org.id, applicationId);
    return app ? { app, interviews: await interviewsFor(org.id, app) } : null;
  }, [org?.id, applicationId]);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const act = useAction();
  if (!org) return <NoOrgState />;
  if (data.loading && !data.data) return <SkeletonRows />;
  if (!data.data) return <ErrorState message={data.error ?? hg.applicationMissing} onRetry={data.reload} />;
  const { app, interviews } = data.data;
  const mayManage = can(claims, 'hiring.manage', org.id, app.branchId);
  const s = app.stage;
  const done = (text: string) => {
    setDialog(null);
    setNotice(text);
    data.reload();
  };
  const shortlist = async () => {
    if (await act.run(() => moveApplication(org.id, app.id, 'SHORTLISTED'), 'shortlist')) done(hg.shortlisted);
  };
  const cv = () => void act.run(() => openCv(org.id, app.id), 'cv');
  const offerPath = (employeeId: string) => `${paths.adminEmployee(employeeId)}?tab=offers&offer=new`;
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <p className="muted small">
            <Link to={paths.adminOpening(app.openingId)}>{app.openingTitle}</Link>
          </p>
          <h1>{app.name}</h1>
          <p className="muted">
            {hg.appIntro(app.openingTitle)} · {branchName(app.branchId)} <StageBadge stage={s} />
          </p>
          {app.rejectReason && s === 'REJECTED' && <p>{hg.rejectedBecause(app.rejectReason)}</p>}
        </div>
        {mayManage && (
          <div className="row-actions">
            {s === 'NEW' && (
              <button type="button" className="btn btn-filled" disabled={act.busy} onClick={() => void shortlist()}>
                {act.pending === 'shortlist' ? t.saving : hg.shortlist}
              </button>
            )}
            {(s === 'SHORTLISTED' || s === 'INTERVIEWED') && (
              <button type="button" className="btn btn-outlined" onClick={() => setDialog('book')}>
                {hg.bookInterview}
              </button>
            )}
            {(s === 'SHORTLISTED' || s === 'INTERVIEWED') && (
              <button type="button" className="btn btn-filled" onClick={() => setDialog('offer')}>
                {hg.makeOffer}
              </button>
            )}
            {s === 'OFFERED' && app.employeeId && (
              <Link className="btn btn-outlined" to={offerPath(app.employeeId)}>
                {hg.offerLetter}
              </Link>
            )}
            {s === 'OFFERED' && (
              <button type="button" className="btn btn-filled" onClick={() => setDialog('joined')}>
                {hg.markJoined}
              </button>
            )}
            {s !== 'JOINED' && s !== 'REJECTED' && (
              <button type="button" className="btn btn-text" onClick={() => setDialog('reject')}>
                {hg.reject}
              </button>
            )}
          </div>
        )}
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={act.error} />
      <section className="card" aria-labelledby="app-details">
        <h2 id="app-details" className="h3">
          {hg.details}
        </h2>
        <dl className="details">
          <dt>{hg.phone}</dt>
          <dd>{app.phone || '—'}</dd>
          <dt>{hg.email}</dt>
          <dd>{app.email || '—'}</dd>
          <dt>{hg.colApplied}</dt>
          <dd>
            {day(app.createdAt)}
            {app.source === 'WEBSITE' && ` · ${hg.fromWebsite}`}
          </dd>
          {app.note && (
            <>
              <dt>{hg.note}</dt>
              <dd>{app.note}</dd>
            </>
          )}
          <dt>{hg.cv}</dt>
          <dd>
            {app.cv ? (
              <button type="button" className="btn btn-text" disabled={act.busy} onClick={cv}>
                {act.pending === 'cv' ? t.loading : `${hg.openCv} (${app.cv.fileName})`}
              </button>
            ) : (
              hg.noCv
            )}
          </dd>
          {app.employeeId && (
            <>
              <dt>{hg.employeeLink}</dt>
              <dd>
                <Link to={paths.adminEmployee(app.employeeId)}>{app.name}</Link>
              </dd>
            </>
          )}
        </dl>
      </section>
      {app.seenBefore.length > 0 && (
        <Notice tone="warn">
          {hg.seenBefore}:{' '}
          {app.seenBefore.map((x, i) => (
            <span key={x.applicationId}>
              {i > 0 && ', '}
              <Link to={paths.adminApplication(x.applicationId)}>{hg.seenBeforeLine(x.openingTitle, hg.stage[x.stage])}</Link>
            </span>
          ))}
        </Notice>
      )}
      <section className="section" aria-labelledby="iv-h">
        <h2 id="iv-h">{hg.interviews}</h2>
        {!interviews.length ? (
          <p className="muted">{hg.noInterviews}</p>
        ) : (
          <ul className="plain-list">
            {interviews.map((iv) => (
              <InterviewCard key={iv.id} iv={iv} mayManage={mayManage} onCancel={() => setDialog({ cancel: iv })} />
            ))}
          </ul>
        )}
      </section>
      <section className="section" aria-labelledby="hist-h">
        <h2 id="hist-h">{hg.history}</h2>
        <ol className="plain-list">
          {[...app.history].reverse().map((h, i) => (
            <li key={`${h.at}-${i}`}>
              <strong>{hg.historyLine(hg.stage[h.stage], h.byName)}</strong> <span className="muted small">{when(h.at)}</span>
              {h.note && <div className="small">{h.note}</div>}
            </li>
          ))}
        </ol>
      </section>
      {dialog === 'book' && <BookDialog orgId={org.id} app={app} onClose={() => setDialog(null)} onDone={() => done(hg.booked)} />}
      {dialog === 'reject' && (
        <ConfirmWithReason
          title={hg.rejectTitle(app.name)}
          body={s === 'OFFERED' ? hg.rejectBodyOffered : hg.rejectBody}
          confirmLabel={hg.reject}
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            const r = await moveApplication(org.id, app.id, 'REJECTED', reason);
            done(r.draft?.removed ? hg.rejectedDraftRemoved : r.draft?.keep ? hg.rejectedDraftKept(r.draft.keep) : hg.rejected);
          }}
        />
      )}
      {dialog === 'offer' && (
        <DayDialog
          title={hg.offerTitle(app.name)}
          body={hg.offerBody}
          submitLabel={hg.makeOffer}
          initial={addDays(todayIST(), 14)}
          onClose={() => setDialog(null)}
          onSubmit={async (d) => {
            const r = await makeOffer(org.id, app.id, d);
            navigate(offerPath(r.employeeId));
          }}
        />
      )}
      {dialog === 'joined' && <JoinedDialog org={org} app={app} onClose={() => setDialog(null)} onDone={done} />}
      {dialog && typeof dialog === 'object' && (
        <ConfirmWithReason
          title={hg.cancelTitle}
          body={hg.cancelBody}
          confirmLabel={hg.cancelInterview}
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            await cancelInterview(org.id, dialog.cancel.id, reason);
            done(hg.cancelled);
          }}
        />
      )}
    </>
  );
}
