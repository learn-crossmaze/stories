// A profile's joining link (docs/HRMS.md §18; D144) and the deduction at exit (§16; D146). The link: HR sends it by
// email or WhatsApp, or copies it; the joiner fills in their details on the website; HR checks what came back and
// accepts it onto the record or sends it back. The deduction: an extra amount taken from a leaver's final pay.
import { useState } from 'react';

import type { Employee } from '../../data/hr';
import { choicesToOffer, choiceWords } from '../../data/control';
import { openFile } from '../../data/files';
import { acceptJoining, copyJoiningLink, type JoiningReview, OPEN_LINK, returnJoining, reviewJoining, revokeJoiningLink, sendJoiningLink } from '../../data/joining';
import { exitDeductionOf, setExitDeduction } from '../../data/payroll';
import { confirmAsk } from '../../shared/askHost';
import { day, rupees } from '../../shared/format';
import { Badge, SkeletonRows, type Tone } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { jn } from '../../strings/joining';
import { mcx } from '../../strings/masterControl';
import { Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useControl } from '../useControl';
import { Fact } from './employeePanels';

const TONES: Record<JoiningReview['status'], Tone> = { SENT: 'info', OPENED: 'info', SUBMITTED: 'warn', ACCEPTED: 'ok', RETURNED: 'muted', REVOKED: 'muted', EXPIRED: 'muted' };
export const JoiningBadge = ({ status }: { status: JoiningReview['status'] }) => <Badge tone={TONES[status]}>{jn.short[status]}</Badge>;

const when = (ms: number | null) => (ms ? day(new Date(ms)) : '');

