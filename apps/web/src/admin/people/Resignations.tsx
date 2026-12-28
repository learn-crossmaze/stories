// Resignations (docs/HRMS.md §16; docs/DECISIONS.md D65): staff hand theirs in from their own login (My employment →
// Resignation) and may withdraw it until HR accepts it; HR accepts with the last working day (another day than the one
// proposed needs a reason) and works through the exit checklist. The hourly job moves the person to offboarding the
// day after their last day; completing the offboarding (on their record) ends their access, as before.
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { type Employee, myEmployee } from '../../data/hr';
import {
  acceptResignation,
  type AssetWaiver,
  changeLastDay,
  checkExitItem,
  isOpen,
  lineAndNotice,
  myResignations,
  refuseResignation,
  type Resignation,
  resignationsIn,
  submitResignation,
  teamResignations,
  withdrawResignation,
} from '../../data/resignations';
import { paths } from '../../paths';
import { confirmAsk } from '../../shared/askHost';
import { addDays, todayIST } from '../../shared/dates';
import { day } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap, type Tone } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ht } from '../../strings/hr';
import { rz } from '../../strings/resignations';
import { Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

const TONES: Record<Resignation['status'], Tone> = { SUBMITTED: 'warn', ACCEPTED: 'info', REFUSED: 'muted', WITHDRAWN: 'muted', COMPLETED: 'muted' };
export const ResignationBadge = ({ status }: { status: Resignation['status'] }) => <Badge tone={TONES[status]}>{rz.status[status]}</Badge>;

type View = 'open' | 'notice' | 'closed';
const inView = (r: Resignation, v: View) =>
  v === 'open' ? r.status === 'SUBMITTED' : v === 'notice' ? r.status === 'ACCEPTED' : r.status === 'WITHDRAWN' || r.status === 'COMPLETED' || r.status === 'REFUSED';

function AcceptDialog({ orgId, r, onClose, onDone }: { orgId: string; r: Resignation; onClose: () => void; onDone: (day: string) => void }) {
  const [lastDay, setLastDay] = useState(r.proposedLastDay < todayIST() ? todayIST() : r.proposedLastDay);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const differs = lastDay !== r.proposedLastDay;
  const shortened = !!lastDay && lastDay < r.noticeEndDate;
  // A different day, or a notice cut short (even on the day they asked for), is kept with its reason.
  const needsReason = differs || shortened;
  const dayError = !lastDay || lastDay < todayIST() ? rz.pastDay : undefined;
  const reasonError = needsReason && reason.trim().length < 3 ? rz.reasonShort : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (dayError || reasonError) return;
    await acceptResignation(orgId, r.id, lastDay, needsReason ? reason.trim() : '');
    onDone(lastDay);
  });
  return (
    <Dialog title={rz.acceptTitle(r.employeeName)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p>{rz.acceptBody(day(r.proposedLastDay), day(r.noticeEndDate))}</p>
        {r.reason && (
          <p className="muted">
            {rz.reasonLabel}: {r.reason}
          </p>
        )}
        <TextField label={rz.lastDay} name="lastDay" type="date" value={lastDay} onChange={setLastDay} error={touched ? dayError : undefined} />
        {shortened && <Notice tone="warn">{rz.shortenedNote}</Notice>}
        {needsReason && (
          <TextArea label={differs ? rz.changeReason : rz.shortenReason} name="reason" value={reason} onChange={setReason} hint={rz.changeReasonHint} error={touched ? reasonError : undefined} />
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={rz.accept} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Refuses a resignation with the reason the person sees (2026-12-24, D145). */
function RefuseDialog({ orgId, r, onClose, onDone }: { orgId: string; r: Resignation; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const reasonError = reason.trim().length < 3 ? rz.reasonShort : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (reasonError) return;
    await refuseResignation(orgId, r.id, reason.trim());
    onDone();
  });
  return (
    <Dialog title={rz.refuseTitle(r.employeeName)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p>{rz.refuseBody}</p>
        <TextArea label={rz.refuseReason} name="reason" value={reason} onChange={setReason} hint={rz.refuseReasonHint} error={touched ? reasonError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={rz.refuse} onCancel={onClose} danger />
      </Form>
    </Dialog>
  );
}

/** Changes the last working day after accepting: an early release, or a later day (2026-12-24, D145). */
function ChangeDayDialog({ orgId, r, onClose, onDone }: { orgId: string; r: Resignation; onClose: () => void; onDone: (day: string) => void }) {
  const current = r.agreedLastDay ?? r.proposedLastDay;
  const [lastDay, setLastDay] = useState(current);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const dayError = !lastDay || lastDay < todayIST() ? rz.pastDay : lastDay === current ? rz.sameDay : undefined;
  const reasonError = reason.trim().length < 3 ? rz.reasonShort : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (dayError || reasonError) return;
    await changeLastDay(orgId, r.id, lastDay, reason.trim());
    onDone(lastDay);
  });
  return (
    <Dialog title={rz.changeTitle(r.employeeName)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p>{rz.changeBody(day(current), day(r.noticeEndDate))}</p>
        <TextField label={rz.newLastDay} name="lastDay" type="date" value={lastDay} onChange={setLastDay} error={touched ? dayError : undefined} />
        {lastDay && lastDay < r.noticeEndDate && lastDay < current && <Notice tone="warn">{rz.earlyNote}</Notice>}
        <TextArea label={rz.changeWhy} name="reason" value={reason} onChange={setReason} hint={rz.changeWhyHint} error={touched ? reasonError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={rz.changeDay} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function ExitDialog({ orgId, r, canTick, onClose, onChanged }: { orgId: string; r: Resignation; canTick: boolean; onClose: () => void; onChanged: () => void }) {
  const [items, setItems] = useState(r.exit ?? []);
  const [notes, setNotes] = useState<Record<string, string>>(Object.fromEntries((r.exit ?? []).map((i) => [i.key, i.note ?? ''])));
  const [waiver, setWaiver] = useState<AssetWaiver | ''>(r.exit?.find((i) => i.key === 'assets')?.waiver ?? '');
  const act = useAction();
  const toggle = async (key: string, done: boolean) => {
    const why = key === 'assets' && done && waiver ? waiver : null;
    const ok = await act.run(() => checkExitItem(orgId, r.id, key, done, notes[key] ?? '', why), key);
    if (ok) {
      setItems((list) => list.map((i) => (i.key === key ? { ...i, done, note: notes[key] || null, waiver: done ? why : null } : i)));
      onChanged();
    }
  };
  const done = items.filter((i) => i.done).length;
  return (
    <Dialog title={rz.exitFor(r.employeeName)} onClose={onClose}>
      <p className="muted">{rz.exitIntro}</p>
      <p>{rz.exitDone(done, items.length)}</p>
      <FormError error={act.error} />
      <ul className="plain-list">
        {items.map((i) => {
          // Assets still held: the item ticks itself once they are taken back; ticking it now needs the reason.
          const held = i.key === 'assets' ? (i.held ?? []) : [];
          const asking = held.length > 0 && !i.done && canTick;
          return (
            <li key={i.key}>
              <div>
                <strong>{i.label}</strong> {i.done ? <Badge tone="ok">{rz.markDone}</Badge> : <Badge tone="muted">{rz.markNotDone}</Badge>}
                {held.length > 0 && <div className="small">{rz.assetsHeld(held.map((a) => `${a.tag} ${a.name}`).join(', '))}</div>}
                {i.key === 'assets' && !held.length && <div className="small muted">{rz.assetsNone}</div>}
                {i.key === 'assets' && i.done && i.waiver && <div className="small muted">{rz.waivers[i.waiver]}</div>}
                {asking && (
                  <>
                    <SelectField
                      label={rz.waiverLabel}
                      name="waiver"
                      value={waiver}
                      onChange={(v) => setWaiver(v)}
                      options={[{ value: '' as const, label: rz.waiverNone }, ...(['WRITE_OFF', 'RECOVER_LATER'] as const).map((w) => ({ value: w, label: rz.waivers[w] }))]}
                    />
                    <TextField label={rz.exitNote} name="note-assets" value={notes.assets ?? ''} onChange={(v) => setNotes((n) => ({ ...n, assets: v }))} hint={rz.waiverNoteHint} />
                  </>
                )}
                {i.key === 'settlement' && canTick && (
                  <TextField label={rz.exitNote} name={`note-${i.key}`} value={notes[i.key] ?? ''} onChange={(v) => setNotes((n) => ({ ...n, [i.key]: v }))} hint={rz.settlementNoteHint} />
                )}
                {i.key !== 'settlement' && !asking && i.note && <div className="small muted">{i.note}</div>}
              </div>
              {canTick && (
                <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void toggle(i.key, !i.done)} aria-label={`${i.done ? rz.markNotDone : rz.markDone}: ${i.label}`}>
                  {act.pending === i.key ? t.saving : i.done ? rz.markNotDone : rz.markDone}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <div className="dialog-actions">
        <button type="button" className="btn btn-filled" onClick={onClose}>
          {t.close}
        </button>
      </div>
    </Dialog>
  );
}

/** People → Resignations: HR's list at their branches; someone who sees no employees sees their own people's. */
export function ResignationsPage() {
  const { claims, user } = useAuth();
  const { org, branchName } = useWorkspace();
  const scope = org ? branchScope(claims, org.id) : 'ALL';
  const seesStaff = !!org && can(claims, 'employees.view', org.id);
  const list = useAsync(
    () => (!org ? Promise.resolve([]) : seesStaff ? resignationsIn(org.id, scope) : teamResignations(org.id, user?.uid ?? '')),
    [org?.id, seesStaff, JSON.stringify(scope), user?.uid],
  );
  const [view, setView] = useState<View>('open');
  const [accepting, setAccepting] = useState<Resignation | null>(null);
  const [refusing, setRefusing] = useState<Resignation | null>(null);
  const [changing, setChanging] = useState<Resignation | null>(null);
  const [exit, setExit] = useState<Resignation | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  if (!org) return <NoOrgState />;
  const mayDecide = (r: Resignation) =>
    r.employeeUid !== user?.uid && (r.branchId ? can(claims, 'employees.lifecycle', org.id, r.branchId) : can(claims, 'employees.lifecycle', org.id) && scope === 'ALL');
  const rows = (list.data ?? []).filter((r) => inView(r, view));
  return (
    <>
      <header className="page-header">
        <PageTitle>{rz.navResignations}</PageTitle>
        <p className="muted">{seesStaff ? rz.listIntro : rz.teamIntro}</p>
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <div className="toolbar">
        <SelectField
          label={rz.viewLabel}
          name="view"
          value={view}
          onChange={setView}
          options={(['open', 'notice', 'closed'] as const).map((v) => ({ value: v, label: `${rz.views[v]} (${(list.data ?? []).filter((r) => inView(r, v)).length})` }))}
        />
      </div>
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !rows.length ? (
        <EmptyState icon="badge" title={rz.none} message={rz.noneHint} />
      ) : (
        <TableWrap label={rz.navResignations}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{rz.colPerson}</th>
                <th scope="col">{rz.colHandedIn}</th>
                <th scope="col">{rz.colProposed}</th>
                <th scope="col">{rz.colAgreed}</th>
                <th scope="col">{rz.colStatus}</th>
                <th scope="col">
                  <span className="sr-only">{rz.actions}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td data-label={rz.colPerson}>
                    {seesStaff ? <Link to={paths.adminEmployee(r.employeeId)}>{r.employeeName}</Link> : r.employeeName}
                    <div className="muted small">
                      {[r.designationName, r.branchId ? branchName(r.branchId) : ht.headOffice].filter(Boolean).join(' · ')}
                      {r.managerName ? ` · ${rz.managerLabel}: ${r.managerName}` : ''}
                    </div>
                    {r.reason && <div className="small">{r.reason}</div>}
                  </td>
                  <td data-label={rz.colHandedIn}>{day(r.submittedOn)}</td>
                  <td data-label={rz.colProposed}>
                    {day(r.proposedLastDay)}
                    <div className="muted small">
                      {rz.colNoticeEnd}: {day(r.noticeEndDate)}
                    </div>
                  </td>
                  <td data-label={rz.colAgreed}>
                    {r.agreedLastDay ? day(r.agreedLastDay) : '—'}
                    {r.shortened && (
                      <div>
                        <Badge tone="warn">{rz.shortened}</Badge>
                      </div>
                    )}
                    {r.changeReason && <div className="muted small">{r.changeReason}</div>}
                    {(r.changes ?? []).map((c) => (
                      <div key={c.at} className="muted small">
                        {rz.changeLine(day(c.from), day(c.to), c.early, c.reason)}
                      </div>
                    ))}
                    {r.status === 'REFUSED' && r.refuseReason && <div className="muted small">{rz.refusedCard(r.refuseReason)}</div>}
                  </td>
                  <td data-label={rz.colStatus}>
                    <ResignationBadge status={r.status} />
                  </td>
                  <td className="cell-actions">
                    {r.status === 'SUBMITTED' && mayDecide(r) && (
                      <button type="button" className="btn btn-filled" onClick={() => setAccepting(r)} aria-label={rz.acceptFor(r.employeeName)}>
                        {rz.accept}
                      </button>
                    )}
                    {r.status === 'SUBMITTED' && mayDecide(r) && (
                      <button type="button" className="btn btn-text" onClick={() => setRefusing(r)} aria-label={rz.refuseFor(r.employeeName)}>
                        {rz.refuse}
                      </button>
                    )}
                    {r.status === 'ACCEPTED' && mayDecide(r) && (
                      <button type="button" className="btn btn-text" onClick={() => setChanging(r)} aria-label={rz.changeDayFor(r.employeeName)}>
                        {rz.changeDay}
                      </button>
                    )}
                    {r.exit && (r.status === 'ACCEPTED' || r.status === 'COMPLETED') && (
                      <button type="button" className="btn btn-text" onClick={() => setExit(r)} aria-label={rz.exitLabel(r.employeeName, r.exit.filter((i) => i.done).length, r.exit.length)}>
                        {rz.exit} ({r.exit.filter((i) => i.done).length}/{r.exit.length})
                      </button>
                    )}
                    {r.employeeUid === user?.uid && r.status === 'SUBMITTED' && <span className="muted small">{rz.ownNote}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {accepting && (
        <AcceptDialog
          orgId={org.id}
          r={accepting}
          onClose={() => setAccepting(null)}
          onDone={(d) => {
            setNotice(rz.accepted(accepting.employeeName, day(d)));
            setAccepting(null);
            list.reload();
          }}
        />
      )}
      {refusing && (
        <RefuseDialog
          orgId={org.id}
          r={refusing}
          onClose={() => setRefusing(null)}
          onDone={() => {
            setNotice(rz.refused(refusing.employeeName));
            setRefusing(null);
            list.reload();
          }}
        />
      )}
      {changing && (
        <ChangeDayDialog
          orgId={org.id}
          r={changing}
          onClose={() => setChanging(null)}
          onDone={(d) => {
            setNotice(rz.changed(changing.employeeName, day(d)));
            setChanging(null);
            list.reload();
          }}
        />
      )}
      {exit && <ExitDialog orgId={org.id} r={exit} canTick={mayDecide(exit)} onClose={() => setExit(null)} onChanged={list.reload} />}
    </>
  );
}

function ResignationCard({ r }: { r: Resignation }) {
  return (
    <div className="card">
      <p>
        <ResignationBadge status={r.status} /> {rz.colHandedIn}: {day(r.submittedOn)} · {rz.colProposed}: {day(r.proposedLastDay)}
      </p>
      {r.status === 'SUBMITTED' && <p className="muted">{rz.waitingHr}</p>}
      {r.agreedLastDay && (r.status === 'ACCEPTED' || r.status === 'COMPLETED') && <p>{rz.agreedDay(day(r.agreedLastDay))}</p>}
      {r.changeReason && <p className="muted">{r.changeReason}</p>}
      {r.status === 'REFUSED' && r.refuseReason && <p>{rz.refusedCard(r.refuseReason)}</p>}
      {(r.changes ?? []).length > 0 && (
        <>
          <h3>{rz.changeHistory}</h3>
          <ul className="plain-list">
            {(r.changes ?? []).map((c) => (
              <li key={c.at}>{rz.changeLine(day(c.from), day(c.to), c.early, c.reason)}</li>
            ))}
          </ul>
        </>
      )}
      {r.exit && (
        <>
          <h3>{rz.exit}</h3>
          <ul className="plain-list">
            {r.exit.map((i) => (
              <li key={i.key}>
                {i.label} {i.done ? <Badge tone="ok">{rz.markDone}</Badge> : <Badge tone="muted">{rz.markNotDone}</Badge>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function ResignForm({ orgId, me, noticeDays, onDone }: { orgId: string; me: Employee; noticeDays: number; onDone: () => void }) {
  const noticeEnd = addDays(todayIST(), noticeDays);
  const [lastDay, setLastDay] = useState(noticeEnd);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const dayError = !lastDay || lastDay < todayIST() ? rz.pastDay : undefined;
  const reasonError = reason.trim().length < 3 ? rz.reasonShort : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (dayError || reasonError) return;
    if (!(await confirmAsk({ title: rz.submitConfirm, message: rz.submitConfirmBody, confirmLabel: rz.submit, danger: true }))) return;
    await submitResignation(orgId, lastDay, reason.trim());
    onDone();
  });
  if (me.status !== 'ACTIVE') return <p className="muted">{rz.notResignable}</p>;
  return (
    <Form onSubmit={submit} issues={issues}>
      <p>{rz.myNotice(noticeDays, day(noticeEnd))}</p>
      <TextField label={rz.myLastDay} name="lastDay" type="date" value={lastDay} onChange={setLastDay} hint={rz.myLastDayHint} error={touched ? dayError : undefined} />
      <TextArea label={rz.myReason} name="reason" value={reason} onChange={setReason} hint={rz.myReasonHint} error={touched ? reasonError : undefined} />
      <FormError error={error} />
      <button type="submit" className="btn btn-filled" disabled={busy}>
        {busy ? t.saving : rz.submit}
      </button>
    </Form>
  );
}

/** My employment → Resignation: hand it in, see where it stands, withdraw it until HR accepts it. */
export function MyResignationPage() {
  const { user } = useAuth();
  const { org } = useWorkspace();
  const data = useAsync(async () => {
    if (!org || !user) return null;
    const [me, mine, config] = await Promise.all([myEmployee(org.id, user.uid), myResignations(org.id, user.uid), lineAndNotice(org.id)]);
    return { me, mine, config };
  }, [org?.id, user?.uid]);
  const act = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  if (!org) return <NoOrgState />;
  const d = data.data;
  const current = d?.mine.find(isOpen) ?? null;
  const earlier = d?.mine.filter((r) => r !== current) ?? [];
  const noticeDays = d?.me ? ((d.me.designationId ? d.config.notice.byDesignation[d.me.designationId] : undefined) ?? d.config.notice.defaultDays) : 0;
  const withdraw = async (r: Resignation) => {
    if (!(await confirmAsk({ title: rz.withdrawConfirm, message: rz.withdrawConfirmBody, confirmLabel: rz.withdraw }))) return;
    if (await act.run(() => withdrawResignation(org.id, r.id), r.id)) {
      setNotice(rz.withdrawn);
      data.reload();
    }
  };
  return (
    <>
      <header className="page-header">
        <PageTitle>{rz.navMyResignation}</PageTitle>
        <p className="muted">{rz.myIntro}</p>
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={act.error} />
      {data.loading && !d ? (
        <SkeletonRows rows={3} />
      ) : data.error && !d ? (
        <ErrorState message={data.error} onRetry={data.reload} />
      ) : !d?.me ? (
        <EmptyState icon="badge" title={rz.noRecord} message="" />
      ) : current ? (
        <section className="section" aria-labelledby="mine-h">
          <h2 id="mine-h">{rz.current}</h2>
          <ResignationCard r={current} />
          {current.status === 'SUBMITTED' && (
            <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => void withdraw(current)}>
              {act.pending === current.id ? t.saving : rz.withdraw}
            </button>
          )}
        </section>
      ) : (
        <ResignForm
          orgId={org.id}
          me={d.me}
          noticeDays={noticeDays}
          onDone={() => {
            setNotice(rz.submitted);
            data.reload();
          }}
        />
      )}
      {earlier.length > 0 && (
        <section className="section" aria-labelledby="earlier-h">
          <h2 id="earlier-h">{rz.earlier}</h2>
          {earlier.map((r) => (
            <ResignationCard key={r.id} r={r} />
          ))}
        </section>
      )}
    </>
  );
}
