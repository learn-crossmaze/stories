// The Scan screen of a scanner phone (docs/DEVICES.md §4; docs/DECISIONS.md D141): phone-sized, one box with the
// camera. A member's card opens them as at the Desk (issue, take back, renew the plan); a book's label shows where the
// copy is, and takes it back, shelves it, or receives it from a transfer coming here. Every one of those is the Desk's
// own action, checked against the rights of the person signed in: the phone only says which phone it is, so Devices
// shows who used it, and switching it off stops this screen at its next check (when it opens, and every few minutes).
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { command, errorText, toApiError } from '../../data/api';
import { listTransfers, type Transfer, type TransferReceipt } from '../../data/circulation';
import { pairThisPhone, phoneSeen, scannedKind, type ThisPhone } from '../../data/devices';
import { scanStaffCard } from '../../data/idCards';
import { type Copy, type CopyWhereabouts, findCopy, listLocations, locateCopy, shelveCopies } from '../../data/inventory';
import { type Member, searchMembers } from '../../data/members';
import { keepScanPhoneKey, pendingScanPairing, scanPhoneKey } from '../../data/scanPhoneStore';
import { paths } from '../../paths';
import { reportError } from '../../shared/reportError';
import { EmptyState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { PageTitle } from '../../shared/pageTitle';
import { t } from '../../strings';
import { dv } from '../../strings/devices';
import { FormError, SelectField, useAction } from '../components/Dialog';
import { Notice, ScanInput } from '../components/kit';
import { CopyStatusBadge } from '../components/statusBadges';
import { useWorkspace } from '../Workspace';
import { OpenMember } from './Desk';

/** How often an open Scan screen tells StoryMaze it is still in use (and learns it was switched off). */
const SEEN_EVERY_MS = 5 * 60_000;

/** `checkFailed`: a later check could not reach StoryMaze (no internet, busy); the screen stays as it is meanwhile. */
type Phase = { kind: 'checking' } | { kind: 'ready'; phone: ThisPhone; checkFailed?: boolean } | { kind: 'none'; error?: string } | { kind: 'off' };
type Msg = { tone: 'ok' | 'warn' | 'error'; text: string } | null;
type Found = { kind: 'member'; member: Member } | { kind: 'copy'; copy: Copy } | { kind: 'elsewhere'; where: CopyWhereabouts };

/**
 * This phone: pairs it from a link it kept, then checks its key, now and every few minutes while the screen is open.
 * Only the first check decides whether the screen opens: a later one that fails for any reason but PHONE_OFF keeps the
 * screen (and the member or book open on it) and tries again at the next interval.
 */
function useThisPhone(): { phase: Phase; paired: string | null } {
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' });
  const [paired, setPaired] = useState<string | null>(null);
  const check = useCallback(async () => {
    const key = scanPhoneKey();
    if (!key) return setPhase((p) => (p.kind === 'none' ? p : { kind: 'none' }));
    try {
      setPhase({ kind: 'ready', phone: await phoneSeen(key) });
    } catch (e) {
      if (toApiError(e).reason === 'PHONE_OFF') {
        // Its key will never work again: forgotten, so the screen says to pair it.
        keepScanPhoneKey(null);
        setPhase({ kind: 'off' });
      } else {
        const error = errorText(e);
        setPhase((p) => (p.kind === 'ready' ? { ...p, checkFailed: true } : { kind: 'none', error }));
      }
    }
  }, []);
  useEffect(() => {
    let live = true;
    void (async () => {
      if (pendingScanPairing()) {
        try {
          const phone = await pairThisPhone();
          if (live && phone) setPaired(dv.scanPaired(phone.name));
        } catch (e) {
          if (live) setPhase({ kind: 'none', error: errorText(e) });
          return;
        }
      }
      if (live) await check();
    })();
    const every = window.setInterval(() => void check(), SEEN_EVERY_MS);
    return () => {
      live = false;
      window.clearInterval(every);
    };
  }, [check]);
  return { phase, paired };
}

/** An incoming transfer, on its way, that carries this copy. */
const transferOf = (transfers: Transfer[], code: string) =>
  transfers.find((tr) => tr.status === 'IN_TRANSIT' && tr.items.some((i) => !i.received && (i.barcode?.toUpperCase() === code || i.code.toUpperCase() === code)));

/** Receives one copy from the transfer bringing it here (partly received is fine: the rest follow). */
function ReceiveCopy({ orgId, branchId, code, onDone }: { orgId: string; branchId: string; code: string; onDone: (text: string) => void }) {
  const transfers = useAsync(() => listTransfers(orgId, branchId, 'in'), [orgId, branchId]);
  const act = useAction();
  if (transfers.loading) return <SkeletonRows rows={1} />;
  const transfer = transferOf(transfers.data ?? [], code);
  if (!transfer) return <p className="muted">{dv.copyNoTransfer}</p>;
  const item = transfer.items.find((i) => i.barcode?.toUpperCase() === code || i.code.toUpperCase() === code)!;
  const receive = async () => {
    if (await act.run(() => command<TransferReceipt>('transfers-receive', { orgId, transferId: transfer.id, items: [{ barcode: item.barcode ?? item.code }] }))) onDone(dv.copyReceived);
  };
  return (
    <>
      <p>{dv.copyInTransfer}</p>
      <button type="button" className="btn btn-filled" disabled={act.busy} onClick={() => void receive()}>
        {act.busy ? t.saving : dv.copyReceive}
      </button>
      <FormError error={act.error} />
    </>
  );
}

/** A copy at this branch: where it is, and what may be done with it here. */
function CopyHere({ orgId, branchId, copy, onDone }: { orgId: string; branchId: string; copy: Copy; onDone: (text: string) => void }) {
  const { claims } = useAuth();
  const mayShelve = can(claims, 'copies.manage', orgId, branchId);
  const mayReturn = can(claims, 'loans.return', orgId, branchId);
  const shelves = useAsync(() => listLocations(orgId, branchId), [orgId, branchId]);
  const active = (shelves.data ?? []).filter((l) => l.status === 'ACTIVE');
  const [shelf, setShelf] = useState('');
  const chosen = active.some((l) => l.id === shelf) ? shelf : copy.lastLocationId && active.some((l) => l.id === copy.lastLocationId) ? copy.lastLocationId : (active[0]?.id ?? '');
  const act = useAction();
  const onShelf = (shelves.data ?? []).find((l) => l.id === copy.locationId);
  const takeBack = async () => {
    if (await act.run(() => command('circulation-return', { orgId, branchId, barcodes: [copy.barcode] }), 'return')) onDone(dv.copyReturned);
  };
  const shelve = async () => {
    const to = active.find((l) => l.id === chosen);
    if (to && (await act.run(() => shelveCopies(orgId, branchId, to.id, [copy.id]), 'shelve'))) onDone(dv.copyShelved(to.label));
  };
  return (
    <section className="section card scan-found" aria-labelledby="scan-copy">
      <h2 id="scan-copy">{dv.copyTitle(copy.bookTitle)}</h2>
      <p>
        <span className="mono">{copy.code}</span> <CopyStatusBadge status={copy.status} />
      </p>
      <p>
        {dv.copyShelf}: {onShelf ? onShelf.label : dv.copyNoShelf}
      </p>
      {copy.status === 'ISSUED' && mayReturn && (
        <button type="button" className="btn btn-filled" disabled={act.busy} onClick={() => void takeBack()}>
          {act.pending === 'return' ? t.saving : dv.copyReturn}
        </button>
      )}
      {copy.status === 'AVAILABLE' && mayShelve && active.length > 0 && (
        <div className="toolbar">
          <SelectField label={dv.copyShelveOn} name="locationId" value={chosen} onChange={setShelf} options={active.map((l) => ({ value: l.id, label: l.label }))} />
          <button type="button" className="btn btn-outlined" disabled={act.busy || !chosen} onClick={() => void shelve()}>
            {act.pending === 'shelve' ? t.saving : dv.copyShelve}
          </button>
        </div>
      )}
      <FormError error={act.error} />
      <p>
        <Link to={paths.adminCopy(copy.id)}>{dv.copyOpen}</Link>
      </p>
    </section>
  );
}

/** A copy that isn't at this branch: where it is, and, coming here in a transfer, receiving it. */
function CopyElsewhere({ orgId, branchId, where, onDone }: { orgId: string; branchId: string; where: CopyWhereabouts; onDone: (text: string) => void }) {
  const { claims } = useAuth();
  const mayReceive = can(claims, 'books.transfer', orgId, branchId);
  return (
    <section className="section card scan-found" aria-labelledby="scan-copy">
      <h2 id="scan-copy">{dv.copyTitle(where.bookTitle)}</h2>
      <p>
        <span className="mono">{where.code}</span> <CopyStatusBadge status={where.status} />
      </p>
      <p>{dv.copyElsewhere(where.currentBranchName)}</p>
      {where.status === 'IN_TRANSIT' && mayReceive && <ReceiveCopy orgId={orgId} branchId={branchId} code={where.code.toUpperCase()} onDone={onDone} />}
      {where.canOpen && (
        <p>
          <Link to={paths.adminCopy(where.copyId)}>{dv.copyOpen}</Link>
        </p>
      )}
    </section>
  );
}

function Scanning({ phone }: { phone: ThisPhone }) {
  const { claims } = useAuth();
  const { branches } = useWorkspace();
  const { orgId, branchId } = phone;
  const [found, setFound] = useState<Found | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [focus, setFocus] = useState(0);
  const branchName = branches.find((b) => b.id === branchId)?.name ?? '';
  const finish = (text: string) => {
    setFound(null);
    setMsg({ tone: 'ok', text });
    setFocus((n) => n + 1);
  };
  const scan = async (raw: string) => {
    setMsg(null);
    setFound(null);
    const kind = scannedKind(raw);
    if (kind === 'EMPTY') return;
    if (kind === 'STAFF_CARD' || kind === 'OLD_STAFF_CARD') {
      // Whether the card works, asked of the server (a replaced or cancelled card says so), then where staff check in.
      try {
        const card = await scanStaffCard(orgId, branchId, raw.trim());
        const old = kind === 'OLD_STAFF_CARD' ? ` ${dv.scanOldPrefix}` : '';
        if (card.state === 'WORKS') return setMsg({ tone: 'ok', text: `${dv.scanStaffWorks(card.name ?? '', card.cardNo)}${old} ${dv.scanStaffCard}` });
        const why = dv.scanStaffState[card.state] ?? dv.scanStaffState.UNKNOWN;
        return setMsg({ tone: 'warn', text: why(card.cardNo) });
      } catch (e) {
        reportError(e, 'load', { what: 'staff card on a scanner phone' });
        return setMsg({ tone: 'warn', text: kind === 'STAFF_CARD' ? dv.scanStaffCard : dv.scanOldStaffCard });
      }
    }
    if (kind === 'TEST_CARD') return setMsg({ tone: 'ok', text: dv.scanTestCard });
    const code = raw.trim().toUpperCase();
    try {
      // A member card holds the member's number; a label, the copy's. Members are found at their home branch (D11).
      const members = can(claims, 'members.view', orgId, branchId) ? await searchMembers(orgId, branchId, code) : [];
      const member = members.find((m) => m.code === code);
      if (member) return setFound({ kind: 'member', member });
      const copy = await findCopy(orgId, branchId, code);
      if (copy) return setFound({ kind: 'copy', copy });
      const where = await locateCopy(orgId, code);
      if (where) return setFound({ kind: 'elsewhere', where });
      setMsg({ tone: 'warn', text: dv.scanNothing(code) });
    } catch (e) {
      reportError(e, 'load', { what: 'scan on a scanner phone' });
      setMsg({ tone: 'error', text: errorText(e, t.errorLoad) });
    }
  };
  if (found?.kind === 'member') {
    return (
      <OpenMember
        key={found.member.id}
        orgId={orgId}
        branchId={branchId}
        member={found.member}
        showSignal={focus}
        onRefreshed={(fresh) => setFound((cur) => (cur?.kind === 'member' && cur.member.id === fresh.id ? { kind: 'member', member: fresh } : cur))}
        onClose={() => {
          setFound(null);
          setFocus((n) => n + 1);
        }}
        onDone={finish}
      />
    );
  }
  return (
    <>
      <p className="muted">{dv.scanIntro(phone.name, branchName)}</p>
      <ScanInput label={dv.scanBox} placeholder={dv.scanBoxHint} onScan={scan} autoFocus focusSignal={focus} />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {found?.kind === 'copy' && <CopyHere key={found.copy.id} orgId={orgId} branchId={branchId} copy={found.copy} onDone={finish} />}
      {found?.kind === 'elsewhere' && <CopyElsewhere key={found.where.copyId} orgId={orgId} branchId={branchId} where={found.where} onDone={finish} />}
      {found && (
        <button
          type="button"
          className="btn btn-text"
          onClick={() => {
            setFound(null);
            setFocus((n) => n + 1);
          }}
        >
          {dv.scanAnother}
        </button>
      )}
    </>
  );
}

export function ScanPage() {
  const { org } = useWorkspace();
  const { phase, paired } = useThisPhone();
  return (
    <div className="scan-page">
      <header className="page-header">
        <PageTitle>{dv.scanTitle}</PageTitle>
      </header>
      {paired && <Notice tone="ok">{paired}</Notice>}
      {phase.kind === 'checking' ? (
        <p className="loading">{pendingScanPairing() ? dv.scanPairing : dv.scanChecking}</p>
      ) : phase.kind === 'off' ? (
        <EmptyState icon="phone" title={dv.scanOff} message={dv.scanOffBody} />
      ) : phase.kind === 'none' ? (
        <>
          <EmptyState icon="phone" title={dv.scanNotPaired} message={dv.scanNotPairedBody} />
          {phase.error && <Notice tone="error">{phase.error}</Notice>}
        </>
      ) : org && phase.phone.orgId !== org.id ? (
        <Notice tone="warn">{dv.scanOtherOrg}</Notice>
      ) : (
        <>
          {phase.checkFailed && <p className="muted small">{dv.scanCheckFailed}</p>}
          <Scanning phone={phase.phone} />
        </>
      )}
      <p className="muted small">
        <Link to={paths.adminDesk}>{dv.scanOpenDesk}</Link>
      </p>
    </div>
  );
}
