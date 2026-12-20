// The member area's shop (docs/SHOP.md): what the member's branch sells, ordering and paying online (the items are
// held while the member pays), collecting at the branch or with the next home delivery, and the member's orders.
// Server: functions/src/shop/member.ts.
import { useEffect, useState } from 'react';

import { errorText } from '../data/api';
import type { Membership } from '../data/me';
import { cancelMyOrder, checkOrder, type Fulfilment, myOrders, payOrder, placeOrder, type ShopOrder, shopItems } from '../data/shop';
import { confirmAsk } from '../shared/askHost';
import { money, when } from '../shared/format';
import { EmptyState, ErrorState, SkeletonRows } from '../shared/ui';
import { useAsync } from '../shared/useAsync';
import { t } from '../strings';
import { mt } from '../strings/member';
import { sh } from '../strings/shop';
import { Page, WithMembership } from './common';

export const shopOn = (m: Membership) => !!m.branch.modules?.shop;
const MAX_QTY = 10;

function ShopBody({ m }: { m: Membership }) {
  const items = useAsync(() => shopItems(m.orgId, m.memberId), [m.orgId, m.memberId]);
  const orders = useAsync(() => myOrders(m.orgId, m.memberId), [m.orgId, m.memberId]);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [fulfilment, setFulfilment] = useState<Fulfilment>('COLLECT');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  // The payment page's address arrives after a server call: a link to tap (a new tab opened then is blocked).
  const [pay, setPay] = useState<{ orderId: string; url: string } | null>(null);
  const online = m.branch.modules?.onlinePayments !== false && m.branch.onlinePayments;
  const delivers = !!m.branch.modules?.deliveries && !!m.branch.delivery?.enabled;
  const chosen = (items.data ?? []).filter((i) => (qty[i.id] ?? 0) > 0);
  const total = chosen.reduce((s, i) => s + i.priceMinor * (qty[i.id] ?? 0), 0);
  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const startPay = (orderId: string) =>
    act(`pay-${orderId}`, async () => {
      const r = await payOrder(m.orgId, orderId);
      setPay({ orderId, url: r.url });
      setMsg({ tone: 'ok', text: sh.payHint });
    });
  const order = () =>
    act('order', async () => {
      const r = await placeOrder(
        m.orgId,
        m.memberId,
        chosen.map((i) => ({ itemId: i.id, qty: qty[i.id] })),
        fulfilment,
      );
      setQty({});
      orders.reload();
      const p = await payOrder(m.orgId, r.shopOrderId);
      setPay({ orderId: r.shopOrderId, url: p.url });
      setMsg({ tone: 'ok', text: sh.payHint });
    });
  const check = (orderId: string, quiet = false) =>
    checkOrder(m.orgId, orderId).then(
      (o) => {
        if (o.status !== 'PLACED') {
          setPay(null);
          setMsg({ tone: 'ok', text: sh.paidThanks(o.number) });
          orders.reload();
          items.reload();
        } else if (!quiet) setMsg({ tone: 'error', text: sh.notPaidYet });
      },
      (e) => !quiet && setMsg({ tone: 'error', text: errorText(e) }),
    );
  const cancel = async (o: ShopOrder) => {
    if (!(await confirmAsk({ title: sh.cancelMine, message: sh.cancelMineAsk, confirmLabel: sh.cancelMine, danger: true }))) return;
    await act(`cancel-${o.id}`, async () => {
      await cancelMyOrder(m.orgId, o.id);
      if (pay?.orderId === o.id) setPay(null);
      setMsg({ tone: 'ok', text: sh.cancelledMine });
      orders.reload();
      items.reload();
    });
  };
  // Back from the payment page (this tab shown again): look for the payment quietly.
  const waiting = pay?.orderId ?? null;
  useEffect(() => {
    if (!waiting) return;
    const quiet = () => void check(waiting, true);
    const onVisible = () => document.visibilityState === 'visible' && quiet();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', quiet);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', quiet);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  return (
    <>
      {msg && (
        <p className={msg.tone === 'ok' ? 'notice notice-ok' : 'field-error'} role="status">
          {msg.text}
        </p>
      )}
      {pay && (
        <p className="row">
          <a className="btn btn-filled" href={pay.url} target="_blank" rel="noopener noreferrer">
            {mt.payOpen} <span className="sr-only">{mt.payOpensNewTab}</span>
          </a>
          <button type="button" className="btn btn-outlined" disabled={busy !== null} onClick={() => void check(pay.orderId)}>
            {t.meIHavePaid}
          </button>
        </p>
      )}
      {!online && <p className="muted">{sh.onlinePaymentsOff}</p>}
      <section className="section" aria-labelledby="shop-items">
        <h2 id="shop-items">{sh.itemsLabel}</h2>
        {items.loading && !items.data ? (
          <SkeletonRows rows={3} />
        ) : items.error && !items.data ? (
          <ErrorState message={items.error} onRetry={items.reload} />
        ) : !items.data?.length ? (
          <EmptyState icon="store" title={sh.memberNone} message={sh.memberNoneHint} />
        ) : (
          <ul className="plain-list">
            {items.data.map((i) => (
              <li key={i.id}>
                <span>
                  <strong>{i.name}</strong> · {money(i.priceMinor)}
                  <span className="muted small">
                    {' '}
                    · {sh.left(i.left)}
                    {i.description ? ` · ${i.description}` : ''}
                  </span>
                </span>
                {online && i.left > 0 && (
                  <label className="row">
                    <span className="sr-only">{sh.qtyFor(i.name)}</span>
                    <select value={qty[i.id] ?? 0} onChange={(e) => setQty((q) => ({ ...q, [i.id]: Number(e.target.value) }))} aria-label={sh.qtyFor(i.name)}>
                      {Array.from({ length: Math.min(i.left, MAX_QTY) + 1 }, (_, k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {online && (items.data?.length ?? 0) > 0 && (
        <section className="card section" aria-labelledby="shop-basket">
          <h2 id="shop-basket">{sh.basket}</h2>
          {!chosen.length ? (
            <p className="muted">{sh.basketEmpty}</p>
          ) : (
            <>
              <p>
                {sh.lines(chosen.map((i) => ({ name: i.name, qty: qty[i.id] })))} · <strong>{money(total)}</strong>
              </p>
              <fieldset className="choices">
                <legend>{sh.howGet}</legend>
                {(['COLLECT', 'DELIVERY'] as const)
                  .filter((f) => f === 'COLLECT' || delivers)
                  .map((f) => (
                    <label key={f} className="check">
                      <input type="radio" name="fulfilment" checked={fulfilment === f} onChange={() => setFulfilment(f)} /> {sh.fulfilment[f]}
                    </label>
                  ))}
              </fieldset>
              <button type="button" className="btn btn-filled" disabled={busy !== null} onClick={() => void order()}>
                {busy === 'order' ? sh.placing : sh.placeOrder}
              </button>
            </>
          )}
        </section>
      )}
      <section className="section" aria-labelledby="shop-orders">
        <h2 id="shop-orders">{sh.myOrders}</h2>
        {orders.loading && !orders.data ? (
          <SkeletonRows rows={2} />
        ) : orders.error && !orders.data ? (
          <ErrorState message={orders.error} onRetry={orders.reload} />
        ) : !orders.data?.length ? (
          <p className="muted">{sh.myOrdersNone}</p>
        ) : (
          <ul className="plain-list">
            {orders.data.map((o) => (
              <li key={o.id}>
                <span>
                  {sh.orderLine(o.number, sh.lines(o.lines))} · {money(o.totalMinor)}
                  <span className="muted small">
                    {' '}
                    · {sh.status[o.status]} · {when(o.placedAt)}
                  </span>
                </span>
                {o.status === 'PLACED' && o.channel === 'ONLINE' && (
                  <span className="row">
                    {online && pay?.orderId !== o.id && (
                      <button type="button" className="btn btn-outlined" disabled={busy !== null} onClick={() => void startPay(o.id)}>
                        {busy === `pay-${o.id}` ? sh.paying : sh.payNow}
                      </button>
                    )}
                    <button type="button" className="btn btn-text" disabled={busy !== null} onClick={() => void cancel(o)}>
                      {sh.cancelMine}
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function ShopPage() {
  return (
    <Page title={sh.memberTitle} lead={<p className="muted">{sh.memberIntro}</p>}>
      <WithMembership>{(m) => (shopOn(m) ? <ShopBody m={m} /> : <EmptyState icon="store" title={sh.memberNone} message={sh.memberNoneHint} />)}</WithMembership>
    </Page>
  );
}
