// Payments & refunds (Operations → Members): payments received at the branch, refunds through Razorpay or at the counter.
import { PageTitle } from '../../shared/pageTitle';
import { useId, useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { errorText } from '../../data/api';
import {
  branchPayments,
  branchPaymentsPage,
  checkRefund,
  depositAccount,
  depositLeft,
  type Payment,
  type PaymentView,
  refundable,
  type RefundInput,
  refundLimitAt,
  refundPayment,
  requestRefund,
  waitingRefunds,
} from '../../data/billing';
import { label } from '../../data/common';
import { paths } from '../../paths';
import { money, toMinor, when } from '../../shared/format';
import { EmptyState, ErrorState, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { lt } from '../../strings/library';
import { Dialog, DialogActions, FormError, SelectField, TextField } from '../components/Dialog';
import { NeedBranch, Notice, TabPanel, Tabs } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { WaitingRefunds } from './RefundApprovals';
import type { Sheet } from '../../shared/xlsx';
import { ft } from '../../strings/files';
import { ExportMenu } from '../components/ExportMenu';
import { collectPages, exportName, inRupees, stampOf } from '../exports';
import { PaymentPapers } from './papers';

/** "UPI", "Razorpay link"… */
export const methodLabel = (m: string) => lt.paymentMethods[m] ?? label(m.replace(/^(OFFLINE|ONLINE)_/, ''));
/** Refund status in words: always text, never colour alone. */
export const RefundBadge = makeStatusBadge<string>({ SUCCESS: 'ok', PENDING: 'info', PROCESSING: 'info', FAILED: 'danger', NEEDS_ATTENTION: 'warn' }, (s) => lt.refundStatus[s] ?? label(s));

const viewName = (view: PaymentView) => ({ RECEIVED: lt.paymentsReceived, ATTENTION: lt.paymentsAttention, REFUNDS: lt.paymentsRefunds })[view];

/** The payments a tab lists, as a sheet: received (or needing attention) with what was refunded, or the refunds. */
export function paymentSheet(view: PaymentView, rows: Payment[]): Sheet {
  const name = viewName(view);
  if (view === 'REFUNDS')
    return {
      name,
      rows: [
        [ft.date, ft.memberCode, ft.memberName, ft.amount, ft.depositPart, ft.method, ft.reference, ft.status, ft.note, ft.reason, ft.recordedBy],
        ...rows.map((p) => [
          stampOf(p.at),
          p.memberCode ?? '',
          p.memberName ?? '',
          inRupees(p.amountMinor),
          inRupees(p.depositMinor),
          methodLabel(p.method),
          p.reference ?? '',
          lt.refundStatus[p.status] ?? label(p.status),
          p.failure || p.note || '',
          p.reason ?? '',
          p.recordedByEmail ?? '',
        ]),
      ],
    };
  return {
    name,
    rows: [
      [ft.date, ft.memberCode, ft.memberName, ft.paidFor, ft.method, ft.reference, ft.amount, ft.refunded, ft.status, ft.note],
      ...rows.map((p) => [
        stampOf(p.at),
        p.memberCode ?? '',
        p.memberName ?? '',
        p.lines.map((l) => label(l.type)).join(' + '),
        methodLabel(p.method),
        p.reference ?? '',
        inRupees(p.amountMinor),
        inRupees(p.refundedMinor),
        label(p.status),
        p.status === 'NEEDS_ATTENTION' ? (p.note ?? '') : '',
      ]),
    ],
  };
}

/**
 * Refunds (part of) a payment. A Razorpay payment goes back through Razorpay
 * (to the member's card, UPI or bank, from the branch's Razorpay balance); a
 * counter payment is refunded at the counter and recorded with how.
 */
export function RefundDialog({ orgId, payment, memberName, onClose, onDone }: { orgId: string; payment: Payment; memberName?: string; onClose: () => void; onDone: (msg: string) => void }) {
  const online = !!payment.gateway?.paymentId;
  const left = refundable(payment);
  const depositPart = depositLeft(payment);
  const account = useAsync(() => (depositPart > 0 ? depositAccount(orgId, payment.memberId) : Promise.resolve(null)), [orgId, payment.memberId, depositPart]);
  // Above the limit at the payment's branch the refund is asked for, and someone else approves it (D40).
  const limit = useAsync(() => refundLimitAt(orgId, payment.branchId), [orgId, payment.branchId]);
  const maxDeposit = Math.min(depositPart, account.data?.balanceMinor ?? 0);
  const [amount, setAmount] = useState(String(left / 100));
  const [fromDeposit, setFromDeposit] = useState('0');
  const [method, setMethod] = useState<RefundInput['method']>(online ? 'RAZORPAY' : 'OFFLINE_CASH');
  const [reference, setReference] = useState('');
  const [speed, setSpeed] = useState<RefundInput['speed']>('normal');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One id per dialog: a retry after a network error can't refund twice.
  const [requestId] = useState(() => crypto.randomUUID());

  const amountMinor = toMinor(amount);
  const depositMinor = fromDeposit.trim() ? toMinor(fromDeposit) : 0;
  const limitMinor = limit.data ?? null;
  // The limit is for all the refunds on the payment together (as the server counts them).
  const refundedBefore = payment.refundedMinor ?? 0;
  const needsApproval = limitMinor !== null && Number.isFinite(amountMinor) && refundedBefore + amountMinor > limitMinor;
  // A UPI or bank transfer asked for is sent only once approved: the approver gives its reference then.
  const needsReference = method !== 'RAZORPAY' && method !== 'OFFLINE_CASH' && !needsApproval;
  const errors = {
    amount: !Number.isFinite(amountMinor) || amountMinor < 100 ? lt.refundMin : amountMinor > left ? lt.refundMax(money(left)) : undefined,
    deposit:
      !Number.isFinite(depositMinor) || depositMinor < 0
        ? lt.refundMin
        : depositMinor > Math.min(maxDeposit, amountMinor || 0)
          ? lt.refundDepositMax(money(Math.min(maxDeposit, amountMinor || 0)))
          : undefined,
    reference: needsReference && reference.trim().length < 4 ? lt.refundReferenceNeeded : undefined,
    reason: reason.trim().length < 3 ? t.required : undefined,
  };
  const e = (k: keyof typeof errors) => (touched ? errors[k] : undefined);

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setTouched(true);
    if (Object.values(errors).some(Boolean) || busy || limit.loading) return;
    setBusy(true);
    setError(null);
    try {
      const input: RefundInput = { orgId, paymentId: payment.id, amountMinor, depositMinor, method, reference: needsReference ? reference.trim() : '', speed, reason: reason.trim() };
      const who = memberName ?? payment.memberCode ?? '';
      if (needsApproval) {
        await requestRefund(input, requestId);
        onDone(lt.refundAsked(money(amountMinor), who));
        onClose();
        return;
      }
      const r = await refundPayment(input, requestId);
      onDone(r.status === 'PENDING' ? lt.refundPending(money(r.amountMinor), who) : lt.refundDone(money(r.amountMinor), who, r.gatewayRefundId));
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={lt.refundTitle} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        <dl className="facts">
          <dt>{lt.memberCol}</dt>
          <dd>{memberName ? `${memberName} · ${payment.memberCode ?? ''}` : payment.memberCode}</dd>
          <dt>{lt.refundPaid}</dt>
          <dd>
            {money(payment.amountMinor)} · {when(payment.at)} · {methodLabel(payment.method)}
          </dd>
          {(payment.refundedMinor ?? 0) > 0 && (
            <>
              <dt>{lt.refundedSoFar}</dt>
              <dd>{money(payment.refundedMinor ?? 0)}</dd>
            </>
          )}
        </dl>
        <p className="muted small">{online ? lt.refundOnlineHint : lt.refundCounterHint}</p>
        <div className="form-grid">
          <TextField label={lt.refundAmount} value={amount} onChange={setAmount} hint={lt.refundLeft(money(left))} error={e('amount')} />
          {depositPart > 0 && (
            <TextField
              label={lt.refundFromDeposit}
              value={fromDeposit}
              onChange={setFromDeposit}

              hint={account.loading ? t.loading : lt.refundDepositHint(money(maxDeposit))}
              error={e('deposit')}
            />
          )}
          {online ? (
            <SelectField
              label={lt.refundSpeed}
              value={speed}
              onChange={setSpeed}
              options={[
                { value: 'normal', label: lt.refundSpeedNormal },
                { value: 'optimum', label: lt.refundSpeedInstant },
              ]}
            />
          ) : (
            <>
              <SelectField
                label={lt.method}
                value={method}
                onChange={setMethod}
                options={(['OFFLINE_CASH', 'OFFLINE_UPI', 'OFFLINE_BANK_TRANSFER'] as const).map((m) => ({ value: m, label: methodLabel(m) }))}
              />
              {needsReference && <TextField label={lt.reference} value={reference} onChange={setReference} error={e('reference')} />}
            </>
          )}
        </div>
        <TextField label={lt.refundReason} value={reason} onChange={setReason} error={e('reason')} />
        {needsApproval && (
          <Notice tone="warn">
            {refundedBefore > 0 ? lt.refundNeedsApprovalTotal(money(limitMinor), money(refundedBefore)) : lt.refundNeedsApproval(money(limitMinor))}
            {method === 'OFFLINE_UPI' || method === 'OFFLINE_BANK_TRANSFER' ? ` ${lt.refundTransferOnApproval}` : ''}
          </Notice>
        )}
        <FormError error={error ?? limit.error} />
        <DialogActions
          busy={busy}
          disabled={limit.loading}
          submitLabel={Number.isFinite(amountMinor) && amountMinor > 0 ? (needsApproval ? lt.refundAskSubmit : lt.refundSubmit)(money(amountMinor)) : lt.refundTitle}
          onCancel={onClose}
        />
      </form>
    </Dialog>
  );
}

function BranchPayments({ orgId, branchId }: { orgId: string; branchId: string }) {
  const { claims } = useAuth();
  const { branchName } = useWorkspace();
  const canRefund = can(claims, 'payments.refund', orgId, branchId);
  const [view, setView] = useState<PaymentView | 'WAITING'>('RECEIVED');
  const tabsId = useId();
  const list = useAsync(() => (view === 'WAITING' ? Promise.resolve([]) : branchPayments(orgId, branchId, view)), [orgId, branchId, view]);
  const attention = useAsync(() => branchPayments(orgId, branchId, 'ATTENTION'), [orgId, branchId]);
  const waiting = useAsync(() => waitingRefunds(orgId, branchId), [orgId, branchId]);
  const limit = useAsync(() => refundLimitAt(orgId, branchId), [orgId, branchId]);
  const [refunding, setRefunding] = useState<Payment | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = () => {
    list.reload();
    attention.reload();
    waiting.reload();
  };
  const openAttention = (attention.data ?? []).filter((p) => refundable(p) > 0).length;

  const check = async (p: Payment) => {
    setChecking(p.id);
    setError(null);
    try {
      const r = await checkRefund(orgId, p.id);
      setNotice(lt.refundChecked(lt.refundStatus[r.status] ?? r.status));
      list.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setChecking(null);
    }
  };

  const rows = list.data ?? [];
  return (
    <>
      <Tabs
        idBase={tabsId}
        value={view}
        onChange={(v) => {
          setView(v);
          setError(null);
        }}
        tabs={[
          { value: 'RECEIVED', label: lt.paymentsReceived },
          { value: 'ATTENTION', label: lt.paymentsAttention, count: openAttention || undefined },
          { value: 'REFUNDS', label: lt.paymentsRefunds },
          { value: 'WAITING', label: lt.paymentsWaiting, count: waiting.data?.length || undefined },
        ]}
      />
      <TabPanel idBase={tabsId} value={view}>
        {notice && <Notice tone="ok">{notice}</Notice>}
        <FormError error={error} />
        {view === 'WAITING' && (
          <WaitingRefunds
            orgId={orgId}
            branchId={branchId}
            list={waiting}
            limitMinor={limit.data ?? null}
            onChanged={(msg) => {
              setNotice(msg);
              reload();
            }}
          />
        )}
        {view === 'ATTENTION' && <p className="muted small">{lt.paymentsAttentionHint}</p>}
        {/* The file holds every payment of this tab, not only the latest ones listed: read again, page by page, up to the cap. */}
        {view !== 'WAITING' && !list.loading && rows.length > 0 && (
          <div className="toolbar">
            <div className="list-actions">
              <ExportMenu
                what={`${lt.paymentsTitle}: ${viewName(view)}`}
                build={async () => {
                  const { items, capped } = await collectPages<Payment>((after, size) => branchPaymentsPage(orgId, branchId, view, after, size));
                  const baseName = exportName(view === 'REFUNDS' ? 'refunds' : view === 'ATTENTION' ? 'payments-attention' : 'payments', branchName(branchId));
                  return { baseName, sheet: paymentSheet(view, items), capped };
                }}
              />
            </div>
          </div>
        )}
        {view === 'WAITING' ? null : list.loading ? (
          <SkeletonRows rows={5} />
        ) : list.error ? (
          <ErrorState message={list.error} onRetry={list.reload} />
        ) : !rows.length ? (
          <EmptyState icon="payments" title={view === 'REFUNDS' ? lt.refundsEmpty : view === 'ATTENTION' ? lt.attentionEmpty : lt.paymentsEmpty} message="" />
        ) : view === 'REFUNDS' ? (
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{lt.date}</th>
                  <th scope="col">{lt.memberCol}</th>
                  <th scope="col">{lt.amountCol}</th>
                  <th scope="col">{lt.method}</th>
                  <th scope="col">{lt.status}</th>
                  <th scope="col">{lt.refundReason}</th>
                  <th scope="col">
                    <span className="sr-only">{lt.actionsCol}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td className="nowrap">{when(p.at)}</td>
                    <td>
                      <Link to={paths.adminMember(p.memberId)}>{p.memberName ?? p.memberCode}</Link>
                      <div className="muted small mono">{p.memberCode}</div>
                    </td>
                    <td className="nowrap">
                      {money(p.amountMinor)}
                      {(p.depositMinor ?? 0) > 0 && <div className="muted small">{lt.refundInclDeposit(money(p.depositMinor ?? 0))}</div>}
                    </td>
                    <td>
                      {methodLabel(p.method)}
                      {p.reference && <div className="muted small mono">{p.reference}</div>}
                    </td>
                    <td>
                      <RefundBadge status={p.status} />
                      {(p.failure || p.note) && <div className="muted small">{p.failure || p.note}</div>}
                    </td>
                    <td>
                      {p.reason}
                      {p.recordedByEmail && <div className="muted small">{p.recordedByEmail}</div>}
                    </td>
                    <td className="cell-actions">
                      <PaymentPapers orgId={orgId} payment={p} />
                      {p.method === 'RAZORPAY' && ['PROCESSING', 'PENDING'].includes(p.status) && (
                        <button type="button" className="btn btn-text" disabled={checking === p.id} onClick={() => void check(p)}>
                          {checking === p.id ? t.loading : lt.refundCheck}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        ) : (
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{lt.date}</th>
                  <th scope="col">{lt.memberCol}</th>
                  <th scope="col">{lt.paidFor}</th>
                  <th scope="col">{lt.method}</th>
                  <th scope="col">{lt.amountCol}</th>
                  <th scope="col">
                    <span className="sr-only">{lt.actionsCol}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const left = refundable(p);
                  const refunded = p.refundedMinor ?? 0;
                  return (
                    <tr key={p.id}>
                      <td className="nowrap">{when(p.at)}</td>
                      <td>
                        <Link to={paths.adminMember(p.memberId)} className="mono">
                          {p.memberCode}
                        </Link>
                      </td>
                      <td>
                        {p.lines.map((l) => label(l.type)).join(' + ')}
                        {p.status === 'NEEDS_ATTENTION' && <div className="muted small">{p.note}</div>}
                      </td>
                      <td>
                        {methodLabel(p.method)}
                        {p.reference && <div className="muted small mono">{p.reference}</div>}
                      </td>
                      <td className="nowrap">
                        {money(p.amountMinor)}
                        {refunded > 0 && <div className="muted small">{left > 0 ? lt.refundedPart(money(refunded)) : lt.refundedAll}</div>}
                      </td>
                      <td className="cell-actions">
                        <PaymentPapers orgId={orgId} payment={p} />
                        {canRefund && left > 0 && (
                          <button type="button" className="btn btn-outlined" onClick={() => setRefunding(p)}>
                            {lt.refundAction}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
        {refunding && (
          <RefundDialog
            orgId={orgId}
            payment={refunding}
            onClose={() => setRefunding(null)}
            onDone={(msg) => {
              setNotice(msg);
              reload();
            }}
          />
        )}
      </TabPanel>
    </>
  );
}

export function PaymentsPage() {
  const { org, branch } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{lt.paymentsTitle}</PageTitle>
        <p className="muted">{lt.paymentsIntro(branch?.name ?? '')}</p>
      </header>
      <NeedBranch>{(branchId) => <BranchPayments orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}
