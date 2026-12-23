// One enquiry (Members → Enquiries → a name; docs/ENQUIRIES.md): its details, where it stands, its follow-ups, and
// making the person a member (the member form opens filled in from it) or linking a member who joined another way.
// Server: functions/src/enquiries.
import { type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { addFollowUp, doneFollowUp, type Enquiry, type EnquiryDetail, type FollowUp, getEnquiry, isOpen, linkMember, type LostReason, setEnquiryStatus, unlinkMember } from '../../data/enquiries';
import { choicesToOffer, choiceWords } from '../../data/control';
import { paths } from '../../paths';
import { confirmAsk } from '../../shared/askHost';
import { todayIST } from '../../shared/dates';
import { PhoneLink } from '../../shared/PhoneLink';
import { Badge, ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { eq } from '../../strings/enquiries';
import { Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { MemberDialog, MemberPicker } from '../members/Members';
import { useControl } from '../useControl';
import { useWorkspace } from '../Workspace';
import { EnquiryDialog, EnquiryStatusBadge, shown } from './EnquiriesPage';
import './enquiries.css';

function VisitDialog({ orgId, e, onClose, onDone }: { orgId: string; e: Enquiry; onClose: () => void; onDone: () => void }) {
  const [visitOn, setVisitOn] = useState('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const wrong = !visitOn || visitOn < todayIST() ? t.required : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (wrong) return;
    await setEnquiryStatus(orgId, e.id, { status: 'VISIT_BOOKED', visitOn, note: note.trim() });
    onDone();
    onClose();
  });
  return (
    <Dialog title={eq.bookVisit} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="visitOn" label={eq.visitOn} type="date" value={visitOn} onChange={setVisitOn} error={touched ? wrong : undefined} />
        <TextField name="note" label={eq.visitNote} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={eq.bookVisit} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function LostDialog({ orgId, e, onClose, onDone }: { orgId: string; e: Enquiry; onClose: () => void; onDone: () => void }) {
  const { lostReasons } = useControl();
  const [reason, setReason] = useState<LostReason | ''>('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!reason) return;
    await setEnquiryStatus(orgId, e.id, { status: 'LOST', lostReason: reason, note: note.trim() });
    onDone();
    onClose();
  });
  return (
    <Dialog title={eq.lostAsk} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <SelectField
          name="lostReason"
          label={eq.lostReasonLabel}
          value={reason}
          onChange={setReason}
          error={touched && !reason ? t.required : undefined}
          options={[{ value: '' as const, label: eq.chooseReason }, ...choicesToOffer(lostReasons).map((c) => ({ value: c.key, label: choiceWords(eq.lostReason, lostReasons, c.key) }))]}
        />
        <TextArea name="note" label={eq.lostNote} rows={2} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={eq.markLost} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function DoneDialog({ orgId, followUp, open, onClose, onDone }: { orgId: string; followUp: FollowUp; open: boolean; onClose: () => void; onDone: () => void }) {
  const [outcome, setOutcome] = useState('');
  const [nextOn, setNextOn] = useState('');
  const [nextNote, setNextNote] = useState('');
  const [touched, setTouched] = useState(false);
  const errors = { outcome: outcome.trim().length >= 2 ? undefined : t.required, nextOn: nextOn && nextOn < todayIST() ? t.required : undefined };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.outcome || errors.nextOn) return;
    await doneFollowUp(orgId, followUp.id, outcome.trim(), nextOn ? { dueOn: nextOn, note: nextNote.trim() } : null);
    onDone();
    onClose();
  });
  return (
    <Dialog title={eq.doneTitle} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        {followUp.note && <p className="muted">{followUp.note}</p>}
        <TextArea name="outcome" label={eq.outcome} hint={eq.outcomeHint} rows={2} value={outcome} onChange={setOutcome} error={touched ? errors.outcome : undefined} />
        {open && (
          <>
            <TextField name="next.dueOn" label={eq.nextOn} type="date" value={nextOn} onChange={setNextOn} error={touched ? errors.nextOn : undefined} />
            {nextOn && <TextField name="next.note" label={eq.nextNote} value={nextNote} onChange={setNextNote} />}
          </>
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={eq.doneFollowUp} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function FollowUps({ orgId, data, mayManage, onChanged }: { orgId: string; data: EnquiryDetail; mayManage: boolean; onChanged: () => void }) {
  const e = data.enquiry;
  const [dueOn, setDueOn] = useState('');
  const [note, setNote] = useState('');
  const [doing, setDoing] = useState<FollowUp | null>(null);
  const add = useSubmit(async () => {
    if (!dueOn || dueOn < todayIST()) return;
    await addFollowUp(orgId, e.id, dueOn, note.trim());
    setDueOn('');
    setNote('');
    onChanged();
  });
  return (
    <section className="card" aria-labelledby="enq-followups">
      <h2 id="enq-followups" className="h3">
        {eq.followUps}
      </h2>
      {!data.followUps.length ? (
        <p className="muted">{eq.noFollowUps}</p>
      ) : (
        <ul className="plain-list">
          {data.followUps.map((f) => (
            <li key={f.id} className="row">
              <span className="nowrap">{shown(f.dueOn)}</span>
              <Badge tone={f.status === 'OPEN' ? (f.dueOn < todayIST() ? 'danger' : 'warn') : f.status === 'DONE' ? 'ok' : 'muted'}>{eq.followUpStatus[f.status] ?? f.status}</Badge>
              <span className="small">
                {f.note}
                {f.outcome && <span className="muted"> · {f.outcome}</span>}
              </span>
              {mayManage && f.status === 'OPEN' && (
                <button type="button" className="btn btn-outlined" aria-label={eq.doneFollowUpFor(shown(f.dueOn))} onClick={() => setDoing(f)}>
                  {eq.doneFollowUp}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {mayManage && isOpen(e.status) && (
        <form onSubmit={add.submit} noValidate className="form-grid">
          <TextField name="dueOn" label={eq.dueOn} type="date" value={dueOn} onChange={setDueOn} />
          <TextField name="note" label={eq.note} value={note} onChange={setNote} />
          <div className="span-2">
            <FormError error={add.error} />
            <button type="submit" className="btn btn-outlined" disabled={add.busy || !dueOn || dueOn < todayIST()}>
              {eq.addFollowUp}
            </button>
          </div>
        </form>
      )}
      {doing && <DoneDialog orgId={orgId} followUp={doing} open={isOpen(e.status)} onClose={() => setDoing(null)} onDone={onChanged} />}
    </section>
  );
}

function originText(e: Enquiry): string | null {
  if (!e.origin) return null;
  if (e.origin.kind === 'WEBSITE') return eq.fromWebsite;
  if (e.origin.kind === 'META') return eq.fromFacebook(e.origin.platform === 'ig' ? eq.source.INSTAGRAM : eq.source.FACEBOOK);
  return eq.fromReferralLink;
}

function Standing({ orgId, data, onChanged }: { orgId: string; data: EnquiryDetail; onChanged: () => void }) {
  const { claims } = useAuth();
  const { lostReasons } = useControl();
  const e = data.enquiry;
  const mayManage = can(claims, 'enquiries.manage', orgId, e.branchId);
  const mayRegister = mayManage && can(claims, 'members.manage', orgId, e.branchId);
  const act = useAction();
  const [dialog, setDialog] = useState<'visit' | 'lost' | 'member' | 'link' | null>(null);
  const [linked, setLinked] = useState<string | null>(null);
  const move = (status: 'CONTACTED') => act.run(() => setEnquiryStatus(orgId, e.id, { status }).then(onChanged), status);
  const link = (memberId: string, name: string) =>
    act.run(async () => {
      await linkMember(orgId, e.id, memberId);
      setDialog(null);
      setLinked(name);
      onChanged();
    }, 'link');
  return (
    <section className="card" aria-labelledby="enq-standing">
      <h2 id="enq-standing" className="h3">
        {eq.progress}
      </h2>
      <p>
        <EnquiryStatusBadge status={e.status} />
        {e.status === 'LOST' && e.lostReason && <span className="small"> {eq.lostWhy(choiceWords(eq.lostReason, lostReasons, e.lostReason), e.lostNote)}</span>}
      </p>
      {e.member && (
        <p>
          {eq.joinedAs(e.member.name, e.member.code)} · <Link to={paths.adminMember(e.member.id)}>{eq.memberLinked}</Link>
        </p>
      )}
      {linked && <Notice tone="ok">{eq.linked(linked)}</Notice>}
      {mayManage && (
        <div className="actions">
          {e.status === 'NEW' && (
            <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => void move('CONTACTED')}>
              {eq.markContacted}
            </button>
          )}
          {(e.status === 'NEW' || e.status === 'CONTACTED') && (
            <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => setDialog('visit')}>
              {eq.bookVisit}
            </button>
          )}
          {e.status === 'VISIT_BOOKED' && (
            <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => void move('CONTACTED')}>
              {eq.markContacted}
            </button>
          )}
          {isOpen(e.status) && (
            <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => setDialog('lost')}>
              {eq.markLost}
            </button>
          )}
          {e.status === 'LOST' && (
            <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => void move('CONTACTED')}>
              {eq.reopen}
            </button>
          )}
        </div>
      )}
      {mayRegister && e.status !== 'JOINED' && (
        <>
          <p className="actions">
            <button type="button" className="btn btn-filled" disabled={act.busy} onClick={() => setDialog('member')}>
              {eq.joined}
            </button>
            <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => setDialog(dialog === 'link' ? null : 'link')} aria-expanded={dialog === 'link'}>
              {eq.linkExisting}
            </button>
          </p>
          <p className="muted small">{dialog === 'link' ? eq.linkExistingHint : eq.joinedHint}</p>
          {dialog === 'link' && <MemberPicker orgId={orgId} branchId={e.branchId} label={eq.linkPick} onPick={(m) => void link(m.id, m.fullName)} />}
        </>
      )}
      {mayRegister && e.status === 'JOINED' && (
        <button
          type="button"
          className="btn btn-text align-start"
          disabled={act.busy}
          onClick={() =>
            void confirmAsk({ title: eq.unlinkAsk, message: eq.unlinkAskMessage, confirmLabel: eq.unlink, danger: true }).then((yes) => {
              if (yes) void act.run(() => unlinkMember(orgId, e.id).then(onChanged), 'unlink');
            })
          }
        >
          {eq.unlink}
        </button>
      )}
      {act.error && <Notice tone="error">{act.error}</Notice>}
      {dialog === 'visit' && <VisitDialog orgId={orgId} e={e} onClose={() => setDialog(null)} onDone={onChanged} />}
      {dialog === 'lost' && <LostDialog orgId={orgId} e={e} onClose={() => setDialog(null)} onDone={onChanged} />}
      {dialog === 'member' && (
        <MemberDialog orgId={orgId} branchId={e.branchId} enquiry={{ id: e.id, name: e.name, phone: e.phone, email: e.email }} onClose={() => setDialog(null)} onSaved={() => onChanged()} />
      )}
    </section>
  );
}

export function EnquiryPage() {
  const { enquiryId = '' } = useParams();
  const { org, branchName } = useWorkspace();
  const { sources } = useControl();
  const { claims } = useAuth();
  const one = useAsync(() => (org ? getEnquiry(org.id, enquiryId) : Promise.resolve(null)), [org?.id, enquiryId]);
  const [editing, setEditing] = useState(false);
  if (!org) return <NoOrgState />;
  if (one.loading && !one.data) return <SkeletonRows />;
  const data = one.data;
  if (!data) return <ErrorState message={one.error ?? t.errorGeneric} onRetry={one.reload} />;
  const e = data.enquiry;
  const mayManage = can(claims, 'enquiries.manage', org.id, e.branchId);
  const interests = [e.interests.children && eq.forChildren, e.interests.adult && eq.forAdults, e.interests.planName].filter(Boolean).join(' · ');
  const fields: [string, ReactNode][] = [
    [eq.phone, e.phone && <PhoneLink number={e.phone} name={e.name} />],
    [eq.email, e.email],
    [eq.interestedIn, interests],
    [eq.owner, e.owner?.name ?? eq.nobody],
    [eq.referredBy, e.referrer && (can(claims, 'members.view', org.id) ? <Link to={paths.adminMember(e.referrer.memberId)}>{`${e.referrer.name} (${e.referrer.code})`}</Link> : e.referrer.name)],
    [eq.scope, branchName(e.branchId)],
  ];
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <p className="muted small">
            <Link to={paths.adminEnquiries}>{eq.back}</Link>
          </p>
          <h1>{e.name}</h1>
          <p className="muted">
            {eq.cameIn(choiceWords(eq.source, sources, e.source), shown(e.createdAt))}
            {originText(e) && ` · ${originText(e)}`}
          </p>
        </div>
        {mayManage && (
          <button type="button" className="btn btn-outlined" onClick={() => setEditing(true)}>
            {eq.edit}
          </button>
        )}
      </header>
      {data.memberWithPhone && !e.member && (
        <Notice tone="warn">
          {eq.memberWithPhone(data.memberWithPhone.name, data.memberWithPhone.code)} <Link to={paths.adminMember(data.memberWithPhone.id)}>{eq.memberLinked}</Link>
        </Notice>
      )}
      <div className="enq-grid">
        <div className="enq-main">
          <section className="card" aria-labelledby="enq-details">
            <h2 id="enq-details" className="h3">
              {eq.details}
            </h2>
            <dl className="enq-details">
              {fields
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
            </dl>
            {e.notes && (
              <>
                <h3 className="h3">{eq.notes}</h3>
                <p className="enq-notes">{e.notes}</p>
              </>
            )}
          </section>
          <FollowUps orgId={org.id} data={data} mayManage={mayManage} onChanged={one.reload} />
        </div>
        <aside className="enq-side">
          <Standing orgId={org.id} data={data} onChanged={one.reload} />
          {data.samePhone.length > 0 && (
            <section className="card" aria-labelledby="enq-same">
              <h2 id="enq-same" className="h3">
                {eq.samePhone}
              </h2>
              <ul className="plain-list">
                {data.samePhone.map((s) => (
                  <li key={s.id}>
                    <Link to={paths.adminEnquiry(s.id)}>{s.name}</Link> <EnquiryStatusBadge status={s.status} />{' '}
                    <span className="muted small">{`${branchName(s.branchId)} · ${shown(s.createdAt)}`}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
      {editing && <EnquiryDialog orgId={org.id} branchId={e.branchId} existing={e} onClose={() => setEditing(false)} onSaved={() => one.reload()} />}
    </>
  );
}
