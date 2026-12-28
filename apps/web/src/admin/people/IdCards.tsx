// Employees → ID cards (docs/HRMS.md §17; docs/DECISIONS.md D142): a branch's staff with their numbered cards, the
// counts on top, filters (without a card, no photo), a warning naming people who have left but still hold a card that
// works at the kiosk (one press cancels each), and replace, cancel, history and printing (A4 sheets or a card printer).
import { useId, useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope } from '../../auth/claims';
import {
  CANCEL_REASONS,
  type CancelReason,
  cancelCard,
  type CardHolder,
  cardHistory,
  issueBranchCards,
  listCards,
  REPLACE_REASONS,
  type ReplaceReason,
  replaceCard,
  withCards,
} from '../../data/idCards';
import { staffCardQr } from '../../data/kiosk';
import { brandingOf, type Org } from '../../data/org';
import { paths } from '../../paths';
import { MAX_CARDS } from '../../shared/cardSheet';
import { day } from '../../shared/format';
import { type IdCardInfo, IdCardPanel } from '../../shared/IdCard';
import { PageTitle } from '../../shared/pageTitle';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { lt } from '../../strings/library';
import { rc } from '../../strings/records';
import { type MenuAction, MoreMenu } from '../components/ActionMenu';
import { BulkIdCardsNote, useBulkIdCards } from '../components/BulkIdCards';
import { Dialog, DialogActions, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice, Stat } from '../components/kit';
import { exportName } from '../exports';
import { useWorkspace } from '../Workspace';

type Filter = 'ALL' | 'WITHOUT' | 'WITH' | 'NO_PHOTO';
const FILTERS: Filter[] = ['ALL', 'WITHOUT', 'WITH', 'NO_PHOTO'];

const shortDay = (iso: string | null | undefined) => (iso ? day(new Date(iso)) : '');

export function IdCardsPage() {
  const { claims } = useAuth();
  const { org, branch } = useWorkspace();
  const [headOffice, setHeadOffice] = useState(false);
  if (!org) return <NoOrgState />;
  // Head office staff (no branch) are for those who see every branch, as their records are.
  const all = branchScope(claims, org.id) === 'ALL';
  return (
    <>
      <header className="page-header">
        <PageTitle>{ht.idCardsTitle}</PageTitle>
        <p className="muted">{ht.idCardsIntro}</p>
      </header>
      {all && (
        <div className="filter-chips" role="group" aria-label={ht.branch}>
          <button type="button" className="chip" aria-pressed={!headOffice} onClick={() => setHeadOffice(false)}>
            {branch?.name ?? ht.branch}
          </button>
          <button type="button" className="chip" aria-pressed={headOffice} onClick={() => setHeadOffice(true)}>
            {ht.headOffice}
          </button>
        </div>
      )}
      {headOffice && all ? (
        <BranchCards key="head-office" org={org} branchId={null} />
      ) : (
        // Keyed by the branch, so filters and dialogs start afresh at another branch.
        <NeedBranch>{(branchId) => <BranchCards key={branchId} org={org} branchId={branchId} />}</NeedBranch>
      )}
    </>
  );
}

