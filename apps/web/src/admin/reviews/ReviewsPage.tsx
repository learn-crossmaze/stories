// Organization → Weekly reviews (docs/REVIEWS.md): one review a week at the branch chosen in the top bar. Started with
// the week's figures (the parts the reader may see), its agenda starts from what they suggest and the action points
// still to do; then the minutes, who came, and action points with an owner and a due date, which come back every
// week until done. A notice about an action point opens its week here (?branch=…&week=…).
// Server: functions/src/reviews.
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import {
  type ActionPoint,
  addAction,
  type AgendaItem,
  closeReview,
  getReview,
  listReviews,
  mondayOf,
  overdue,
  refreshFigures,
  reopenReview,
  type ReviewList,
  type ReviewWeek,
  saveReview,
  setActionDone,
  startReview,
  type Suggestion,
  updateAction,
  type WeekFigures,
} from '../../data/reviews';
import { confirmAsk } from '../../shared/askHost';
import { addDays, todayIST } from '../../shared/dates';
import { day, money, when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { rv } from '../../strings/reviews';
import { Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice, Stat } from '../components/kit';
import { useWorkspace } from '../Workspace';

const ReviewBadge = makeStatusBadge<'OPEN' | 'CLOSED'>({ OPEN: 'info', CLOSED: 'ok' }, rv.status);
const WEEKS_LISTED = 12;
const weekLabel = (monday: string) => rv.weekOf(day(monday));
const at = (ms: number | null) => (ms === null ? '—' : when(new Date(ms)));

/** The weeks to choose from: the latest ones, and any older week with a review. */
export function weekChoices(list: ReviewList): { value: string; label: string }[] {
  const weeks = new Set(Array.from({ length: WEEKS_LISTED }, (_, i) => addDays(list.thisWeek, -7 * i)));
  for (const r of list.reviews) weeks.add(r.week);
  const status = new Map(list.reviews.map((r) => [r.week, r.status]));
  return [...weeks]
    .sort()
    .reverse()
    .map((w) => {
      const s = status.get(w);
      const notes = [w === list.thisWeek ? rv.thisWeek : '', s === 'CLOSED' ? rv.closedMark : s === 'OPEN' ? rv.openMark : ''].filter(Boolean);
      return { value: w, label: notes.length ? `${weekLabel(w)} (${notes.join(', ')})` : weekLabel(w) };
    });
}

/** The agenda a review starts with: what the figures suggest, and the action points still to do. */
export function startingAgenda(suggested: Suggestion[], openActions: number): AgendaItem[] {
  const items = suggested.map((s) => ({ text: rv.suggestion[s.key](s.value, s.previous), done: false }));
  if (openActions) items.push({ text: rv.carriedOver(openActions), done: false });
  return items;
}

/** `standing`: counted as it stood when the figures were taken, not for a week, so it has no week before. */
type Row = { label: string; now: number; before: number | null; money?: boolean; standing?: boolean };

/** The figures as table sections, the parts the reader may see only. */
export function figureRows(week: WeekFigures, previous: WeekFigures | null): { title: string; rows: Row[] }[] {
  const p = previous;
  const out: { title: string; rows: Row[] }[] = [];
  if (week.members) {
    out.push({
      title: rv.part.members,
      rows: [
        { label: rv.row.joined, now: week.members.joined, before: p?.members?.joined ?? null },
        { label: rv.row.renewalsDue, now: week.members.renewalsDue, before: p?.members?.renewalsDue ?? null },
        { label: rv.row.renewed, now: week.members.renewed, before: p?.members?.renewed ?? null },
        ...(week.endingNextWeek !== null ? [{ label: rv.row.endingNextWeek, now: week.endingNextWeek, before: null, standing: true }] : []),
      ],
    });
  }
  if (week.lending) {
    out.push({
      title: rv.part.lending,
      rows: [
        { label: rv.row.issued, now: week.lending.issued, before: p?.lending?.issued ?? null },
        { label: rv.row.returned, now: week.lending.returned, before: p?.lending?.returned ?? null },
        { label: rv.row.exchanges, now: week.lending.exchanges, before: p?.lending?.exchanges ?? null },
      ],
    });
  }
  if (week.reservations) {
    out.push({
      title: rv.part.reservations,
      rows: [
        { label: rv.row.waiting, now: week.reservations.waiting, before: null, standing: true },
        { label: rv.row.holds, now: week.reservations.holds, before: null, standing: true },
      ],
    });
  }
  if (week.payments) {
    out.push({
      title: rv.part.payments,
      rows: [
        { label: rv.row.payments, now: week.payments.payments, before: p?.payments?.payments ?? null },
        { label: rv.row.amount, now: week.payments.amountMinor, before: p?.payments?.amountMinor ?? null, money: true },
      ],
    });
  }
  if (week.deliveries) {
    out.push({
      title: rv.part.deliveries,
      rows: [
        { label: rv.row.requested, now: week.deliveries.requested, before: p?.deliveries?.requested ?? null },
        { label: rv.row.completed, now: week.deliveries.completed, before: p?.deliveries?.completed ?? null },
      ],
    });
  }
  if (week.attendance) {
    out.push({
      title: rv.part.attendance,
      rows: [
        { label: rv.row.presentDays, now: week.attendance.presentDays, before: p?.attendance?.presentDays ?? null },
        { label: rv.row.lateDays, now: week.attendance.lateDays, before: p?.attendance?.lateDays ?? null },
        { label: rv.row.leaveDays, now: week.attendance.leaveDays, before: p?.attendance?.leaveDays ?? null },
        { label: rv.row.absentDays, now: week.attendance.absentDays, before: p?.attendance?.absentDays ?? null },
      ],
    });
  }
  return out;
}

function Figures({ data }: { data: ReviewWeek }) {
  const review = data.review!;
  if (!data.figures) return <p className="muted">{rv.noFigures}</p>;
  const parts = figureRows(data.figures.week, data.figures.previous);
  const show = (r: Row, v: number | null) => (v === null ? '—' : r.money ? money(v) : String(v));
  return (
    <>
      <p className="muted small">{rv.figuresAsOf(at(review.figuresAt), review.complete)}</p>
      {parts.length ? (
        <table className="table report-table">
          <caption className="sr-only">{rv.figures}</caption>
          <thead>
            <tr>
              <th scope="col">{rv.colWhat}</th>
              <th scope="col" className="num">
                {rv.colWeek}
              </th>
              <th scope="col" className="num">
                {rv.colBefore}
              </th>
            </tr>
          </thead>
          {parts.map((s) => (
            <tbody key={s.title}>
              <tr className="report-section">
                <th scope="colgroup" colSpan={3}>
                  {s.title}
                </th>
              </tr>
              {s.rows.map((r) => (
                <tr key={r.label}>
                  <th scope="row">{r.label}</th>
                  <td className="num">{show(r, r.now)}</td>
                  <td className="num">{show(r, r.before)}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      ) : (
        <p className="muted">{rv.noFigures}</p>
      )}
      {parts.some((s) => s.rows.some((r) => r.standing)) && <p className="muted small">{rv.standingNote}</p>}
      {Object.values(data.sees).some((v) => !v) && <p className="muted small">{rv.notShown}</p>}
    </>
  );
}

/** The agenda, who came and the minutes: saved together, refused if someone else saved since (CHANGED_MEANWHILE). */
function Notes({ orgId, data, onSaved }: { orgId: string; data: ReviewWeek; onSaved: () => void }) {
  const review = data.review!;
  const open = data.actions.filter((a) => a.status === 'OPEN').length;
  const [agenda, setAgenda] = useState<AgendaItem[]>(() => (review.agenda.length ? review.agenda : startingAgenda(data.suggested, open)));
  const [attendees, setAttendees] = useState(review.attendees);
  const [minutes, setMinutes] = useState(review.minutes);
  const readOnly = review.status === 'CLOSED';
  const setItem = (i: number, patch: Partial<AgendaItem>) => setAgenda((a) => a.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const suggestedMissing = startingAgenda(data.suggested, open).filter((s) => !agenda.some((a) => a.text === s.text));
  const { busy, error, issues, submit } = useSubmit(async () => {
    await saveReview(orgId, data.branch.id, data.week, {
      version: review.version,
      agenda: agenda.map((a) => ({ text: a.text.trim(), done: a.done })).filter((a) => a.text),
      minutes: minutes.trim(),
      attendees: attendees.trim(),
    });
    onSaved();
  });
  if (readOnly) {
    return (
      <section className="card review-notes" aria-labelledby="rv-agenda">
        <h2 id="rv-agenda">{rv.agenda}</h2>
        {review.agenda.length ? (
          <ol>
            {review.agenda.map((a, i) => (
              <li key={i}>
                {a.done && <Icon name="check" />} {a.text}
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted">—</p>
        )}
        <h3>{rv.attendees}</h3>
        <p>{review.attendees || '—'}</p>
        <h3>{rv.minutes}</h3>
        <p className="review-minutes">{review.minutes || '—'}</p>
      </section>
    );
  }
  return (
    <section className="card review-notes" aria-labelledby="rv-agenda">
      <h2 id="rv-agenda">{rv.agenda}</h2>
      <p className="muted small">{rv.agendaHint}</p>
      <Form onSubmit={submit} issues={issues}>
        <ol className="review-agenda">
          {agenda.map((a, i) => (
            <li key={i} className="review-agenda-item">
              <input type="checkbox" checked={a.done} onChange={(e) => setItem(i, { done: e.target.checked })} aria-label={rv.agendaDone(i + 1)} />
              <TextField name={`agenda.${i}.text`} label={rv.agendaItem(i + 1)} value={a.text} onChange={(text) => setItem(i, { text })} />
              <button type="button" className="btn btn-text" onClick={() => setAgenda((x) => x.filter((_, j) => j !== i))} aria-label={rv.removeItem(i + 1)}>
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ol>
        <div className="row">
          <button type="button" className="btn btn-outlined" onClick={() => setAgenda((x) => [...x, { text: '', done: false }])} disabled={agenda.length >= 30}>
            <Icon name="plus" /> {rv.addItem}
          </button>
          {suggestedMissing.length > 0 && (
            <button type="button" className="btn btn-text" onClick={() => setAgenda((x) => [...x, ...suggestedMissing].slice(0, 30))}>
              {rv.addSuggested}
            </button>
          )}
        </div>
        <TextField name="attendees" label={rv.attendees} hint={rv.attendeesHint} value={attendees} onChange={setAttendees} />
        <TextArea name="minutes" label={rv.minutes} hint={rv.minutesHint} rows={8} value={minutes} onChange={setMinutes} />
        <FormError error={error} />
        <button type="submit" className="btn btn-filled" disabled={busy}>
          {busy ? t.saving : rv.save}
        </button>
      </Form>
    </section>
  );
}

type Editing = { action?: ActionPoint } | null;

function ActionDialog({ orgId, data, editing, onClose, onSaved }: { orgId: string; data: ReviewWeek; editing: NonNullable<Editing>; onClose: () => void; onSaved: (message: string) => void }) {
  const a = editing.action;
  const known = a?.owner.uid && data.people.some((p) => p.uid === a.owner.uid);
  const [f, setF] = useState({
    text: a?.text ?? '',
    owner: a ? (known ? a.owner.uid! : '') : (data.people[0]?.uid ?? ''),
    ownerName: a && !known ? a.owner.name : '',
    dueOn: a?.dueOn ?? addDays(data.week, 7),
    note: a?.note ?? '',
  });
  const set =
    <K extends keyof typeof f>(k: K) =>
    (v: (typeof f)[K]) =>
      setF((s) => ({ ...s, [k]: v }));
  const [touched, setTouched] = useState(false);
  const errors = {
    text: f.text.trim().length >= 3 ? undefined : t.required,
    ownerName: f.owner || f.ownerName.trim().length >= 2 ? undefined : t.required,
    dueOn: /^\d{4}-\d{2}-\d{2}$/.test(f.dueOn) ? undefined : t.required,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const body = { text: f.text.trim(), ownerUid: f.owner || null, ownerName: f.owner ? '' : f.ownerName.trim(), dueOn: f.dueOn };
    if (a) await updateAction(orgId, a.id, { ...body, note: f.note.trim() });
    else await addAction(orgId, data.branch.id, data.week, body);
    onSaved(a ? rv.actionChanged : rv.actionAdded);
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={a ? rv.editAction : rv.addAction} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <div className="span-2">
          <TextField name="text" label={rv.actionText} value={f.text} onChange={set('text')} error={err('text')} />
        </div>
        <SelectField
          name="ownerUid"
          label={rv.owner}
          value={f.owner}
          onChange={set('owner')}
          options={[...data.people.map((p) => ({ value: p.uid, label: p.name })), { value: '', label: rv.ownerOther }]}
        />
        {!f.owner && <TextField name="ownerName" label={rv.ownerName} value={f.ownerName} onChange={set('ownerName')} error={err('ownerName')} />}
        <TextField name="dueOn" label={rv.dueOn} type="date" value={f.dueOn} onChange={set('dueOn')} error={err('dueOn')} />
        {a && (
          <div className="span-2">
            <TextField name="note" label={rv.note} hint={rv.noteHint} value={f.note} onChange={set('note')} />
          </div>
        )}
        <div className="span-2">
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
        </div>
      </Form>
    </Dialog>
  );
}

function Actions({ orgId, data, onChanged }: { orgId: string; data: ReviewWeek; onChanged: (message?: string) => void }) {
  const [editing, setEditing] = useState<Editing>(null);
  const act = useAction();
  const closed = data.review?.status === 'CLOSED';
  const today = todayIST();
  const toggle = (a: ActionPoint) => void act.run(() => setActionDone(orgId, a.id, a.status === 'OPEN'), a.id).then((ok) => ok && onChanged());
  return (
    <section className="review-actions" aria-labelledby="rv-actions">
      <div className="page-header-row">
        <div>
          <h2 id="rv-actions">{rv.actions}</h2>
          <p className="muted small">{closed ? rv.closedActions : rv.actionsHint}</p>
        </div>
        {!closed && (
          <button type="button" className="btn btn-filled" onClick={() => setEditing({})}>
            <Icon name="plus" /> {rv.addAction}
          </button>
        )}
      </div>
      {act.error && <Notice tone="error">{act.error}</Notice>}
      {data.actions.length ? (
        <TableWrap label={rv.actions}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{rv.colAction}</th>
                <th scope="col">{rv.colOwner}</th>
                <th scope="col">{rv.colDue}</th>
                <th scope="col">{rv.colRaised}</th>
                <th scope="col">{rv.colStatus}</th>
                {!closed && <th scope="col">{rv.colActions}</th>}
              </tr>
            </thead>
            <tbody>
              {data.actions.map((a) => (
                <tr key={a.id}>
                  <td data-label={rv.colAction}>
                    {a.text}
                    {a.note && <span className="muted small"> · {a.note}</span>}
                  </td>
                  <td data-label={rv.colOwner}>{a.owner.name}</td>
                  <td data-label={rv.colDue}>
                    {day(a.dueOn)} {overdue(a, today) && <Badge tone="danger">{rv.overdue}</Badge>}
                  </td>
                  <td data-label={rv.colRaised}>{weekLabel(a.raisedWeek)}</td>
                  <td data-label={rv.colStatus}>
                    <Badge tone={a.status === 'DONE' ? 'ok' : 'info'}>{rv.actionStatus[a.status]}</Badge>
                    {a.doneWeek && <span className="muted small"> {rv.doneIn(day(a.doneWeek))}</span>}
                  </td>
                  {!closed && (
                    <td data-label={rv.colActions}>
                      <div className="row" role="group" aria-label={rv.actionsFor(a.text)}>
                        <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => toggle(a)}>
                          {a.status === 'OPEN' ? rv.markDone : rv.markUndone}
                        </button>
                        {a.status === 'OPEN' && (
                          <button type="button" className="btn btn-text" onClick={() => setEditing({ action: a })}>
                            {t.edit}
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : (
        <p className="muted">{rv.noActions}</p>
      )}
      {editing && <ActionDialog orgId={orgId} data={data} editing={editing} onClose={() => setEditing(null)} onSaved={(m) => onChanged(m)} />}
    </section>
  );
}

function WeekView({ orgId, branchId, week, onChanged }: { orgId: string; branchId: string; week: string; onChanged: () => void }) {
  const data = useAsync(() => getReview(orgId, branchId, week), [orgId, branchId, week]);
  const act = useAction();
  const [message, setMessage] = useState<string | null>(null);
  if (data.loading && !data.data) return <SkeletonRows rows={8} />;
  if (data.error || !data.data) return <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />;
  const d = data.data;
  const changed = (text?: string) => {
    setMessage(text ?? null);
    data.reload();
    onChanged();
  };
  const run = (key: string, fn: () => Promise<unknown>, done: string) => void act.run(fn, key).then((ok) => ok && changed(done));
  if (!d.review) {
    return (
      <div className="card review-start">
        <EmptyState icon="calendar" title={rv.notStarted} message={rv.notStartedHint} />
        {act.error && <Notice tone="error">{act.error}</Notice>}
        <button type="button" className="btn btn-filled" disabled={act.busy} onClick={() => run('start', () => startReview(orgId, branchId, week), rv.started)}>
          {rv.start}
        </button>
      </div>
    );
  }
  const r = d.review;
  const ask = async (close: boolean) => {
    const yes = await confirmAsk(close ? { title: rv.closeAsk, message: rv.closeAskMessage, confirmLabel: rv.close } : { title: rv.reopenAsk, message: rv.reopenAskMessage, confirmLabel: rv.reopen });
    if (yes) run(close ? 'close' : 'reopen', () => (close ? closeReview(orgId, branchId, week, r.version) : reopenReview(orgId, branchId, week, r.version)), close ? rv.closed : rv.reopened);
  };
  return (
    <div className="review">
      <div className="row review-status">
        <ReviewBadge status={r.status} />
        {r.status === 'CLOSED' && <span className="muted small">{rv.closedNote(at(r.closedAt))}</span>}
        {r.status === 'OPEN' && (
          <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => run('refresh', () => refreshFigures(orgId, branchId, week, r.version), rv.refreshed)}>
            <Icon name="refresh" /> {rv.refresh}
          </button>
        )}
        <button type="button" className={`btn ${r.status === 'OPEN' ? 'btn-filled' : 'btn-outlined'}`} disabled={act.busy} onClick={() => void ask(r.status === 'OPEN')}>
          {r.status === 'OPEN' ? rv.close : rv.reopen}
        </button>
      </div>
      {message && <Notice tone="ok">{message}</Notice>}
      {act.error && <Notice tone="error">{act.error}</Notice>}
      <div className="review-grid">
        <section className="card" aria-labelledby="rv-figures">
          <h2 id="rv-figures">{rv.figures}</h2>
          <Figures data={d} />
          <h3>{rv.suggested}</h3>
          {d.suggested.length ? (
            <ul className="attention-list">
              {d.suggested.map((s) => (
                <li key={s.key}>
                  <Icon name="alert" /> {rv.suggestion[s.key](s.value, s.previous)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{rv.noSuggestions}</p>
          )}
        </section>
        {/* A fresh form for each saved version: what the server holds is what it shows. */}
        <Notes key={`${r.version}-${r.status}`} orgId={orgId} data={d} onSaved={() => changed(rv.saved)} />
      </div>
      <Actions orgId={orgId} data={d} onChanged={changed} />
    </div>
  );
}

function ReviewsFor({ orgId, branchId, asked }: { orgId: string; branchId: string; asked: string | null }) {
  const list = useAsync(() => listReviews(orgId, branchId), [orgId, branchId]);
  const [week, setWeek] = useState<string | null>(asked ? mondayOf(asked) : null);
  if (list.loading && !list.data) return <SkeletonRows rows={6} />;
  if (list.error || !list.data) return <ErrorState message={list.error ?? t.errorGeneric} onRetry={list.reload} />;
  const l = list.data;
  const shown = week && week <= l.thisWeek ? week : l.thisWeek;
  return (
    <>
      <div className="row review-controls">
        <SelectField label={rv.week} value={shown} onChange={setWeek} options={weekChoices(l)} />
        <Stat label={rv.openActions} value={l.openActions} />
        <Stat label={rv.overdueActions} value={l.overdueActions} tone={l.overdueActions ? 'bad' : undefined} />
      </div>
      <WeekView key={shown} orgId={orgId} branchId={branchId} week={shown} onChanged={list.reload} />
    </>
  );
}

export function ReviewsPage() {
  const { org, myBranches, branch, setBranchId } = useWorkspace();
  const [params] = useSearchParams();
  const askedBranch = params.get('branch');
  const askedWeek = params.get('week');
  // A link names the branch: work there, if the person works there. Once per link, so choosing another branch in the
  // top bar afterwards isn't undone.
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (!askedBranch || followed.current === askedBranch || !myBranches.some((b) => b.id === askedBranch)) return;
    followed.current = askedBranch;
    if (askedBranch !== branch?.id) setBranchId(askedBranch);
  }, [askedBranch, branch?.id, myBranches, setBranchId]);
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <h1>{rv.nav}</h1>
        <p className="muted">{rv.intro}</p>
      </header>
      <NeedBranch>{(branchId) => <ReviewsFor key={branchId} orgId={org.id} branchId={branchId} asked={askedWeek && /^\d{4}-\d{2}-\d{2}$/.test(askedWeek) ? askedWeek : null} />}</NeedBranch>
    </>
  );
}
