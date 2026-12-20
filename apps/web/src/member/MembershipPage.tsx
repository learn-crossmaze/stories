import { type RefObject, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { ApiError, errorText } from '../data/api';
import { DURATION_LABELS, type Duration, label, PER_PERIOD, planWithOption } from '../data/common';
import {
  cancelUnpaid,
  checkOnlinePayment,
  currentTerm,
  downloadMyInvoice,
  downloadMyReceipt,
  type Membership,
  type MyPayment,
  type MyPlan,
  myUpgradeQuote,
  pendingSubscription,
  startOnlinePayment,
  subscribeToPlan,
  upgradeMyPlan,
} from '../data/me';
import { useAction } from '../shared/Dialog';
import { useAsync } from '../shared/useAsync';
import { PendingUpgrade, UpgradeChooser } from '../shared/Upgrade';
import { day, money } from '../shared/format';
import { Badge, TableWrap } from '../shared/ui';
import { t } from '../strings';
import { mt } from '../strings/member';
import { AddChild } from './JoinMembership';
import { useMemberData } from './memberData';
import { Page, WithMembership, PlanBadge } from './common';

// Plan, renewal, online payment and payment history.

/** The newest payment page still open for this membership (to go back to it after leaving it). */
const openPaymentUrl = (m: Membership) =>
  [...m.paymentRequests].filter((r) => r.url && Date.parse(r.expiresAt) > Date.now()).sort((a, b) => b.expiresAt.localeCompare(a.expiresAt))[0]?.url ?? null;

/**
 * A payment's receipt (money received; money that couldn't be applied has one when it was numbered), its tax invoice
 * where one was issued, a refund's credit note.
 */
function Papers({ m, p }: { m: Membership; p: MyPayment }) {
  const action = useAction();
  const receipt = p.direction === 'IN' && (p.status === 'SUCCESS' || (p.status === 'NEEDS_ATTENTION' && !!p.receipt));
  const invoice = p.direction === 'IN' ? p.invoice : null;
  const credit = p.direction === 'OUT' ? p.creditNote : null;
  if (!receipt && !invoice && !credit) return null;
  return (
    <span className="paper-links">
      {receipt && (
        <button type="button" className="btn btn-text" disabled={action.busy} aria-label={p.receipt ? t.meReceiptOf(p.receipt.number) : undefined} onClick={() => void action.run(() => downloadMyReceipt(m, p.id))}>
          {t.meReceipt}
        </button>
      )}
      {invoice && (
        <button type="button" className="btn btn-text" disabled={action.busy} aria-label={t.meInvoiceOf(invoice.number)} onClick={() => void action.run(() => downloadMyInvoice(m, invoice.invoiceId))}>
          {t.meInvoice}
        </button>
      )}
      {credit && (
        <button type="button" className="btn btn-text" disabled={action.busy} aria-label={t.meCreditNoteOf(credit.number)} onClick={() => void action.run(() => downloadMyInvoice(m, credit.invoiceId))}>
          {t.meCreditNote}
        </button>
      )}
      {action.error && (
        <span className="field-error" role="alert">
          {action.error}
        </span>
      )}
    </span>
  );
}

/** Upgrade mid-term: the credit for the days left and the price of each bigger plan today. */
function UpgradeSection({ m, busy, onUpgrade }: { m: Membership; busy: boolean; onUpgrade: Parameters<typeof UpgradeChooser>[0]['onUpgrade'] }) {
  const quote = useAsync(() => myUpgradeQuote(m), [m.orgId, m.memberId, m.subscriptions.length]);
  // Nothing to offer (already on the biggest plan, or the term is about to end): stay out of the way.
  if (quote.loading || quote.error || !quote.data || !quote.data.options.length) return null;
  return (
    <section className="card upgrade-card" aria-labelledby="upgrade-title">
      <h2 id="upgrade-title">{t.upTitle}</h2>
      <p className="muted">{t.upIntro}</p>
      <UpgradeChooser quote={quote.data} busy={busy} onUpgrade={onUpgrade} />
    </section>
  );
}

export function MembershipPage() {
  return (
    <Page title={t.navMembership}>
      <WithMembership>{(m) => <MembershipBody m={m} />}</WithMembership>
    </Page>
  );
}

function MembershipBody({ m }: { m: Membership }) {
  const { overview } = useMemberData();
  const term = currentTerm(m);
  const pending = pendingSubscription(m);
  // The plan (and how often to pay) a visitor picked on the website's Plans page: ?plan=<id>&d=<duration>.
  const [params] = useSearchParams();
  const picked = params.get('plan');
  const pickedDuration = params.get('d') as Duration | null;
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const act = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg({ tone: 'ok', text: ok });
      overview.reload();
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  // Online payment. The payment page's address arrives after a server call, and a browser (phones especially)
  // blocks a new tab opened then, as it's no longer the member's own tap. So the member gets a link to tap instead,
  // which always opens. Razorpay doesn't send them back here: they return to this tab themselves, and we check.
  const [payUrl, setPayUrl] = useState<string | null>(null);
  const shownUrl = payUrl ?? openPaymentUrl(m);
  const pay = (subscriptionId: string) =>
    act('pay', async () => {
      const r = await startOnlinePayment(m, subscriptionId);
      if (!r.url) throw new ApiError(mt.payNoLink, 'NO_PAYMENT_LINK');
      setPayUrl(r.url);
      setMsg({ tone: 'ok', text: mt.payReady });
    });
  const check = async (subscriptionId: string) => {
    setBusy('check');
    setMsg(null);
    try {
      const r = await checkOnlinePayment(m, subscriptionId);
      setMsg(r.paid ? { tone: 'ok', text: t.mePaid } : { tone: 'error', text: t.meNotPaidYet });
      if (r.paid) {
        setPayUrl(null);
        overview.reload();
      }
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  // Back from the payment page (this tab shown again, or the page opened afresh): check quietly, once each time.
  const hasRequest = !!payUrl || m.paymentRequests.length > 0;
  useEffect(() => {
    if (!pending || !hasRequest) return;
    const quietCheck = () =>
      void checkOnlinePayment(m, pending.id).then(
        (r) => {
          if (!r.paid) return;
          setPayUrl(null);
          setMsg({ tone: 'ok', text: t.mePaid });
          overview.reload();
        },
        () => undefined,
      );
    const onVisible = () => document.visibilityState === 'visible' && quietCheck();
    quietCheck();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', quietCheck);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', quietCheck);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending?.id, hasRequest]);
  // The plan picked on the website is scrolled into view once, not on every render.
  const revealed = useRef(false);

  return (
    <>
      {msg && (
        <p className={msg.tone === 'ok' ? 'notice notice-ok' : 'notice notice-error'} role={msg.tone === 'ok' ? 'status' : 'alert'}>
          {msg.text}
        </p>
      )}

      <section className="card member-card">
        <div className="member-card-head">
          <div>
            <h2>{term ? planWithOption(term.planSnapshot) : t.meNoPlan}</h2>
            <p className="muted">
              {term
                ? t.meTerm(day(term.startAt), day(term.endAt))
                : m.member.renewalDueAt
                  ? t.meEndedOn + ' ' + day(m.member.renewalDueAt)
                  : t.meNeverSubscribed}
            </p>
          </div>
          <PlanBadge m={m} />
        </div>
        {term && <p className="muted small">{t.meTermDetail(term.planSnapshot.maxSimultaneousBooks)}</p>}
      </section>

      {pending && (
        <section className="card pay-card">
          <h2>{t.meCompletePayment}</h2>
          <p>{t.mePendingFor(planWithOption(pending.planSnapshot))}</p>
          {pending.kind === 'UPGRADE' && pending.upgrade ? (
            <PendingUpgrade upgrade={pending.upgrade} planName={planWithOption(pending.planSnapshot)} amountDue={pending.amountDue} partnerName={pending.partner?.name} />
          ) : (
            <dl className="facts">
              <dt>{t.meFee}</dt>
              <dd>{money(pending.amountDue.subscriptionMinor)}</dd>
              {pending.amountDue.depositMinor > 0 && (
                <>
                  <dt>{t.meDepositTopUp}</dt>
                  <dd>{money(pending.amountDue.depositMinor)}</dd>
                </>
              )}
              <dt>{t.meTotal}</dt>
              <dd>
                <strong>{money(pending.amountDue.totalMinor)}</strong>
              </dd>
            </dl>
          )}
          <div className="row">
            {m.branch.onlinePayments ? (
              <>
                {shownUrl ? (
                  <a className="btn btn-filled" href={shownUrl} target="_blank" rel="noopener noreferrer">
                    {payUrl ? mt.payOpen : mt.payOpenAgain} <span className="sr-only">{mt.payOpensNewTab}</span>
                  </a>
                ) : (
                  <button type="button" className="btn btn-filled" disabled={busy !== null} onClick={() => void pay(pending.id)}>
                    {busy === 'pay' ? mt.payPreparing : t.mePayOnline}
                  </button>
                )}
                {hasRequest && (
                  <button type="button" className="btn btn-outlined" disabled={busy !== null} onClick={() => void check(pending.id)}>
                    {busy === 'check' ? t.saving : t.meIHavePaid}
                  </button>
                )}
              </>
            ) : (
              <p className="muted">{t.mePayAtCounter(m.branch.name)}</p>
            )}
            <button type="button" className="btn btn-text" disabled={busy !== null} onClick={() => void act('cancel', () => cancelUnpaid(m, pending.id))}>
              {t.meChooseAnother}
            </button>
          </div>
        </section>
      )}

      {!pending && term && m.member.status === 'ACTIVE' && (
        <UpgradeSection m={m} busy={busy === 'upgrade'} onUpgrade={(o) => void act('upgrade', () => upgradeMyPlan(m, o), t.upCreated)} />
      )}

      {!pending && (
        <section className="section">
          <h2>{term ? t.meRenewOrChange : t.meChoosePlan}</h2>
          {!m.plans.length ? (
            <p className="muted">{t.meNoPlans}</p>
          ) : (
            <ul className="plan-grid">
              {m.plans.map((p) => (
                <PlanCard
                  key={p.id}
                  plan={p}
                  picked={p.id === picked}
                  initialDuration={p.id === picked ? pickedDuration : null}
                  revealed={revealed}
                  busy={busy === p.id}
                  disabled={busy !== null || m.member.status !== 'ACTIVE'}
                  onChoose={(duration) => void act(p.id, () => subscribeToPlan(m, p.id, duration))}
                />
              ))}
            </ul>
          )}
          {term && <p className="muted small">{t.meRenewWindow}</p>}
        </section>
      )}

      <section className="section">
        <h2>{t.mePayments}</h2>
        {!m.payments.length ? (
          <p className="muted">{t.meNoPayments}</p>
        ) : (
          <TableWrap label={t.mePayments}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t.meDate}</th>
                  <th scope="col">{t.meFor}</th>
                  <th scope="col">{t.meMethod}</th>
                  <th scope="col">{t.meAmount}</th>
                  <th scope="col">{t.mePapers}</th>
                </tr>
              </thead>
              <tbody>
                {m.payments.map((p) => (
                  <tr key={p.id}>
                    <td className="nowrap">{day(p.at)}</td>
                    <td>{p.lines.map((l) => label(l.type)).join(' + ')}</td>
                    <td>{mt.methods[p.method] ?? label(p.method)}</td>
                    <td className="nowrap">
                      {p.direction === 'OUT' ? '−' : ''}
                      {money(p.amountMinor)}
                    </td>
                    <td>
                      <Papers m={m} p={p} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </section>

      <section className="section">
        <h2>{t.meSubscriptionHistory}</h2>
        {!m.subscriptions.length ? (
          <p className="muted">{t.meNeverSubscribed}</p>
        ) : (
          <ul className="plain-list">
            {m.subscriptions.map((s) => (
              <li key={s.id}>
                <span>
                  <strong>{planWithOption(s.planSnapshot)}</strong> <span className="muted small">{label(s.kind)}</span>
                </span>
                <span className="muted small">
                  {label(s.status === 'PENDING_PAYMENT' ? 'AWAITING_PAYMENT' : s.status)}
                  {s.startAt && s.endAt ? ` · ${day(s.startAt)} – ${day(s.status === 'UPGRADED' && s.endedAt ? s.endedAt : s.endAt)}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="section">
        <h2>{t.meDeposit}</h2>
        <p>{m.deposit ? t.meDepositHeld(money(m.deposit.balanceMinor)) : t.meNoDeposit}</p>
        {!!m.ledger.length && (
          <ul className="plain-list">
            {m.ledger.map((e) => (
              <li key={e.id}>
                <span>
                  {label(e.type.replace(/^DEPOSIT_/, ''))} <span className="muted small">{e.reason}</span>
                </span>
                <span className="muted small nowrap">
                  {day(e.at)} · {e.deltaMinor < 0 ? '−' : '+'}
                  {money(Math.abs(e.deltaMinor))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <AddChild member={m} />
    </>
  );
}

/** A plan with its billing options: the member picks how often to pay, then chooses the plan. */
function PlanCard({
  plan,
  picked = false,
  initialDuration = null,
  revealed,
  busy,
  disabled,
  onChoose,
}: {
  plan: MyPlan;
  picked?: boolean;
  initialDuration?: Duration | null;
  /** Set once the picked plan has been scrolled into view, so it happens once per visit to the page. */
  revealed: RefObject<boolean>;
  busy: boolean;
  disabled: boolean;
  onChoose: (duration: Duration) => void;
}) {
  const [pick, setPick] = useState<Duration>(
    plan.options.some((o) => o.duration === initialDuration) ? initialDuration! : (plan.options[0]?.duration ?? 'MONTHLY'),
  );
  const chosen = plan.options.find((o) => o.duration === pick) ?? plan.options[0];
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!picked || revealed.current) return;
    revealed.current = true;
    ref.current?.scrollIntoView?.({ block: 'center' });
  }, [picked, revealed]);
  return (
    <li
      ref={ref}
      className={picked ? 'plan-card is-picked' : 'plan-card'}
      aria-label={picked ? `${plan.name}, ${t.mePickedOnWebsite}` : undefined}
    >
      {picked && <span className="picked-note small">{t.mePickedOnWebsite}</span>}
      <strong>{plan.name}</strong>
      {plan.options.length > 1 ? (
        <fieldset className="choices">
          <legend className="small">{t.meHowOften}</legend>
          {plan.options.map((o) => (
            <label key={o.duration} className="check">
              <input type="radio" name={`opt-${plan.id}`} checked={pick === o.duration} onChange={() => setPick(o.duration)} />
              {DURATION_LABELS[o.duration]} · {money(o.priceMinor)}
              {o.discountLabel && <Badge tone="ok">{o.discountLabel}</Badge>}
            </label>
          ))}
        </fieldset>
      ) : null}
      {chosen && (
        <span className="plan-price">
          {money(chosen.priceMinor)} <span className="muted small">/ {PER_PERIOD[chosen.duration]}</span>
        </span>
      )}
      {chosen && chosen.priceMinor < chosen.listPriceMinor && (
        <span className="muted small">
          {t.meWasPrice(money(chosen.listPriceMinor))}
          {chosen.discountLabel ? ` · ${chosen.discountLabel}` : ''}
        </span>
      )}
      <span className="small">{t.meBooksAtATime(plan.maxSimultaneousBooks)}</span>
      <span className="muted small">{t.meRefundableDeposit(money(plan.depositMinor))}</span>
      {plan.description && <span className="muted small">{plan.description}</span>}
      <button type="button" className="btn btn-filled" disabled={disabled || !chosen} onClick={() => chosen && onChoose(chosen.duration)}>
        {busy ? t.saving : t.meChoose}
      </button>
    </li>
  );
}