function BranchCards({ org, branchId }: { org: Org; branchId: string | null }) {
  const { branches, branchName } = useWorkspace();
  const list = useAsync(() => listCards(org.id, branchId), [org.id, branchId]);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [q, setQ] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<{ kind: 'replace' | 'cancel' | 'history' | 'card'; person: CardHolder } | null>(null);
  const act = useAction();
  const printing = useBulkIdCards();
  const filterId = useId();

  const where = branchId ? branchName(branchId) : ht.headOffice;
  const cardOf = (p: CardHolder): IdCardInfo => ({
    kind: 'staff',
    orgName: org.name,
    branchName: where,
    branchPhone: branches.find((b) => b.id === branchId)?.contact.phone ?? null,
    fullName: p.fullName,
    code: p.code,
    qr: staffCardQr(p),
    role: p.designationName,
    brand: brandingOf(org),
    cardNo: p.card?.cardNo ?? null,
  });

  const done = (text: string) => {
    setNotice(text);
    setOpen(null);
    list.reload();
  };

  if (list.loading && !list.data) return <SkeletonRows rows={5} />;
  if (list.error || !list.data) return <ErrorState message={list.error ?? t.errorGeneric} onRetry={list.reload} />;
  const { people, leaversWithCard, summary } = list.data;

  const s = q.trim().toLowerCase();
  const shown = people.filter((p) => {
    if (filter === 'WITHOUT' && p.card) return false;
    if (filter === 'WITH' && !p.card) return false;
    if (filter === 'NO_PHOTO' && p.photoUrl) return false;
    return !s || p.fullName.toLowerCase().includes(s) || p.code.toLowerCase().includes(s) || (p.card?.cardNo ?? '').toLowerCase().includes(s);
  });

  const issueAll = async () => {
    let out: { issued: number; more: boolean } = { issued: 0, more: false };
    if (await act.run(async () => (out = await issueBranchCards(org.id, branchId)), 'issue')) done([ht.issuedSome(out.issued), out.more ? ht.issuedMore : ''].filter(Boolean).join(' '));
  };
  const cancelLeaver = async (p: CardHolder) => {
    if (await act.run(() => cancelCard(org.id, p.employeeId, p.card?.cardId ?? null, 'LEFT', ''), p.employeeId)) done(ht.cancelDone);
  };
  // Everyone shown gets a card in the file: those without one are issued it first, so every printed card is numbered.
  const print = (layout: 'A4' | 'CR80') =>
    printing.makeFrom(
      async () => {
        if (shown.length > MAX_CARDS) return { cards: [], skipped: 0, over: true };
        const asPeople = shown.map((p) => ({ ...p, id: p.employeeId, branchId }));
        const carded = await withCards(org.id, asPeople, () => true);
        if (carded.some((p, i) => p.card && !shown[i].card)) list.reload();
        return { cards: carded.filter((p) => p.cardCode).map(cardOf), skipped: carded.filter((p) => !p.cardCode).length, over: false };
      },
      exportName(layout === 'CR80' ? 'staff-id-cards-card-printer' : 'staff-id-cards', org.name, where),
      layout,
    );

  return (
    <>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={act.error} />
      <div className="stats">
        <Stat label={ht.idTiles.people} value={summary.people} />
        <Stat label={ht.idTiles.withCard} value={summary.withCard} tone="good" />
        <Stat label={ht.idTiles.without} value={summary.without} tone={summary.without ? 'warn' : undefined} />
        <Stat label={ht.idTiles.noPhoto} value={summary.noPhoto} tone={summary.noPhoto ? 'warn' : undefined} />
      </div>

      {leaversWithCard.length > 0 && (
        <section className="card callout" aria-labelledby="id-leavers">
          <h2 id="id-leavers">{ht.leaversTitle(leaversWithCard.length)}</h2>
          <p className="muted">{ht.leaversBody}</p>
          <ul className="plain-list">
            {leaversWithCard.map((p) => (
              <li key={p.employeeId} className="row">
                <span>
                  <Link to={paths.adminEmployee(p.employeeId)}>{p.fullName}</Link>{' '}
                  <span className="muted small">
                    {ht.leaverLeft(p.exitDate)}
                    {p.card ? ` · ${p.card.cardNo}` : ''}
                  </span>
                </span>
                <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => void cancelLeaver(p)} aria-label={ht.cancelLeaver(p.fullName)}>
                  {act.pending === p.employeeId ? t.saving : ht.cancelCard}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="toolbar">
        <label htmlFor={filterId}>{ht.idFilter}</label>
        <select id={filterId} value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
          {FILTERS.map((f) => (
            <option key={f} value={f}>
              {ht.idFilters[f]}
            </option>
          ))}
        </select>
        <input className="search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={ht.idSearch} aria-label={ht.idSearch} />
        {summary.without > 0 && (
          <button type="button" className="btn btn-filled" disabled={act.busy} onClick={() => void issueAll()}>
            {act.pending === 'issue' ? t.saving : ht.issueAll(summary.without)}
          </button>
        )}
      </div>
      <div className="toolbar">
        <button type="button" className="btn btn-outlined" disabled={printing.busy || !shown.length} onClick={() => print('A4')}>
          {ht.printSheet}
        </button>
        <button type="button" className="btn btn-outlined" disabled={printing.busy || !shown.length} onClick={() => print('CR80')}>
          {ht.printCardPrinter}
        </button>
        <span className="muted small">{ht.printHint}</span>
        <BulkIdCardsNote state={printing} />
      </div>

      {!shown.length ? (
        <EmptyState icon="badge" title={ht.idNoneShown} message="" />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ht.colName}</th>
                <th scope="col">{ht.idColCard}</th>
                <th scope="col">{ht.photo}</th>
                <th scope="col">
                  <span className="sr-only">{ht.colNext}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const actions: MenuAction[] = p.card
                  ? [
                      { key: 'card', label: rc.staffIdCard, icon: 'badge', onSelect: () => setOpen({ kind: 'card', person: p }) },
                      { key: 'replace', label: ht.replace, onSelect: () => setOpen({ kind: 'replace', person: p }) },
                      { key: 'history', label: ht.cardHistory, icon: 'history', onSelect: () => setOpen({ kind: 'history', person: p }) },
                      { key: 'cancel', label: ht.cancelCard, danger: true, onSelect: () => setOpen({ kind: 'cancel', person: p }) },
                    ]
                  : [{ key: 'history', label: ht.cardHistory, icon: 'history', onSelect: () => setOpen({ kind: 'history', person: p }) }];
                return (
                  <tr key={p.employeeId}>
                    <td data-label={ht.colName}>
                      <Link to={paths.adminEmployee(p.employeeId)}>{p.fullName}</Link>
                      <div className="muted small">
                        <span className="mono">{p.code}</span>
                        {p.designationName ? ` · ${p.designationName}` : ''}
                      </div>
                    </td>
                    <td data-label={ht.idColCard}>
                      {p.card ? (
                        <>
                          <span className="mono">{ht.idCardOf(p.card.cardNo, p.card.issueNo)}</span>
                          <div className="muted small">{ht.idIssuedOn(shortDay(p.card.issuedAt), p.card.issuedByName)}</div>
                        </>
                      ) : (
                        <Badge tone="muted">{ht.idNoCard}</Badge>
                      )}
                    </td>
                    <td data-label={ht.photo}>{p.photoUrl ? '✓' : <Badge tone="warn">{ht.idTiles.noPhoto}</Badge>}</td>
                    <td className="cell-actions">
                      {!p.card && (
                        <IssueOne
                          person={p}
                          busy={act.busy}
                          onIssue={async () => {
                            if (await act.run(() => withCards(org.id, [{ ...p, id: p.employeeId, branchId }], () => true), `one-${p.employeeId}`)) done(ht.issuedSome(1));
                          }}
                          pending={act.pending === `one-${p.employeeId}`}
                        />
                      )}
                      <MoreMenu what={p.fullName} actions={actions} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}

      {open?.kind === 'replace' && open.person.card && (
        <ReplaceDialog orgId={org.id} person={open.person} cardId={open.person.card.cardId} onClose={() => setOpen(null)} onDone={(cardNo) => done(ht.replaceDone(cardNo))} />
      )}
      {open?.kind === 'cancel' && open.person.card && (
        <CancelDialog orgId={org.id} person={open.person} cardId={open.person.card.cardId} onClose={() => setOpen(null)} onDone={() => done(ht.cancelDone)} />
      )}
      {open?.kind === 'history' && <HistoryDialog orgId={org.id} person={open.person} onClose={() => setOpen(null)} />}
      {open?.kind === 'card' && (
        <Dialog title={rc.staffIdCard} onClose={() => setOpen(null)} narrow>
          <IdCardPanel info={cardOf(open.person)} />
        </Dialog>
      )}
    </>
  );
}

function IssueOne({ person, busy, pending, onIssue }: { person: CardHolder; busy: boolean; pending: boolean; onIssue: () => Promise<void> }) {
  return (
    <button type="button" className="btn btn-text" disabled={busy} onClick={() => void onIssue()} aria-label={`${ht.issueOne}: ${person.fullName}`}>
      {pending ? t.saving : ht.issueOne}
    </button>
  );
}

function ReplaceDialog({ orgId, person, cardId, onClose, onDone }: { orgId: string; person: CardHolder; cardId: string; onClose: () => void; onDone: (cardNo: string) => void }) {
  const [reason, setReason] = useState<ReplaceReason>('LOST');
  const [note, setNote] = useState('');
  const { busy, error, submit } = useSubmit(async () => {
    const out = await replaceCard(orgId, person.employeeId, cardId, reason, note.trim());
    onDone(out.cardNo);
  });
  return (
    <Dialog title={ht.replaceTitle(person.fullName)} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <p className="muted">{ht.replaceIntro}</p>
        <SelectField name="reason" label={ht.reasonLabel} value={reason} onChange={setReason} options={REPLACE_REASONS.map((r) => ({ value: r, label: ht.replaceReasons[r] }))} />
        <TextField name="note" label={ht.cardNote} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ht.replace} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

function CancelDialog({ orgId, person, cardId, onClose, onDone }: { orgId: string; person: CardHolder; cardId: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState<CancelReason>('LOST');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const noteMissing = reason === 'OTHER' && note.trim().length < 3;
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (noteMissing) return;
    await cancelCard(orgId, person.employeeId, cardId, reason, note.trim());
    onDone();
  });
  return (
    <Dialog title={ht.cancelTitle(person.fullName)} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <p className="muted">{ht.cancelIntro}</p>
        <SelectField name="reason" label={ht.reasonLabel} value={reason} onChange={setReason} options={CANCEL_REASONS.map((r) => ({ value: r, label: ht.cancelReasons[r] }))} />
        <TextField name="note" label={ht.cardNote} value={note} onChange={setNote} error={touched && noteMissing ? ht.cardNoteNeeded : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ht.cancelCard} onCancel={onClose} danger />
      </form>
    </Dialog>
  );
}

function HistoryDialog({ orgId, person, onClose }: { orgId: string; person: CardHolder; onClose: () => void }) {
  const history = useAsync(() => cardHistory(orgId, person.employeeId), [orgId, person.employeeId]);
  return (
    <Dialog title={`${ht.cardHistory}: ${person.fullName}`} onClose={onClose} narrow>
      {history.loading ? (
        <SkeletonRows rows={3} />
      ) : history.error ? (
        <ErrorState message={history.error} onRetry={history.reload} />
      ) : !history.data?.length ? (
        <p className="muted">{ht.cardHistoryEmpty}</p>
      ) : (
        <ol className="timeline">
          {history.data.map((c) => (
            <li key={c.cardId}>
              <strong className="mono">{ht.idCardOf(c.cardNo, c.issueNo)}</strong> <Badge tone={c.status === 'ISSUED' ? 'ok' : 'muted'}>{ht.cardStatus[c.status]}</Badge>
              <div className="small">
                {ht.cardWhy[c.why]}
                {c.note ? `: ${c.note}` : ''}
              </div>
              <div className="muted small">{ht.idIssuedOn(shortDay(c.issuedAt), c.issuedByName)}</div>
              {c.endedAt && (
                <div className="muted small">
                  {ht.cardEnded(
                    shortDay(c.endedAt),
                    c.endedByName,
                    `${ht.cardStatus[c.status]}${c.endReason ? `, ${(ht.replaceReasons[c.endReason] ?? ht.cancelReasons[c.endReason] ?? c.endReason).toLowerCase()}` : ''}`,
                  )}
                  {c.endNote ? `: ${c.endNote}` : ''}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      <p className="muted small">
        {lt.employeeId}: <span className="mono">{person.code}</span>
      </p>
    </Dialog>
  );
}
