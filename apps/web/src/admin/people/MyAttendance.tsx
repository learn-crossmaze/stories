// A staff member's own attendance: today's check-in card (also on the dashboard) and their month.
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { attendanceRules, type Correction, dayAfterPunch, myCorrectionCount, myCorrections, myDay, myMonth, punch, type PunchedDay, rulesAt, timeOf } from '../../data/attendance';
import { myKioskPin, setKioskPin } from '../../data/kiosk';
import { inUse, moduleStateAt } from '../../data/modules';
import { PageTitle } from '../../shared/pageTitle';
import { t } from '../../strings';
import { atx } from '../../strings/attendance';
import { monthIST, todayIST } from '../../shared/dates';
import { type Employee, myEmployee } from '../../data/hr';
import { paths } from '../../paths';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { ht } from '../../strings/hr';
import { Dialog, DialogActions, Form, FormError, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { CorrectionRequestDialog, DayFlags, MonthRecords } from './attendanceKit';

const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];
const CorrectionBadge = makeStatusBadge<Correction['status']>({ PENDING: 'info', APPROVED: 'ok', REJECTED: 'danger' }, ht.correctionStatus);

/**
 * Check in / check out for today. Renders nothing for people without an employee record. A page that has
 * already read the person's record passes it as `me`; `onPunched` tells it a punch went through.
 */
export function CheckInCard({ compact, me, onPunched }: { compact?: boolean; me?: Employee; onPunched?: () => void }) {
  const { user } = useAuth();
  const { org } = useWorkspace();
  const data = useAsync(async () => {
    if (!org || !user) return null;
    const [emp, today] = await Promise.all([me ?? myEmployee(org.id, user.uid), myDay(org.id, user.uid, todayIST())]);
    if (!emp || !WORKING.includes(emp.status)) return null;
    return { me: emp, today: today as PunchedDay | null };
  }, [org?.id, user?.uid, me?.id]);
  // Today as the last punch left it, shown over what was loaded (`over`): a new read, another person or another organization drops it.
  const [punched, setPunched] = useState<{ over: unknown; day: PunchedDay | null } | null>(null);
  const { busy, error, run } = useAction();
  if (!data.data) return null;
  const loaded = data.data;
  const today = punched?.over === loaded ? punched.day : loaded.today;
  const act = (action: 'IN' | 'OUT') =>
    run(async () => {
      const day = dayAfterPunch(await punch(org!.id, action), todayIST());
      // The answer says what the day is now, so nothing is read again (an older backend sends no times: read then).
      if (day === undefined) data.reload();
      else setPunched({ over: loaded, day });
      onPunched?.();
    });
  const status = today?.checkOut ? ht.checkedOutAt(timeOf(today.checkOut)) : today?.checkIn ? ht.checkedInAt(timeOf(today.checkIn)) : ht.notCheckedIn;
  return (
    <section className={compact ? 'card checkin-card' : 'card checkin-card checkin-card-lg'} aria-labelledby="checkin-title">
      <div>
        <h2 id="checkin-title">
          <Icon name="clock" /> {ht.todayCard}
        </h2>
        <p className="muted small">{loaded.me.shiftName ?? ht.noShift}</p>
        <p aria-live="polite">{status}</p>
        {today && <DayFlags r={today} />}
      </div>
      <div className="row">
        {!today?.checkIn && (
          <button type="button" className="btn btn-filled" disabled={busy} onClick={() => void act('IN')}>
            {ht.checkIn}
          </button>
        )}
        {today?.checkIn && !today.checkOut && (
          <button type="button" className="btn btn-filled" disabled={busy} onClick={() => void act('OUT')}>
            {ht.checkOut}
          </button>
        )}
        {compact && (
          <Link className="btn btn-text" to={paths.adminMyAttendance}>
            {ht.navMyAttendance}
          </Link>
        )}
      </div>
      <FormError error={error} />
    </section>
  );
}