function SendDialog({ orgId, employee, days, onClose, onDone }: { orgId: string; employee: Employee; days: number; onClose: () => void; onDone: (sentAny: boolean) => void }) {
  const [email, setEmail] = useState(!!employee.email);
  const [whatsapp, setWhatsapp] = useState(!!employee.phone);
  const { busy, error, issues, submit } = useSubmit(async () => {
    await sendJoiningLink(orgId, employee.id, { email: email && !!employee.email, whatsapp: whatsapp && !!employee.phone });
    onDone((email && !!employee.email) || (whatsapp && !!employee.phone));
  });
  return (
    <Dialog title={jn.sendTitle(employee.fullName)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p>{jn.sendBody(days)}</p>
        <label className="check">
          <input type="checkbox" checked={email && !!employee.email} disabled={!employee.email} onChange={(e) => setEmail(e.target.checked)} />{' '}
          {employee.email ? jn.byEmail(employee.email) : jn.noEmail}
        </label>
        <label className="check">
          <input type="checkbox" checked={whatsapp && !!employee.phone} disabled={!employee.phone} onChange={(e) => setWhatsapp(e.target.checked)} />{' '}
          {employee.phone ? jn.byWhatsApp(employee.phone) : jn.noPhone}
        </label>
        <p className="muted small">{jn.neitherHint}</p>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={jn.send} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function ReturnDialog({ orgId, employee, onClose, onDone }: { orgId: string; employee: Employee; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const noteError = note.trim().length < 3 ? jn.exitReasonShort : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (noteError) return;
    await returnJoining(orgId, employee.id, note.trim());
    onDone();
  });
  return (
    <Dialog title={jn.sendBackTitle(employee.fullName)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p>{jn.sendBackBody}</p>
        <TextArea label={jn.note} name="note" value={note} onChange={setNote} hint={jn.noteHint} error={touched ? noteError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={jn.sendBack} onCancel={onClose} danger />
      </Form>
    </Dialog>
  );
}

/** What the joiner sent: personal details, numbers by their last four characters, files to open. */
function Submitted({ orgId, employee, link }: { orgId: string; employee: Employee; link: JoiningReview }) {
  const act = useAction();
  const s = link.submitted ?? {};
  const m = s.masked;
  const text = (k: string) => (typeof s[k] === 'string' ? (s[k] as string) : '');
  const personal = Object.keys(jn.personalWords).filter((k) => text(k));
  return (
    <>
      <h3>{jn.reviewTitle}</h3>
      <p className="muted">{jn.reviewIntro}</p>
      <h4>{jn.personal}</h4>
      <dl className="facts">
        {personal.map((k) => (
          <Fact key={k} label={jn.personalWords[k]} value={k === 'gender' ? (jn.genderWords[text(k)] ?? text(k)) : k === 'dob' ? day(new Date(text(k))) : text(k)} />
        ))}
      </dl>
      {m && (
        <>
          <h4>{jn.numbers}</h4>
          <dl className="facts">
            {m.aadhaarLast4 && <Fact label={mcx.idDetailWords.aadhaar} value={<span className="mono">{jn.masked(m.aadhaarLast4)}</span>} />}
            {m.panLast4 && <Fact label={mcx.idDetailWords.pan} value={<span className="mono">{jn.masked(m.panLast4)}</span>} />}
            {m.uanLast4 && <Fact label={mcx.idDetailWords.uan} value={<span className="mono">{jn.masked(m.uanLast4)}</span>} />}
            {m.esiLast4 && <Fact label={mcx.idDetailWords.esiNumber} value={<span className="mono">{jn.masked(m.esiLast4)}</span>} />}
            {m.bank && <Fact label={mcx.idDetailWords.bank} value={jn.bankLine(m.bank.accountHolder, m.bank.bankName, m.bank.ifsc, m.bank.last4)} />}
          </dl>
        </>
      )}
      <h4>{jn.files}</h4>
      {link.files.length ? (
        <ul className="plain-list">
          {link.files.map((f) => (
            <li key={f.fileId}>
              <span>
                {mcx.joiningDocumentWords[f.kind] ?? f.kind}: {f.fileName}
              </span>
              <button
                type="button"
                className="btn btn-text"
                disabled={act.busy}
                onClick={() => void act.run(() => openFile('employees-joiningFile', { orgId, employeeId: employee.id, fileId: f.fileId }), f.fileId)}
                aria-label={jn.openFile(f.fileName)}
              >
                {act.pending === f.fileId ? t.loading : jn.open}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{jn.noFiles}</p>
      )}
      <FormError error={act.error} />
    </>
  );
}

/**
 * The profile's joining link card (Identity, bank & pay tab), for HR who see personal details at the person's branch.
 * `onChanged` reloads the record (its `joiningLink` state, and what an acceptance wrote).
 */
/** The statuses a joining form can be accepted in (as functions/src/hr/joining.ts). */
const ACCEPTING = ['DRAFT', 'ONBOARDING', 'ACTIVE'];

export function JoiningLinkCard({ orgId, employee, self, onChanged }: { orgId: string; employee: Employee; self: boolean; onChanged: () => void }) {
  const control = useControl();
  const review = useAsync(() => reviewJoining(orgId, employee.id), [orgId, employee.id, employee.joiningLink?.status, employee.joiningLink?.linkId]);
  const act = useAction();
  const [dialog, setDialog] = useState<'send' | 'return' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const link = review.data?.link ?? null;
  const canSend = !self && ACCEPTING.includes(employee.status) && link?.status !== 'SUBMITTED';
  const open = !!link && OPEN_LINK.includes(link.status);
  const done = (text: string) => {
    setNotice(text);
    review.reload();
    onChanged();
  };
  const copy = () =>
    act.run(async () => {
      const { url } = await copyJoiningLink(orgId, employee.id);
      try {
        await navigator.clipboard.writeText(url);
        setNotice(jn.copied);
      } catch {
        setNotice(jn.copyFailed(url));
      }
    }, 'copy');
  const stop = async () => {
    if (!(await confirmAsk({ title: jn.stop, message: jn.stopAsk(employee.fullName), confirmLabel: jn.stop, danger: true }))) return;
    if (await act.run(() => revokeJoiningLink(orgId, employee.id), 'stop')) done(jn.stopped);
  };
  const accept = async () => {
    if (!(await confirmAsk({ title: jn.accept, message: jn.acceptAsk(employee.fullName), confirmLabel: jn.accept }))) return;
    let docs = 0;
    if (
      await act.run(async () => {
        docs = (await acceptJoining(orgId, employee.id)).documents;
      }, 'accept')
    )
      done(jn.accepted(docs));
  };
  return (
    <section className="card" aria-labelledby={`joining-${employee.id}`}>
      <h2 id={`joining-${employee.id}`}>{jn.title}</h2>
      <p className="muted">{jn.intro}</p>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {review.loading && !review.data ? (
        <SkeletonRows rows={2} />
      ) : review.error && !review.data ? (
        <p className="form-error" role="alert">
          {review.error}
        </p>
      ) : !link ? (
        <p>{jn.none}</p>
      ) : (
        <>
          <p>
            <Badge tone={TONES[link.status]}>{jn.status[link.status]}</Badge> {open && <span className="muted small">{jn.worksUntil(day(new Date(link.expiresOn)))}</span>}
          </p>
          <ul className="plain-list small muted">
            {link.sentAt && <li>{jn.sentOn(when(link.sentAt), link.sentByEmail)}</li>}
            {link.openedAt && <li>{jn.openedOn(when(link.openedAt))}</li>}
            {link.submittedAt && <li>{jn.submittedOn(when(link.submittedAt))}</li>}
            {link.decidedAt && <li>{jn.decidedOn(when(link.decidedAt), link.decidedByEmail)}</li>}
          </ul>
          {open && link.sent?.email === 'OFF' && <Notice tone="warn">{jn.wayOff.email}</Notice>}
          {open && link.sent?.whatsapp === 'OFF' && <Notice tone="warn">{jn.wayOff.whatsapp}</Notice>}
          {link.status === 'RETURNED' && link.note && <p className="muted">{jn.returnedNote(link.note)}</p>}
          {link.status === 'SUBMITTED' && <Submitted orgId={orgId} employee={employee} link={link} />}
        </>
      )}
      {self ? (
        <p className="muted small">{jn.own}</p>
      ) : (
        <div className="row">
          {link?.status === 'SUBMITTED' && (
            <>
              {/* Someone leaving or gone keeps their record as it is: the server refuses to accept (review 2026-12-24). */}
              {ACCEPTING.includes(employee.status) ? (
                <button type="button" className="btn btn-filled" disabled={act.busy} onClick={() => void accept()}>
                  {act.pending === 'accept' ? t.saving : jn.accept}
                </button>
              ) : (
                <p className="muted small">{jn.leaving}</p>
              )}
              <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => setDialog('return')}>
                {jn.sendBack}
              </button>
            </>
          )}
          {canSend && (
            <button type="button" className={`btn ${open ? 'btn-outlined' : 'btn-filled'}`} disabled={act.busy} onClick={() => setDialog('send')}>
              {link ? jn.sendAgain : jn.send}
            </button>
          )}
          {open && (
            <>
              <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => void copy()}>
                {act.pending === 'copy' ? t.loading : jn.copy}
              </button>
              <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void stop()}>
                {jn.stop}
              </button>
            </>
          )}
        </div>
      )}
      <FormError error={act.error} />
      {dialog === 'send' && (
        <SendDialog
          orgId={orgId}
          employee={employee}
          days={control.joiningLinkDays}
          onClose={() => setDialog(null)}
          onDone={(sentAny) => {
            setDialog(null);
            done(sentAny ? jn.sent : jn.made);
          }}
        />
      )}
      {dialog === 'return' && (
        <ReturnDialog
          orgId={orgId}
          employee={employee}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            done(jn.sentBack);
          }}
        />
      )}
    </section>
  );
}

/** Whole rupees above 0, as typed; null when it isn't one. */
export const wholeRupees = (s: string): number | null => {
  const v = s.replace(/[₹,\s]/g, '');
  if (!v || v.length > 9 || ![...v].every((c) => c >= '0' && c <= '9')) return null;
  const n = Number(v);
  return n > 0 ? n : null;
};

/**
 * A leaver's deduction at exit (Lifecycle tab): seen by those who see pay, changed by those who edit it (the server
 * checks salary.edit at the person's branch).
 */
export function ExitDeductionCard({ orgId, employee, canEdit }: { orgId: string; employee: Employee; canEdit: boolean }) {
  const control = useControl();
  const current = useAsync(() => exitDeductionOf(orgId, employee.id), [orgId, employee.id]);
  const d = current.data ?? null;
  const offered = choicesToOffer(control.exitDeductionKinds, d?.kind);
  const [kind, setKind] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const act = useAction();
  const kindNow = kind || d?.kind || offered[0]?.key || '';
  const amountError = wholeRupees(amount) === null ? jn.exitAmountBad : undefined;
  const reasonError = reason.trim().length < 3 ? jn.exitReasonShort : undefined;
  const noDay = !employee.noticeEndDate && !employee.exitDate;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (amountError || reasonError) return;
    await setExitDeduction(orgId, employee.id, wholeRupees(amount)!, kindNow, reason.trim());
    setNotice(jn.exitSaved);
    setEditing(false);
    current.reload();
  });
  const start = () => {
    setKind(d?.kind ?? '');
    setAmount(d ? String(d.amount) : '');
    setReason(d?.reason ?? '');
    setTouched(false);
    setEditing(true);
  };
  const clear = async () => {
    if (!(await confirmAsk({ title: jn.exitClear, message: jn.exitClearAsk, confirmLabel: jn.exitClear, danger: true }))) return;
    if (await act.run(() => setExitDeduction(orgId, employee.id, 0, d?.kind ?? kindNow, ''))) {
      setNotice(jn.exitCleared);
      current.reload();
    }
  };
  return (
    <section className="card" aria-labelledby={`exit-${employee.id}`}>
      <h2 id={`exit-${employee.id}`}>{jn.exitTitle}</h2>
      <p className="muted">{jn.exitIntro}</p>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {current.loading && !current.data ? (
        <SkeletonRows rows={1} />
      ) : d ? (
        <>
          <p>{jn.exitShown(rupees(d.amount), choiceWords(mcx.exitDeductionWords, control.exitDeductionKinds, d.kind))}</p>
          {d.reason && <p className="muted">{d.reason}</p>}
          <p className="muted small">{jn.exitBy(d.byEmail, day(new Date(d.at)))}</p>
        </>
      ) : (
        <p>{jn.exitNone}</p>
      )}
      {canEdit && noDay && <p className="muted small">{jn.exitNeedDay}</p>}
      {canEdit && !noDay && !editing && (
        <div className="row">
          <button type="button" className="btn btn-outlined" onClick={start}>
            {d ? t.edit : jn.exitSave}
          </button>
          {d && (
            <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void clear()}>
              {jn.exitClear}
            </button>
          )}
        </div>
      )}
      {canEdit && editing && (
        <Form onSubmit={submit} issues={issues}>
          <SelectField
            label={jn.exitKind}
            name="kind"
            value={kindNow}
            onChange={setKind}
            options={offered.map((c) => ({ value: c.key, label: choiceWords(mcx.exitDeductionWords, control.exitDeductionKinds, c.key) }))}
          />
          <TextField label={jn.exitAmount} name="amount" value={amount} onChange={setAmount} error={touched ? amountError : undefined} />
          <TextArea label={jn.exitReason} name="reason" value={reason} onChange={setReason} hint={jn.exitReasonHint} error={touched ? reasonError : undefined} />
          <FormError error={error} />
          <div className="row">
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {busy ? t.saving : jn.exitSave}
            </button>
            <button type="button" className="btn btn-text" onClick={() => setEditing(false)} disabled={busy}>
              {t.cancel}
            </button>
          </div>
        </Form>
      )}
      <FormError error={act.error} />
    </section>
  );
}
