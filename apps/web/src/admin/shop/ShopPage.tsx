// Operations → Shop orders (docs/SHOP.md): a branch's shop orders and what happens to them (ready to collect, added
// to a home delivery, handed over, cancelled, refunded), and selling at the counter. Server: functions/src/shop.
import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { type Member, searchMembers } from '../../data/members';
import {
  addToDelivery,
  cancelOrder,
  COUNTER_METHODS,
  type CounterMethod,
  handOver,
  listOrders,
  markRefunded,
  ORDER_STATUSES,
  orderReady,
  type OrderStatus,
  sellAtCounter,
  type ShopOrder,
} from '../../data/shop';
import { listItems } from '../../data/stock';
import { confirmAsk } from '../../shared/askHost';
import { money, when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { useDebounced } from '../../shared/useDebounced';
import { t } from '../../strings';
import { sh } from '../../strings/shop';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { BranchOrAll, Notice, OneBranchOnly } from '../components/kit';
import { useWorkspace } from '../Workspace';

export const OrderBadge = makeStatusBadge<OrderStatus>({ PLACED: 'muted', PAID: 'info', READY: 'warn', HANDED_OVER: 'ok', CANCELLED: 'muted', REFUNDED: 'muted' }, sh.status);

const whole = (s: string) => /^\d{1,4}$/.test(s.trim()) && Number(s) >= 1;

function SellDialog({ orgId, branchId, onClose, onDone }: { orgId: string; branchId: string; onClose: () => void; onDone: (text: string) => void }) {
  const { claims } = useAuth();
  const items = useAsync(() => listItems(orgId).then((l) => l.filter((i) => i.forSale)), [orgId]);
  const [member, setMember] = useState<Member | null>(null);
  const [q, setQ] = useState('');
  const query = useDebounced(q.trim());
  const found = useAsync(() => (query.length >= 2 && !member ? searchMembers(orgId, branchId, query) : Promise.resolve([] as Member[])), [orgId, branchId, query, member]);
  const [lines, setLines] = useState([{ itemId: '', qty: '1' }]);
  const [method, setMethod] = useState<CounterMethod>('OFFLINE_CASH');
  const [reference, setReference] = useState('');
  const [handNow, setHandNow] = useState(true);
  const [short, setShort] = useState('');
  const [touched, setTouched] = useState(false);
  const mayShort = can(claims, 'stock.writeOff', orgId, branchId);
  const priced = lines.map((l) => ({ ...l, item: items.data?.find((i) => i.id === l.itemId) }));
  const total = priced.reduce((sum, l) => sum + (l.item && whole(l.qty) ? l.item.priceMinor * Number(l.qty) : 0), 0);
  const linesOk = lines.every((l) => l.itemId && whole(l.qty));
  const set = (i: number, patch: Partial<{ itemId: string; qty: string }>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!member || !linesOk) return;
    const r = await sellAtCounter(orgId, branchId, {
      memberId: member.id,
      lines: lines.map((l) => ({ itemId: l.itemId, qty: Number(l.qty) })),
      method,
      reference: reference.trim(),
      handOver: handNow,
      ...(mayShort && short.trim().length >= 3 ? { shortReason: short.trim() } : {}),
    });
    onDone(sh.sold(r.number, r.receiptNumber));
    onClose();
  });
  const forSale = items.data ?? [];
  return (
    <Dialog title={sh.sellTitle} subtitle={sh.sellIntro} onClose={onClose} busy={busy} wide>
      {items.data && !forSale.length ? (
        <Notice tone="warn">{sh.noItems}</Notice>
      ) : (
        <Form onSubmit={submit} issues={issues} className="form-grid">
          <fieldset className="choices span-2">
            <legend>{sh.member}</legend>
            {member ? (
              <p className="row">
                <strong>{sh.memberPick(member.fullName, member.code)}</strong>
                <button type="button" className="btn btn-text" onClick={() => setMember(null)}>
                  {sh.memberChange}
                </button>
              </p>
            ) : (
              <>
                <TextField name="memberId" type="search" label={sh.memberFind} value={q} onChange={setQ} error={touched ? sh.memberError : undefined} />
                {(found.data ?? []).length > 0 && (
                  <ul className="plain-list">
                    {(found.data ?? []).slice(0, 8).map((m) => (
                      <li key={m.id}>
                        <button type="button" className="btn btn-text" onClick={() => setMember(m)}>
                          {sh.memberPick(m.fullName, m.code)}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </fieldset>
          <fieldset className="choices span-2">
            <legend>{sh.item}</legend>
            {lines.map((l, i) => (
              <div key={i} className="form-grid-3">
                <SelectField
                  name={`lines.${i}.itemId`}
                  label={sh.lineN(i + 1)}
                  value={l.itemId}
                  onChange={(itemId) => set(i, { itemId })}
                  options={[
                    { value: '', label: sh.pickItem },
                    ...forSale.filter((it) => it.id === l.itemId || !lines.some((x) => x.itemId === it.id)).map((it) => ({ value: it.id, label: `${it.name} · ${money(it.priceMinor)}` })),
                  ]}
                />
                <TextField name={`lines.${i}.qty`} type="number" label={sh.qty} value={l.qty} onChange={(qty) => set(i, { qty })} error={touched && !whole(l.qty) ? sh.qtyError : undefined} />
                {lines.length > 1 && (
                  <button type="button" className="btn btn-text" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                    {sh.removeLine(i + 1)}
                  </button>
                )}
              </div>
            ))}
            {lines.length < forSale.length && (
              <button type="button" className="btn btn-text" onClick={() => setLines((ls) => [...ls, { itemId: '', qty: '1' }])}>
                {sh.addLine}
              </button>
            )}
            {touched && !linesOk && <p className="field-error">{sh.lineError}</p>}
            <p>
              <strong>{sh.total(money(total))}</strong>
            </p>
          </fieldset>
          <SelectField<CounterMethod> name="method" label={sh.payMethod} value={method} onChange={setMethod} options={COUNTER_METHODS.map((m) => ({ value: m, label: sh.method[m] }))} />
          <TextField name="reference" label={sh.reference} hint={sh.referenceHint} value={reference} onChange={setReference} />
          <label className="check span-2">
            <input type="checkbox" checked={handNow} onChange={(e) => setHandNow(e.target.checked)} /> {sh.handNow}
          </label>
          <p className="muted small span-2">{sh.handNowHint}</p>
          {mayShort && (
            <div className="span-2">
              <TextField name="shortReason" label={sh.shortReason} hint={sh.shortReasonHint} value={short} onChange={setShort} />
            </div>
          )}
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={sh.sellSubmit} onCancel={onClose} />
        </Form>
      )}
    </Dialog>
  );
}

/**
 * One branch's orders, or (`branchId` null, "All branches", D181) every branch's, each with its branch: an order's
 * own steps work from either; selling at the counter is done at one branch.
 */
function BranchOrders({ orgId, branchId }: { orgId: string; branchId: string | null }) {
  const { claims } = useAuth();
  const { branchName } = useWorkspace();
  const [status, setStatus] = useState<OrderStatus | ''>('');
  const orders = useAsync(() => listOrders(orgId, branchId, status || undefined), [orgId, branchId, status]);
  const act = useAction();
  const [message, setMessage] = useState<string | null>(null);
  const [selling, setSelling] = useState(false);
  const [cancelling, setCancelling] = useState<ShopOrder | null>(null);
  const maySell = can(claims, 'shop.sell', orgId, branchId ?? '*');
  const mayCancelPaid = can(claims, 'shop.cancel', orgId, branchId ?? '*');
  const run = async (o: ShopOrder, fn: () => Promise<unknown>, done: string) => {
    if (await act.run(fn, o.id)) {
      setMessage(done);
      orders.reload();
    }
  };
  const handIt = async (o: ShopOrder) => {
    if (!(await confirmAsk({ title: sh.handOver, message: sh.handOverAsk(o.number), confirmLabel: sh.handOver }))) return;
    await run(o, () => handOver(orgId, o.id), sh.handOverDone);
  };
  return (
    <>
      <div className="row">
        {maySell &&
          (branchId ? (
            <button type="button" className="btn btn-filled" onClick={() => setSelling(true)}>
              {sh.sell}
            </button>
          ) : (
            <OneBranchOnly>{sh.sell}</OneBranchOnly>
          ))}
        <SelectField<OrderStatus | ''>
          label={sh.filter}
          value={status}
          onChange={setStatus}
          options={[{ value: '', label: sh.filterAll }, ...ORDER_STATUSES.map((s) => ({ value: s, label: sh.status[s] }))]}
        />
      </div>
      {message && <Notice tone="ok">{message}</Notice>}
      {act.error && <Notice tone="error">{act.error}</Notice>}
      {orders.loading && !orders.data ? (
        <SkeletonRows />
      ) : orders.error && !orders.data ? (
        <ErrorState message={orders.error} onRetry={orders.reload} />
      ) : !orders.data?.length ? (
        <EmptyState icon="store" title={sh.none} message={sh.noneHint} />
      ) : (
        <TableWrap label={sh.listLabel}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{sh.colNumber}</th>
                {!branchId && <th scope="col">{t.branchColumn}</th>}
                <th scope="col">{sh.colMember}</th>
                <th scope="col">{sh.colItems}</th>
                <th scope="col" className="num">
                  {sh.colTotal}
                </th>
                <th scope="col">{sh.colStatus}</th>
                <th scope="col">{sh.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {orders.data.map((o) => (
                <tr key={o.id}>
                  <td className="nowrap">
                    <span className="mono">{o.number}</span>
                    <div className="muted small">
                      {sh.channel[o.channel]} · {when(o.placedAt)}
                    </div>
                  </td>
                  {!branchId && <td>{branchName(o.branchId)}</td>}
                  <td>
                    {o.memberName} <span className="muted small mono">{o.memberCode}</span>
                  </td>
                  <td>
                    {sh.lines(o.lines)}
                    <div className="muted small">{o.deliveryId ? sh.onDelivery : sh.fulfilment[o.fulfilment]}</div>
                  </td>
                  <td className="num">{money(o.totalMinor)}</td>
                  <td>
                    <OrderBadge status={o.status} /> {o.refund === 'DUE' && <Badge tone="warn">{sh.refundDue}</Badge>}
                    {o.cancelReason && <div className="muted small">{o.cancelReason}</div>}
                  </td>
                  <td>
                    <div className="row">
                      {o.status === 'PAID' && maySell && (
                        <>
                          <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void run(o, () => orderReady(orgId, o.id), sh.readyDone)}>
                            {sh.ready}
                          </button>
                          {o.fulfilment === 'DELIVERY' && (
                            <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void run(o, () => addToDelivery(orgId, o.id), sh.addToDeliveryDone)}>
                              {sh.addToDelivery}
                            </button>
                          )}
                        </>
                      )}
                      {(o.status === 'PAID' || o.status === 'READY') && maySell && (
                        <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void handIt(o)}>
                          {sh.handOver}
                        </button>
                      )}
                      {((o.status === 'PLACED' && maySell) || ((o.status === 'PAID' || o.status === 'READY') && mayCancelPaid)) && (
                        <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => setCancelling(o)}>
                          {sh.cancel}
                        </button>
                      )}
                      {o.status === 'CANCELLED' && o.refund === 'DUE' && (maySell || mayCancelPaid) && (
                        <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void run(o, () => markRefunded(orgId, o.id), sh.markRefundedDone)}>
                          {sh.markRefunded}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {selling && branchId && (
        <SellDialog
          orgId={orgId}
          branchId={branchId}
          onClose={() => setSelling(false)}
          onDone={(text) => {
            setMessage(text);
            orders.reload();
          }}
        />
      )}
      {cancelling && (
        <ConfirmWithReason
          title={sh.cancel}
          body={sh.cancelBody}
          confirmLabel={sh.cancel}
          onClose={() => setCancelling(null)}
          onConfirm={async (reason) => {
            const r = await cancelOrder(orgId, cancelling.id, reason);
            setCancelling(null);
            setMessage(sh.cancelDone(r.refundDue));
            orders.reload();
          }}
        />
      )}
    </>
  );
}

export function ShopPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <h1>{sh.nav}</h1>
        <p className="muted">{sh.intro}</p>
      </header>
      <BranchOrAll>{(branchId) => <BranchOrders key={branchId ?? '*'} orgId={org.id} branchId={branchId} />}</BranchOrAll>
    </>
  );
}