/** The person's own kiosk PIN (4 to 6 digits, kept only as a keyed digest by the server), typed twice. */
function PinDialog({ orgId, onClose, onSaved }: { orgId: string; onClose: () => void; onSaved: () => void }) {
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [touched, setTouched] = useState(false);
  const errors = { pin: /^\d{4,6}$/.test(pin) ? undefined : atx.pinBad, again: again === pin ? undefined : atx.pinMismatch };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.pin || errors.again) return;
    await setKioskPin(orgId, pin);
    onSaved();
    onClose();
  });
  return (
    <Dialog title={atx.pinDialogTitle} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted small">{atx.pinDialogHint}</p>
        <TextField label={atx.newPin} name="pin" type="password" autoComplete="new-password" value={pin} onChange={setPin} error={touched ? errors.pin : undefined} />
        <TextField label={atx.repeatPin} type="password" autoComplete="new-password" value={again} onChange={setAgain} error={touched && !errors.pin ? errors.again : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Whether the person has a kiosk PIN, and setting one; shown where the branch has Check-in kiosks On. */
function KioskPinCard({ orgId }: { orgId: string }) {
  const pin = useAsync(() => myKioskPin(orgId), [orgId]);
  const [setting, setSetting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  if (!pin.data) return null;
  const locked = pin.data.lockedUntil;
  return (
    <section className="card section" aria-labelledby="kiosk-pin">
      <h2 id="kiosk-pin">{atx.pinCardTitle}</h2>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <p>{pin.data.hasPin ? atx.pinSet : atx.pinNotSet}</p>
      {locked && <p className="warn-text">{atx.pinLocked(timeOf(new Date(locked)))}</p>}
      <button type="button" className="btn btn-outlined" onClick={() => setSetting(true)}>
        {pin.data.hasPin ? atx.changePin : atx.setPin}
      </button>
      {setting && (
        <PinDialog
          orgId={orgId}
          onClose={() => setSetting(false)}
          onSaved={() => {
            setNotice(atx.pinSaved);
            pin.reload();
          }}
        />
      )}
    </section>
  );
}

/** How many corrections the person has asked for this month, where their branch limits them. */
function CorrectionsUsed({ orgId, uid, branchId }: { orgId: string; uid: string; branchId: string | null }) {
  const month = monthIST();
  const data = useAsync(async () => {
    const [rules, used] = await Promise.all([attendanceRules(orgId), myCorrectionCount(orgId, uid, month)]);
    return { limit: rulesAt(rules, branchId).correctionsPerMonth, used };
  }, [orgId, uid, branchId, month]);
  if (!data.data?.limit) return null;
  return <p className="muted small">{atx.correctionsUsed(data.data.used, data.data.limit)}</p>;
}

export function MyAttendancePage() {
  const { user } = useAuth();
  const { org, modules } = useWorkspace();
  const [month, setMonth] = useState(monthIST());
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const me = useAsync(() => (org && user ? myEmployee(org.id, user.uid) : Promise.resolve(null)), [org?.id, user?.uid]);
  // Own records are found by the account, so neither read waits for the employee record.
  const records = useAsync(() => (org && user ? myMonth(org.id, user.uid, month) : Promise.resolve([])), [org?.id, user?.uid, month]);
  const corrections = useAsync(() => (org && user ? myCorrections(org.id, user.uid) : Promise.resolve([])), [org?.id, user?.uid]);
  if (!org) return <NoOrgState />;

  return (
    <>
      <header className="page-header page-header-row">
        <PageTitle>{ht.navMyAttendance}</PageTitle>
        {me.data && (
          <button type="button" className="btn btn-outlined" onClick={() => setAsking(true)}>
            {ht.requestCorrection}
          </button>
        )}
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {me.loading ? (
        <SkeletonRows />
      ) : !me.data ? (
        <EmptyState icon="clock" title={ht.noEmployeeRecord} message="" />
      ) : (
        <>
          <CheckInCard me={me.data} onPunched={records.reload} />
          {user && <CorrectionsUsed orgId={org.id} uid={user.uid} branchId={me.data.branchId} />}
          {inUse(moduleStateAt(modules, 'kiosk', me.data.branchId)) && WORKING.includes(me.data.status) && <KioskPinCard orgId={org.id} />}
          <section className="section" aria-labelledby="my-month">
            <div className="page-header-row">
              <h2 id="my-month">{ht.tabMonth}</h2>
              <label className="field-inline">
                {ht.monthLabel}
                <input type="month" value={month} max={monthIST()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
              </label>
            </div>
            {records.loading ? <SkeletonRows /> : records.error ? <ErrorState message={records.error} onRetry={records.reload} /> : <MonthRecords records={records.data ?? []} />}
          </section>
          {!!corrections.data?.length && (
            <section className="section" aria-labelledby="my-corrections">
              <h2 id="my-corrections">{ht.myCorrections}</h2>
              <ul className="plain-list">
                {corrections.data.map((c) => (
                  <li key={c.id}>
                    <span>
                      <strong>{c.date}</strong> · {ht.requested(c.checkIn ?? '', c.checkOut ?? '')}
                      {c.decisionNote && <span className="muted small"> · {c.decisionNote}</span>}
                    </span>
                    <CorrectionBadge status={c.status} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {asking && (
        <CorrectionRequestDialog
          orgId={org.id}
          defaultDate={todayIST()}
          onClose={() => setAsking(false)}
          onDone={() => {
            setNotice(ht.correctionStatus.PENDING);
            corrections.reload();
          }}
        />
      )}
    </>
  );
}
