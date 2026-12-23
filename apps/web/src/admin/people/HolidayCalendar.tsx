// People → Holiday calendar: a branch's year (the organization's holidays and the branch's own changes), asking for a
// change, and HR's decisions (docs/HRMS.md §8, "Branch calendar"; docs/DECISIONS.md D61).
import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { askCalendarChange, branchCalendar, type CalendarKind, type CalendarRequest, calendarRequests, decideCalendarChange, listHolidays, withdrawCalendarChange } from '../../data/attendance';
import { todayIST } from '../../shared/dates';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import type { Sheet } from '../../shared/xlsx';
import { t } from '../../strings';
import { lr } from '../../strings/leaveRules';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { Notice } from '../components/kit';
import { exportName } from '../exports';
import { useWorkspace } from '../Workspace';

const KINDS: CalendarKind[] = ['HOLIDAY', 'WORKING_DAY', 'HALF_DAY'];
const RequestBadge = makeStatusBadge<string>({ PENDING: 'info', APPROVED: 'ok', REJECTED: 'danger', CANCELLED: 'muted' }, lr.requestStatus);
const WEEKDAY = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' });

interface Line {
  date: string;
  what: string;
  reason: string;
}

/** The year at a branch as lines: the organization's holidays, then the branch's approved changes (which win). */
function linesOf(holidays: { date: string; name: string; branchIds: string[] }[], entries: { date: string; kind: CalendarKind; reason: string }[], branchId: string): Line[] {
  const byDate = new Map<string, Line>();
  for (const h of holidays) if (!h.branchIds.length || h.branchIds.includes(branchId)) byDate.set(h.date, { date: h.date, what: lr.orgHoliday, reason: h.name });
  for (const e of entries) byDate.set(e.date, { date: e.date, what: lr.kinds[e.kind], reason: e.reason });
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function calendarSheet(lines: Line[], year: string): Sheet {
  return { name: lr.calendarSheet(year), rows: [[lr.colDate, lr.colDay, lr.colWhat, lr.colReason], ...lines.map((l) => [l.date, WEEKDAY(l.date), l.what, l.reason])] };
}

function AskDialog({ orgId, branch, onClose, onDone }: { orgId: string; branch: { id: string; name: string }; onClose: () => void; onDone: () => void }) {
  const [date, setDate] = useState(todayIST());
  const [kind, setKind] = useState<CalendarKind>('HOLIDAY');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const errors = { date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? undefined : t.required, reason: reason.trim().length >= 3 ? undefined : t.required };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.date || errors.reason) return;
    await askCalendarChange({ orgId, branchId: branch.id, date, kind, reason: reason.trim() });
    onDone();
    onClose();
  });
  return (
    <Dialog title={lr.askTitle(branch.name)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="date" label={lr.colDate} type="date" value={date} onChange={setDate} error={touched ? errors.date : undefined} />
        <SelectField name="kind" label={lr.colWhat} value={kind} onChange={setKind} options={KINDS.map((k) => ({ value: k, label: lr.kinds[k] }))} hint={lr.kindHints[kind]} />
        <TextField name="reason" label={lr.colReason} value={reason} onChange={setReason} error={touched ? errors.reason : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={lr.askChange} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

export function HolidayCalendarPage() {
  const { claims, user } = useAuth();
  const { org, myBranches, branch } = useWorkspace();
  const now = Number(todayIST().slice(0, 4));
  const [year, setYear] = useState(String(now));
  const [where, setWhere] = useState(branch?.id ?? myBranches[0]?.id ?? '');
  const [asking, setAsking] = useState(false);
  const [rejecting, setRejecting] = useState<CalendarRequest | null>(null);
  const [closing, setClosing] = useState<CalendarRequest | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const action = useAction();
  const orgId = org?.id ?? '';
  const branchId = where || myBranches[0]?.id || '';
  const data = useAsync(async () => {
    if (!orgId || !branchId) return null;
    const [holidays, entries, requests] = await Promise.all([listHolidays(orgId, year), branchCalendar(orgId, branchId, year), calendarRequests(orgId, branchId, year)]);
    return { lines: linesOf(holidays, entries, branchId), requests, branchId, year };
  }, [orgId, branchId, year]);
  if (!org) return <NoOrgState />;
  const here = myBranches.find((b) => b.id === branchId) ?? null;
  const canAsk = !!here && can(claims, 'attendance.manage', org.id, here.id);
  // HR settings are organization-wide (the server checks again).
  const canDecide = can(claims, 'hr.config', org.id) && branchScope(claims, org.id) === 'ALL';
  const shown = data.data && data.data.branchId === branchId && data.data.year === year ? data.data : null;
  const decide = (r: CalendarRequest) =>
    void action.run(async () => {
      await decideCalendarChange(org.id, r.id, 'APPROVE');
      data.reload();
    }, r.id);

  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <PageTitle>{lr.navCalendar}</PageTitle>
          <p className="muted">{lr.calendarIntro}</p>
        </div>
        {canAsk && (
          <button type="button" className="btn btn-filled" onClick={() => setAsking(true)}>
            {lr.askChange}
          </button>
        )}
      </header>
      <div className="toolbar">
        {myBranches.length > 1 && (
          <label className="field-inline">
            {lr.branch}
            <select value={branchId} onChange={(e) => setWhere(e.target.value)}>
              {myBranches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field-inline">
          {lr.year}
          <select value={year} onChange={(e) => setYear(e.target.value)}>
            {[now - 1, now, now + 1].map((y) => (
              <option key={y} value={String(y)}>
                {y}
              </option>
            ))}
          </select>
        </label>
        {shown && here && shown.lines.length > 0 && (
          <div className="list-actions">
            <ExportMenu what={lr.exportWhat(here.name, year)} build={() => ({ baseName: exportName('holiday-calendar', here.name, year), sheet: calendarSheet(shown.lines, year) })} />
          </div>
        )}
      </div>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={action.error} />
      {!here ? (
        <EmptyState icon="calendar" title={lr.calendarEmpty} message="" />
      ) : data.loading && !shown ? (
        <SkeletonRows rows={6} />
      ) : data.error || !shown ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : (
        <>
          <section className="section" aria-labelledby="calendar-year">
            <h2 id="calendar-year">{lr.calendarTitle(here.name, year)}</h2>
            {!shown.lines.length ? (
              <p className="muted">{lr.calendarEmpty}</p>
            ) : (
              <TableWrap label={lr.calendarTitle(here.name, year)}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{lr.colDate}</th>
                      <th scope="col">{lr.colDay}</th>
                      <th scope="col">{lr.colWhat}</th>
                      <th scope="col">{lr.colReason}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.lines.map((l) => (
                      <tr key={l.date}>
                        <td className="nowrap">{l.date}</td>
                        <td>{WEEKDAY(l.date)}</td>
                        <td>{l.what}</td>
                        <td>{l.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>
          <section className="section" aria-labelledby="calendar-requests">
            <h2 id="calendar-requests">{lr.requestsTitle}</h2>
            {!shown.requests.length ? (
              <p className="muted">{lr.requestsEmpty}</p>
            ) : (
              <TableWrap label={lr.requestsTitle}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{lr.colDate}</th>
                      <th scope="col">{lr.colWhat}</th>
                      <th scope="col">{lr.colReason}</th>
                      <th scope="col">{lr.colAskedBy}</th>
                      <th scope="col">{lr.colStatus}</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.requests.map((r) => {
                      const own = r.requestedBy === user?.uid;
                      const mayDecide = canDecide && !own && r.status === 'PENDING';
                      const mayClose = (own && r.status === 'PENDING') || (canDecide && (r.status === 'PENDING' || r.status === 'APPROVED'));
                      return (
                        <tr key={r.id} aria-busy={action.pending === r.id || undefined}>
                          <td className="nowrap">{r.date}</td>
                          <td>{lr.kinds[r.kind]}</td>
                          <td>
                            {r.reason}
                            {(r.cancelNote || r.decisionNote) && <div className="muted small">{r.cancelNote ?? r.decisionNote}</div>}
                          </td>
                          <td>{r.requestedByEmail ?? ''}</td>
                          <td>
                            <RequestBadge status={r.status} />
                          </td>
                          <td className="cell-actions">
                            {mayDecide && (
                              <>
                                <button type="button" className="btn btn-text" disabled={action.busy} onClick={() => decide(r)} aria-label={lr.approveFor(r.date)}>
                                  {lr.approve}
                                </button>
                                <button type="button" className="btn btn-text" disabled={action.busy} onClick={() => setRejecting(r)} aria-label={lr.rejectFor(r.date)}>
                                  {lr.reject}
                                </button>
                              </>
                            )}
                            {mayClose && (
                              <button type="button" className="btn btn-text" disabled={action.busy} onClick={() => setClosing(r)}>
                                {r.status === 'APPROVED' ? lr.undo : lr.withdraw}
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
          </section>
        </>
      )}
      {asking && here && <AskDialog orgId={org.id} branch={here} onClose={() => setAsking(false)} onDone={() => (setNotice(lr.askDone), data.reload())} />}
      {rejecting && (
        <ConfirmWithReason
          title={lr.rejectTitle(rejecting.date)}
          body={lr.rejectBody}
          confirmLabel={lr.reject}
          onClose={() => setRejecting(null)}
          onConfirm={async (note) => {
            await decideCalendarChange(org.id, rejecting.id, 'REJECT', note);
            setRejecting(null);
            data.reload();
          }}
        />
      )}
      {closing && <CloseDialog orgId={org.id} request={closing} own={closing.requestedBy === user?.uid} onClose={() => setClosing(null)} onDone={data.reload} />}
    </>
  );
}

/** Withdraw a waiting request (one's own needs no reason) or undo an approved one (HR, with a reason). */
function CloseDialog({ orgId, request, own, onClose, onDone }: { orgId: string; request: CalendarRequest; own: boolean; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const needsNote = !own;
  const invalid = needsNote && note.trim().length < 3;
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (invalid) return;
    await withdrawCalendarChange(orgId, request.id, note.trim());
    onDone();
    onClose();
  });
  const approved = request.status === 'APPROVED';
  return (
    <Dialog title={approved ? lr.undoTitle(request.date) : lr.withdrawTitle(request.date)} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <p>
          {lr.kinds[request.kind]} · {request.reason}
        </p>
        {approved && <p className="muted">{lr.undoBody}</p>}
        <TextField label={t.reasonLabel} value={note} onChange={setNote} error={touched && invalid ? t.required : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={approved ? lr.undo : lr.withdraw} onCancel={onClose} danger />
      </form>
    </Dialog>
  );
}
