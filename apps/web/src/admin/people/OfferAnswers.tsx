// Offer letters answered online (docs/HRMS.md §12; docs/DECISIONS.md D41): the answer as HR sees it, the joining link
// HR sends someone without a sign-in, and the person's own "Your offer letter" card (I accept / Decline).
// Server: functions/src/hr/offerAnswers.ts.
import { useId, useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { env } from '../../config/env';
import { onboardingChanged } from '../../data/selfOnboarding';
import { acceptanceOf, answerOffer, joiningLinkUrl, letterKind, myOffers, newJoiningLink, type OfferLetter, openOffer } from '../../data/offers';
import { todayIST } from '../../shared/dates';
import { day } from '../../shared/format';
import { makeStatusBadge } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { Notice } from '../components/kit';
import { Dialog, DialogActions, FormError, TextField, useAction, useSubmit } from '../components/Dialog';

const AcceptanceBadge = makeStatusBadge<string>({ WAITING: 'info', ACCEPTED: 'ok', DECLINED: 'warn' }, ht.acceptanceStatus);

/** An offer's answer, under its status: waiting, or who answered, how and when (and why, for a decline). */
export function AcceptanceNote({ offer }: { offer: OfferLetter }) {
  const status = acceptanceOf(offer);
  // Only a released offer waits; a replaced or withdrawn one shows an answer only if it had one.
  if (!status || (status === 'WAITING' && offer.status !== 'RELEASED')) return null;
  const a = offer.acceptance;
  return (
    <div className="small">
      <AcceptanceBadge status={status} />
      {a && status !== 'WAITING' && <div className="muted">{ht.acceptanceBy(a.name ?? offer.employeeName, a.by, day(a.at))}</div>}
      {a?.reason && <div className="muted">{ht.acceptanceReason(a.reason)}</div>}
    </div>
  );
}

/** Whether HR can still send a joining link for this letter: a released offer, still waiting, its date not passed. */
export const linkable = (o: OfferLetter) => letterKind(o) === 'OFFER' && o.status === 'RELEASED' && acceptanceOf(o) === 'WAITING' && (!o.acceptBy || o.acceptBy >= todayIST());

/** Makes a joining link on request (a new one stops the one before) and shows it to copy. */
export function JoiningLinkDialog({ offer, onClose }: { offer: OfferLetter; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { pending, error, run } = useAction();
  const fieldId = useId();
  const make = () => run(async () => setUrl(joiningLinkUrl(env.siteUrl, await newJoiningLink(offer.orgId, offer.id))), 'make');
  const before = offer.joiningLink;
  return (
    <Dialog title={ht.joiningLinkTitle(offer.number)} onClose={onClose} busy={!!pending}>
      <p className="muted">{ht.joiningLinkIntro}</p>
      {before && !url && <p className="small">{ht.joiningLinkMadeBefore(before.madeByEmail ?? '—', day(before.madeAt))}</p>}
      {url && (
        <>
          <div className="field">
            <label htmlFor={fieldId}>{ht.joiningLinkLabel}</label>
            <input id={fieldId} value={url} readOnly onFocus={(e) => e.currentTarget.select()} />
          </div>
          {copied && <Notice tone="ok">{ht.joiningLinkCopied}</Notice>}
        </>
      )}
      <FormError error={error} />
      <div className="dialog-actions">
        <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={!!pending}>
          {t.close}
        </button>
        {url ? (
          <button
            type="button"
            className="btn btn-filled"
            onClick={() => void navigator.clipboard?.writeText(url).then(() => setCopied(true))}
          >
            {ht.joiningLinkCopy}
          </button>
        ) : (
          <button type="button" className="btn btn-filled" disabled={!!pending} onClick={() => void make()}>
            {pending ? t.saving : before ? ht.joiningLinkRemake : ht.joiningLinkMake}
          </button>
        )}
      </div>
    </Dialog>
  );
}

type Answering = { offer: OfferLetter; decision: 'ACCEPT' | 'DECLINE' };

function AnswerDialog({ answering, onClose, onDone }: { answering: Answering; onClose: () => void; onDone: () => void }) {
  const { offer, decision } = answering;
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const missing = decision === 'DECLINE' && reason.trim().length < 3;
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (missing) return;
    await answerOffer(offer.orgId, offer.id, decision, reason.trim());
    onDone();
    onClose();
  });
  return (
    <Dialog title={decision === 'ACCEPT' ? ht.myOfferAcceptTitle : ht.myOfferDeclineTitle} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <p className="small">{ht.letterSummary(offer)}</p>
        {decision === 'ACCEPT' ? (
          <p className="muted">{ht.myOfferAcceptBody}</p>
        ) : (
          <TextField label={ht.myOfferDeclineReason} value={reason} onChange={setReason} error={touched && missing ? t.required : undefined} />
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={decision === 'ACCEPT' ? ht.myOfferAccept : ht.myOfferDecline} onCancel={onClose} danger={decision === 'DECLINE'} />
      </form>
    </Dialog>
  );
}

/**
 * My profile → Your offer letter: the latest released offer, to read and answer (or the answer given). An offer
 * released before answers were taken online has no answer to give (acceptanceOf is null): HR settled it as before,
 * and its employee, who may have joined long ago, sees no card for it.
 */
export function MyOfferCard({ orgId }: { orgId: string }) {
  const { user } = useAuth();
  const offers = useAsync(() => (user ? myOffers(orgId, user.uid) : Promise.resolve([])), [orgId, user?.uid]);
  const [answering, setAnswering] = useState<Answering | null>(null);
  const { error, run } = useAction();
  const offer = offers.data?.find((o) => o.status === 'RELEASED');
  const status = offer ? acceptanceOf(offer) : null;
  if (!offer || !status) return null;
  const lapsed = !!offer.acceptBy && offer.acceptBy < todayIST();
  return (
    <section className="card hub-card" aria-labelledby="hub-offer">
      <h2 id="hub-offer">{ht.myOfferTitle}</h2>
      <p className="small">{ht.letterSummary(offer)}</p>
      {status === 'ACCEPTED' && <Notice tone="ok">{ht.myOfferAccepted(day(offer.acceptance?.at))}</Notice>}
      {status === 'DECLINED' && <Notice tone="warn">{ht.myOfferDeclined(day(offer.acceptance?.at))}</Notice>}
      {status === 'WAITING' && (lapsed ? <p className="muted">{ht.myOfferLapsed}</p> : <p className="muted">{ht.myOfferIntro(offer.acceptBy ? day(offer.acceptBy) : '')}</p>)}
      <FormError error={error} />
      <div className="row">
        <button type="button" className="btn btn-outlined" onClick={() => void run(() => openOffer(orgId, offer.id), 'open')}>
          {ht.myOfferOpen}
        </button>
        {status === 'WAITING' && !lapsed && (
          <>
            <button type="button" className="btn btn-filled" onClick={() => setAnswering({ offer, decision: 'ACCEPT' })}>
              {ht.myOfferAccept}
            </button>
            <button type="button" className="btn btn-text" onClick={() => setAnswering({ offer, decision: 'DECLINE' })}>
              {ht.myOfferDecline}
            </button>
          </>
        )}
      </div>
      {answering && (
        <AnswerDialog
          answering={answering}
          onClose={() => setAnswering(null)}
          onDone={() => {
            offers.reload();
            // Accepting is one of the joining items: the shared self-onboarding status reads again.
            onboardingChanged();
          }}
        />
      )}
    </section>
  );
}
