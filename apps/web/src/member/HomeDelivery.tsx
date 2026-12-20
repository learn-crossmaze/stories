import { useState } from 'react';
import { Link } from 'react-router';

import { errorText } from '../data/api';
import { cancelMyDelivery, type Delivery, myHandoverCode, OPEN, requestDelivery } from '../data/delivery';
import type { Membership } from '../data/me';
import { paths } from '../paths';
import { DeliveryRequestForm } from '../shared/DeliveryRequestForm';
import { day, money } from '../shared/format';
import { PhoneLink } from '../shared/PhoneLink';
import { Badge } from '../shared/ui';
import { dt } from '../strings/delivery';
import { mt } from '../strings/member';
import { ConfirmDialog } from './common';
import { useMemberData } from './memberData';

// My Books → Home delivery: book a delivery, pickup or exchange from the home
// branch (when its plan includes delivery), follow it, and cancel it before it goes out.

const now = () => Date.now();
const live = (s: Membership['subscriptions'][number]) =>
  s.status === 'ACTIVE' && !!s.startAt && Date.parse(s.startAt) <= now() && !!s.endAt && Date.parse(s.endAt) > now();

/** The 4-digit code the rider asks for at the door: read only when the member asks to see it. */
function HandoverCode({ m, d }: { m: Membership; d: Delivery }) {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (d.status !== 'OUT' || d.handover?.status !== 'WAITING') return null;
  return (
    <div className="handover-code">
      {code ? (
        <p>
          {dt.memberCode}: <strong className="mono handover-digits">{code}</strong>
        </p>
      ) : (
        <button
          type="button"
          className="btn btn-tonal"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              setCode((await myHandoverCode(m.orgId, d.id)).code);
            } catch (e) {
              setError(errorText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {dt.showCode}
        </button>
      )}
      <p className="muted small">{dt.memberCodeHint}</p>
      {error && (
        <p className="field-error small" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function Current({ m, d }: { m: Membership; d: Delivery }) {
  const { overview } = useMemberData();
  const [confirming, setConfirming] = useState(false);
  const track = d.provider?.trackingUrl ?? d.courier?.trackingUrl ?? null;
  return (
    <div className="card">
      <p>
        <strong>{dt.kind[d.kind]}</strong> · {day(d.date)}
        {d.slot && `, ${d.slot}`} · <Badge tone="info">{dt.status[d.status]}</Badge>
      </p>
      {d.status === 'OUT' && d.rider && (
        <p className="small">
          {d.rider.name}
          {d.rider.phone && (
            <>
              {' · '}
              <PhoneLink number={d.rider.phone} name={d.rider.name} />
            </>
          )}
        </p>
      )}
      {d.status === 'OUT' && d.provider?.partner?.name && (
        <p className="small">
          {dt.partner(d.provider.partner.name, d.provider.partner.vehicleNumber)} <PhoneLink number={d.provider.partner.phone} name={d.provider.partner.name} />
        </p>
      )}
      <HandoverCode m={m} d={d} />
      {track && (
        <p>
          <a href={track} target="_blank" rel="noreferrer">
            {dt.track}
          </a>
        </p>
      )}
      {d.fee.status === 'DUE' && <p className="muted small">{dt.feeToCollect(money(d.fee.amountMinor))}</p>}
      {d.status === 'REQUESTED' && (
        <button type="button" className="btn btn-text danger" onClick={() => setConfirming(true)}>
          {dt.cancel}
        </button>
      )}
      {confirming && (
        <ConfirmDialog
          title={mt.cancelDeliveryTitle}
          body={mt.cancelDeliveryBody(dt.kind[d.kind], day(d.date))}
          confirmLabel={mt.cancelDeliveryYes}
          onConfirm={async () => {
            await cancelMyDelivery(m.orgId, d.id);
            overview.reload();
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

export function HomeDelivery({ m }: { m: Membership }) {
  const { overview } = useMemberData();
  const [booking, setBooking] = useState(false);
  const s = m.branch.delivery;
  if (!s?.enabled) return null;
  const deliveries = m.deliveries ?? [];
  const current = deliveries.find((d) => OPEN.includes(d.status));
  const past = deliveries.filter((d) => !OPEN.includes(d.status)).slice(0, 3);
  const term = m.subscriptions.find(live);
  const eligible = !!term?.planSnapshot.deliveryEligible;
  return (
    <section className="section" aria-labelledby="home-delivery">
      <h2 id="home-delivery">{dt.title}</h2>
      {current ? (
        <Current m={m} d={current} />
      ) : !eligible ? (
        <p className="muted">
          {dt.memberNoPlan} <Link to={paths.membership}>{dt.memberChoosePlan}</Link> {dt.memberOrVisit}
        </p>
      ) : booking ? (
        <div className="card">
          <DeliveryRequestForm
            branchId={m.branch.id}
            memberId={m.memberId}
            choices={{
              slots: s.slots,
              maxDaysAhead: s.maxDaysAhead,
              feeMinor: s.feeMinor,
              holds: m.reservations.filter((r) => r.status === 'ALLOCATED' && r.branchId === m.branch.id).map((r) => ({ id: r.id, title: r.bookTitle })),
              loans: m.loans.filter((l) => l.status === 'ACTIVE').map((l) => ({ id: l.id, title: l.bookTitle })),
              address: m.member.deliveryAddress ?? m.member.address,
              pincodes: s.pincodes,
              feeByDistance: (s.feeBands?.length ?? 0) > 0,
              search: m.branch.modules?.addressSearch ? { kind: 'MEMBER', orgId: m.orgId, memberId: m.memberId } : null,
            }}
            submitLabel={dt.memberBook}
            onCancel={() => setBooking(false)}
            onSubmit={async (r) => {
              await requestDelivery(m.orgId, r);
              setBooking(false);
              overview.reload();
            }}
          />
        </div>
      ) : (
        <>
          <p className="muted">{dt.memberIntro(m.branch.name, s.feeMinor > 0 ? money(s.feeMinor) : null)}</p>
          <button type="button" className="btn btn-filled" onClick={() => setBooking(true)}>
            {dt.memberBook}
          </button>
        </>
      )}
      {past.length > 0 && (
        <ul className="plain-list">
          {past.map((d) => (
            <li key={d.id}>
              <span>
                {dt.kind[d.kind]} · {day(d.date)}
              </span>
              <span className="muted small">{d.outcome ? dt.outcome[d.outcome] : dt.status[d.status]}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
