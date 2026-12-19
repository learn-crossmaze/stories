// Kiosks: a branch's check-in kiosks (set up on this device, changed, switched off) and its staff's card codes for the
// kiosk's scanner (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D61).
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { type Employee, listEmployees } from '../../data/hr';
import { giveCardCodes, type Kiosk, listKiosks, makeThisDeviceAKiosk, revokeKiosk, type SleepMode, updateKiosk } from '../../data/kiosk';
import { paths } from '../../paths';
import { confirmAsk } from '../../shared/askHost';
import { when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { atx } from '../../strings/attendance';
import { ct } from '../../strings/control';
import { ht } from '../../strings/hr';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];
const sleepOptions = (['HOURS', 'NEVER'] as const).map((v) => ({ value: v, label: atx.sleepModes[v] }));

/** Turns this device into the branch's kiosk, then signs out and opens the kiosk page. */
function MakeKioskDialog({ orgId, branchId, onClose }: { orgId: string; branchId: string; onClose: () => void }) {
  const { repo } = useAuth();
  const [name, setName] = useState('');
  const [sleep, setSleep] = useState<SleepMode>('HOURS');
  const [touched, setTouched] = useState(false);
  const nameError = name.trim().length >= 2 ? undefined : t.required;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (nameError) return;
    await makeThisDeviceAKiosk(orgId, branchId, name.trim(), sleep, atx.makeNoPosition);
    // The kiosk is for everyone at the door: nobody stays signed in on it.
    await repo.signOut();
    window.location.assign(paths.kiosk);
  });
  return (
    <Dialog title={atx.makeTitle} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{atx.makeBody}</p>
        <TextField label={atx.kioskName} name="name" value={name} onChange={setName} hint={atx.kioskNameHint} error={touched ? nameError : undefined} />
        <SelectField label={atx.sleep} name="sleep" value={sleep} onChange={setSleep} options={sleepOptions} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={atx.makeAction} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function ChangeKioskDialog({ orgId, kiosk, onClose, onSaved }: { orgId: string; kiosk: Kiosk; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(kiosk.name);
  const [sleep, setSleep] = useState<SleepMode>(kiosk.sleep);
  const [touched, setTouched] = useState(false);
  const nameError = name.trim().length >= 2 ? undefined : t.required;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (nameError) return;
    await updateKiosk(orgId, kiosk.kioskId, name.trim(), sleep);
    onSaved();
    onClose();
  });
  return (
    <Dialog title={atx.changeTitle(kiosk.name)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField label={atx.kioskName} name="name" value={name} onChange={setName} error={touched ? nameError : undefined} />
        <SelectField label={atx.sleep} name="sleep" value={sleep} onChange={setSleep} options={sleepOptions} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function KioskList({ orgId, branchId }: { orgId: string; branchId: string }) {
  const list = useAsync(() => listKiosks(orgId, branchId), [orgId, branchId]);
  const [making, setMaking] = useState(false);
  const [changing, setChanging] = useState<Kiosk | null>(null);
  const [revoking, setRevoking] = useState<Kiosk | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <section className="section" aria-labelledby="kiosk-list">
      <div className="page-header-row">
        <h2 id="kiosk-list">{atx.kiosksTitle}</h2>
        <button type="button" className="btn btn-filled" onClick={() => setMaking(true)}>
          {atx.makeKiosk}
        </button>
      </div>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {list.loading ? (
        <SkeletonRows rows={3} />
      ) : list.error || !list.data ? (
        <ErrorState message={list.error ?? t.errorGeneric} onRetry={list.reload} />
      ) : !list.data.length ? (
        <EmptyState icon="clock" title={atx.noKiosks} message="" />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{atx.colName}</th>
                <th scope="col">{atx.colStatus}</th>
                <th scope="col">{atx.colLastSeen}</th>
                <th scope="col">{atx.colSetUp}</th>
                <th scope="col">
                  <span className="sr-only">{ct.actionsCol}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((k) => (
                <tr key={k.kioskId}>
                  <td data-label={atx.colName}>
                    {k.name}
                    <div className="muted small">{atx.sleepModes[k.sleep]}</div>
                  </td>
                  <td data-label={atx.colStatus}>
                    <Badge tone={k.status === 'ACTIVE' ? 'ok' : 'muted'}>{atx.kioskStatus[k.status]}</Badge>
                    {k.revokeReason && <div className="muted small">{k.revokeReason}</div>}
                  </td>
                  <td data-label={atx.colLastSeen}>{k.lastSeenAt ? when(k.lastSeenAt) : atx.never}</td>
                  <td data-label={atx.colSetUp}>
                    {k.createdByEmail ?? ''}
                    <div className="muted small">{k.createdAt ? when(k.createdAt) : ''}</div>
                  </td>
                  <td className="cell-actions">
                    {k.status === 'ACTIVE' && (
                      <>
                        <button type="button" className="btn btn-text" onClick={() => setChanging(k)} aria-label={atx.changeFor(k.name)}>
                          {atx.change}
                        </button>
                        <button type="button" className="btn btn-text danger" onClick={() => setRevoking(k)} aria-label={atx.switchOffFor(k.name)}>
                          {atx.switchOff}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {making && <MakeKioskDialog orgId={orgId} branchId={branchId} onClose={() => setMaking(false)} />}
      {changing && (
        <ChangeKioskDialog
          orgId={orgId}
          kiosk={changing}
          onClose={() => setChanging(null)}
          onSaved={() => {
            setNotice(atx.kioskSaved);
            list.reload();
          }}
        />
      )}
      {revoking && (
        <ConfirmWithReason
          title={atx.switchOffTitle(revoking.name)}
          body={atx.switchOffBody}
          confirmLabel={atx.switchOff}
          onClose={() => setRevoking(null)}
          onConfirm={async (reason) => {
            await revokeKiosk(orgId, revoking.kioskId, reason);
            setNotice(atx.kioskSwitchedOff(revoking.name));
            setRevoking(null);
            list.reload();
          }}
        />
      )}
    </section>
  );
}

function StaffCards({ orgId, branchId }: { orgId: string; branchId: string }) {
  const people = useAsync(async () => (await listEmployees(orgId, [branchId])).filter((e) => e.branchId === branchId && WORKING.includes(e.status)), [orgId, branchId]);
  const [notice, setNotice] = useState<string | null>(null);
  const act = useAction();
  const without = (people.data ?? []).filter((e) => !e.cardCode);
  const giveAll = async () => {
    let issued = 0;
    if (await act.run(async () => (issued = (await giveCardCodes(orgId, branchId)).issued), 'all')) {
      setNotice(atx.codesGiven(issued));
      people.reload();
    }
  };
  const renew = async (e: Employee) => {
    if (!(await confirmAsk({ title: atx.newCodeTitle(e.fullName), message: atx.newCodeBody, confirmLabel: atx.newCode, danger: true }))) return;
    if (await act.run(() => giveCardCodes(orgId, branchId, e.id), e.id)) {
      setNotice(atx.codeGiven(e.fullName));
      people.reload();
    }
  };
  return (
    <section className="section" aria-labelledby="kiosk-cards">
      <h2 id="kiosk-cards">{atx.cardsTitle}</h2>
      <p className="muted">{atx.cardsIntro}</p>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={act.error} />
      {people.loading ? (
        <SkeletonRows rows={3} />
      ) : people.error || !people.data ? (
        <ErrorState message={people.error ?? t.errorGeneric} onRetry={people.reload} />
      ) : (
        <>
          <div className="toolbar">
            <p>{atx.cardsCount(people.data.length - without.length, people.data.length)}</p>
            {without.length > 0 && (
              <button type="button" className="btn btn-outlined" disabled={act.busy} onClick={() => void giveAll()}>
                {act.pending === 'all' ? t.saving : atx.giveCodes(without.length)}
              </button>
            )}
          </div>
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{ht.colName}</th>
                  <th scope="col">{atx.colStatus}</th>
                  <th scope="col">
                    <span className="sr-only">{ct.actionsCol}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {people.data.map((e) => (
                  <tr key={e.id}>
                    <td data-label={ht.colName}>
                      <Link to={paths.adminEmployee(e.id)}>{e.fullName}</Link>
                      <div className="muted small">{e.code}</div>
                    </td>
                    <td data-label={atx.colStatus}>{e.cardCode ? <Badge tone="ok">{atx.hasCode}</Badge> : <Badge tone="muted">{atx.noCode}</Badge>}</td>
                    <td className="cell-actions">
                      {e.cardCode && (
                        <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void renew(e)} aria-label={atx.newCodeFor(e.fullName)}>
                          {act.pending === e.id ? t.saving : atx.newCode}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </>
      )}
    </section>
  );
}

export function KiosksPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <h1>{atx.navKiosks}</h1>
        <p className="muted">{atx.kiosksIntro}</p>
      </header>
      <NeedBranch>
        {(branchId) => (
          <>
            <KioskList orgId={org.id} branchId={branchId} />
            <StaffCards orgId={org.id} branchId={branchId} />
          </>
        )}
      </NeedBranch>
    </>
  );
}
