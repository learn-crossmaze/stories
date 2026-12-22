// Organisation → Devices (docs/HRMS.md §8, "Check-in kiosk"; docs/DECISIONS.md D140), as LITMUS lays it out: tabs for
// the kinds of device, the branch chosen at the top. Attendance kiosks: "Add a kiosk" (a name, then "Set up a tablet"),
// a one-time pairing link and QR code for the tablet (nobody signs in on it), the branch's kiosks with their state in
// plain words and a More menu, the test card, and the staff's card codes. Scanner phones and USB scanners (with the
// scanner test) are their own tabs (ScanPhones.tsx, UsbScanners.tsx; docs/DEVICES.md, D141). Each tab shows to those
// who look after that kind of device, while its module is On.
import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { type Employee, listEmployees } from '../../data/hr';
import {
  createKiosk,
  deleteKiosk,
  giveCardCodes,
  type Kiosk,
  kioskPairLink,
  listKiosks,
  moveKiosk,
  pairKioskAgain,
  pairUrl,
  revokeKiosk,
  type SleepMode,
  TEST_CARD,
  updateKiosk,
} from '../../data/kiosk';
import { paths } from '../../paths';
import { confirmAsk } from '../../shared/askHost';
import { when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { PageTitle } from '../../shared/pageTitle';
import { t } from '../../strings';
import { atx } from '../../strings/attendance';
import { ct } from '../../strings/control';
import { dv } from '../../strings/devices';
import { ht } from '../../strings/hr';
import { MoreMenu, type MenuAction } from '../components/ActionMenu';
import { allowed } from '../nav';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice, QrCode, TabPanel, Tabs } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { ScanPhones } from './ScanPhones';
import { UsbScanners } from './UsbScanners';

const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];
const sleepOptions = (['HOURS', 'NEVER'] as const).map((v) => ({ value: v, label: atx.sleepModes[v] }));
const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const timeOf = (iso: string) => clock.format(new Date(iso));
/** A kiosk's scans not recorded are mentioned for a week after the last. */
const REFUSED_SHOWN_MS = 7 * 86_400_000;

/** A kiosk's state in plain words, and how it shows. */
export function kioskState(k: Kiosk, now = Date.now()): { text: string; tone: 'ok' | 'warn' | 'muted' | 'info' } {
  if (k.status === 'REVOKED') return { text: dv.stateOff, tone: 'muted' };
  if (k.status === 'WAITING') return k.pairExpiresAt && Date.parse(k.pairExpiresAt) > now ? { text: dv.stateWaiting, tone: 'info' } : { text: dv.stateLinkExpired, tone: 'muted' };
  if (k.asleep) return { text: k.asleepUntil ? dv.stateAsleepUntil(timeOf(k.asleepUntil)) : dv.stateAsleep, tone: 'muted' };
  if (k.quiet) return { text: k.lastSeenAt ? dv.stateQuiet(timeOf(k.lastSeenAt)) : dv.stateNeverSeen, tone: 'warn' };
  return { text: k.lastSeenAt ? dv.stateWorking(timeOf(k.lastSeenAt)) : dv.stateNeverSeen, tone: 'ok' };
}

/** The pairing link and its QR code, for the tablet to open within 30 minutes. */
function PairDialog({ orgId, kiosk, onClose }: { orgId: string; kiosk: { kioskId: string; name: string }; onClose: () => void }) {
  const link = useAsync(() => kioskPairLink(orgId, kiosk.kioskId), [orgId, kiosk.kioskId]);
  const [copied, setCopied] = useState<string | null>(null);
  const linkId = useId();
  const url = link.data ? pairUrl(link.data) : '';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(dv.copied);
    } catch {
      setCopied(dv.copyFailed);
    }
  };
  return (
    <Dialog title={dv.pairTitle(kiosk.name)} onClose={onClose} narrow>
      {link.loading ? (
        <SkeletonRows rows={3} />
      ) : link.error || !link.data ? (
        <p className="field-error" role="alert">
          {link.error ?? dv.pairExpired}
        </p>
      ) : (
        <>
          <p>{dv.pairSteps}</p>
          <div className="pair-qr">
            <QrCode value={url} />
          </div>
          <div className="field">
            <label htmlFor={`${linkId}-link`}>{dv.pairLinkLabel}</label>
            <input id={`${linkId}-link`} type="url" value={url} readOnly onFocus={(e) => e.target.select()} />
          </div>
          <div className="toolbar">
            <button type="button" className="btn btn-outlined" onClick={() => void copy()}>
              {dv.copyLink}
            </button>
            {copied && (
              <span className="small muted" role="status">
                {copied}
              </span>
            )}
          </div>
          <p className="muted small">{dv.pairWorksUntil(timeOf(link.data.expiresAt))}</p>
          <p className="muted small">{dv.pairAfter}</p>
        </>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-filled" onClick={onClose}>
          {dv.done}
        </button>
      </div>
    </Dialog>
  );
}

/** "Add a kiosk": its name and when it sleeps, then the pairing link for the tablet. */
function AddKiosk({ orgId, branchId, onAdded }: { orgId: string; branchId: string; onAdded: (k: { kioskId: string; name: string }) => void }) {
  const [name, setName] = useState('');
  const [sleep, setSleep] = useState<SleepMode>('HOURS');
  const [touched, setTouched] = useState(false);
  const nameError = name.trim().length >= 2 ? undefined : t.required;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (nameError) return;
    const made = await createKiosk(orgId, branchId, name.trim(), sleep);
    onAdded({ kioskId: made.kioskId, name: name.trim() });
    setName('');
    setTouched(false);
  });
  return (
    <section className="section card" aria-labelledby="kiosk-add">
      <h2 id="kiosk-add">{dv.addTitle}</h2>
      <p className="muted">{dv.addIntro}</p>
      <Form onSubmit={submit} issues={issues}>
        <div className="form-row">
          <TextField label={atx.kioskName} name="name" value={name} onChange={setName} hint={atx.kioskNameHint} error={touched ? nameError : undefined} />
          <SelectField label={atx.sleep} name="sleep" value={sleep} onChange={setSleep} options={sleepOptions} />
        </div>
        <FormError error={error} />
        <button type="submit" className="btn btn-filled" disabled={busy}>
          {busy ? t.saving : dv.setUpTablet}
        </button>
      </Form>
    </section>
  );
}

function RenameDialog({ orgId, kiosk, onClose, onSaved }: { orgId: string; kiosk: Kiosk; onClose: () => void; onSaved: () => void }) {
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
    <Dialog title={dv.renameTitle(kiosk.name)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField label={atx.kioskName} name="name" value={name} onChange={setName} error={touched ? nameError : undefined} />
        <SelectField label={atx.sleep} name="sleep" value={sleep} onChange={setSleep} options={sleepOptions} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function MoveDialog({ orgId, kiosk, onClose, onMoved }: { orgId: string; kiosk: Kiosk; onClose: () => void; onMoved: (branchName: string) => void }) {
  const { claims } = useAuth();
  const { myBranches } = useWorkspace();
  const options = myBranches.filter((b) => b.id !== kiosk.branchId && b.status === 'ACTIVE' && can(claims, 'kiosks.manage', orgId, b.id)).map((b) => ({ value: b.id, label: b.name }));
  const [to, setTo] = useState(options[0]?.value ?? '');
  const { busy, error, issues, submit } = useSubmit(async () => {
    if (!to) return;
    await moveKiosk(orgId, kiosk.kioskId, to);
    onMoved(options.find((o) => o.value === to)?.label ?? '');
    onClose();
  });
  return (
    <Dialog title={dv.moveTitle(kiosk.name)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{dv.moveBody}</p>
        {options.length ? <SelectField label={dv.moveTo} name="branchId" value={to} onChange={setTo} options={options} /> : <p>{dv.noOtherBranch}</p>}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={dv.moveAction} onCancel={onClose} disabled={!options.length} />
      </Form>
    </Dialog>
  );
}

type Opened = { kind: 'pair'; kiosk: { kioskId: string; name: string } } | { kind: 'rename' | 'move' | 'off' | 'delete'; kiosk: Kiosk };

function KioskList({ orgId, branchId }: { orgId: string; branchId: string }) {
  const list = useAsync(() => listKiosks(orgId, branchId), [orgId, branchId]);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const act = useAction();
  const done = (text: string) => {
    setNotice(text);
    list.reload();
  };
  const pairAgain = async (k: Kiosk) => {
    if (k.status === 'ACTIVE' && !(await confirmAsk({ title: dv.pairAgainTitle(k.name), message: dv.pairAgainBody, confirmLabel: dv.pairAgain, danger: true }))) return;
    if (await act.run(() => pairKioskAgain(orgId, k.kioskId), k.kioskId)) {
      list.reload();
      setOpened({ kind: 'pair', kiosk: k });
    }
  };
  const actionsFor = (k: Kiosk): MenuAction[] => {
    const linkWorks = k.status === 'WAITING' && !!k.pairExpiresAt && Date.parse(k.pairExpiresAt) > Date.now();
    const open = (kind: 'rename' | 'move' | 'off' | 'delete') => () => setOpened({ kind, kiosk: k });
    return [
      ...(linkWorks ? [{ key: 'code', label: dv.showCode, icon: 'scan' as const, onSelect: () => setOpened({ kind: 'pair', kiosk: k }) }] : []),
      ...(k.status !== 'REVOKED' ? [{ key: 'rename', label: dv.rename, onSelect: open('rename') }] : []),
      { key: 'move', label: dv.move, onSelect: open('move') },
      ...(linkWorks ? [] : [{ key: 'pair', label: dv.pairAgain, onSelect: () => void pairAgain(k) }]),
      ...(k.status === 'ACTIVE' ? [{ key: 'off', label: dv.switchOff, danger: true, onSelect: open('off') }] : []),
      { key: 'delete', label: dv.delete, danger: true, disabledReason: k.status === 'ACTIVE' ? dv.deleteNeedsOff : null, onSelect: open('delete') },
    ];
  };
  return (
    <>
      <AddKiosk
        orgId={orgId}
        branchId={branchId}
        onAdded={(k) => {
          setNotice(dv.added(k.name));
          list.reload();
          setOpened({ kind: 'pair', kiosk: k });
        }}
      />
      <section className="section" aria-labelledby="kiosk-list">
        <h2 id="kiosk-list">{dv.listTitle}</h2>
        {notice && <Notice tone="ok">{notice}</Notice>}
        <FormError error={act.error} />
        {list.loading ? (
          <SkeletonRows rows={3} />
        ) : list.error || !list.data ? (
          <ErrorState message={list.error ?? t.errorGeneric} onRetry={list.reload} />
        ) : !list.data.length ? (
          <EmptyState icon="clock" title={dv.none} message={dv.noneBody} />
        ) : (
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{dv.colKiosk}</th>
                  <th scope="col">{dv.colState}</th>
                  <th scope="col">{dv.colLastPunch}</th>
                  <th scope="col">{dv.colSetUp}</th>
                  <th scope="col">
                    <span className="sr-only">{ct.actionsCol}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((k) => {
                  const state = kioskState(k);
                  return (
                    <tr key={k.kioskId}>
                      <td data-label={dv.colKiosk}>
                        {k.name}
                        <div className="muted small">{atx.sleepModes[k.sleep]}</div>
                      </td>
                      <td data-label={dv.colState}>
                        <Badge tone={state.tone}>{state.text}</Badge>
                        {k.status === 'ACTIVE' && k.quiet && !k.asleep && <div className="muted small">{dv.quietHint}</div>}
                        {k.status === 'REVOKED' && k.revokeReason && <div className="muted small">{k.revokeReason}</div>}
                        {k.lastRefusedAt && Date.now() - Date.parse(k.lastRefusedAt) < REFUSED_SHOWN_MS && <div className="small">{dv.refusedScans(k.refusedScans, when(k.lastRefusedAt))}</div>}
                      </td>
                      <td data-label={dv.colLastPunch}>{k.lastPunchAt ? when(k.lastPunchAt) : dv.never}</td>
                      <td data-label={dv.colSetUp}>
                        {k.createdByEmail ?? ''}
                        <div className="muted small">{k.createdAt ? when(k.createdAt) : ''}</div>
                      </td>
                      <td className="cell-actions">
                        <MoreMenu what={k.name} actions={actionsFor(k)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </section>
      {opened?.kind === 'pair' && (
        <PairDialog
          orgId={orgId}
          kiosk={opened.kiosk}
          onClose={() => {
            setOpened(null);
            list.reload();
          }}
        />
      )}
      {opened?.kind === 'rename' && <RenameDialog orgId={orgId} kiosk={opened.kiosk} onClose={() => setOpened(null)} onSaved={() => done(dv.saved)} />}
      {opened?.kind === 'move' && <MoveDialog orgId={orgId} kiosk={opened.kiosk} onClose={() => setOpened(null)} onMoved={(b) => done(dv.moved(opened.kiosk.name, b))} />}
      {opened?.kind === 'off' && (
        <ConfirmWithReason
          title={dv.switchOffTitle(opened.kiosk.name)}
          body={dv.switchOffBody}
          confirmLabel={atx.switchOff}
          onClose={() => setOpened(null)}
          onConfirm={async (reason) => {
            await revokeKiosk(orgId, opened.kiosk.kioskId, reason);
            setOpened(null);
            done(dv.switchedOff(opened.kiosk.name));
          }}
        />
      )}
      {opened?.kind === 'delete' && (
        <ConfirmWithReason
          title={dv.deleteTitle(opened.kiosk.name)}
          body={dv.deleteBody}
          confirmLabel={dv.deleteAction}
          onClose={() => setOpened(null)}
          onConfirm={async (reason) => {
            await deleteKiosk(orgId, opened.kiosk.kioskId, reason);
            setOpened(null);
            done(dv.deleted(opened.kiosk.name));
          }}
        />
      )}
    </>
  );
}

/** The test card: the kiosk says its camera read it, and records nothing. */
function TestCard() {
  return (
    <section className="section" aria-labelledby="kiosk-test">
      <h2 id="kiosk-test">{dv.testTitle}</h2>
      <p className="muted">{dv.testIntro}</p>
      <figure className="kiosk-test-card">
        <QrCode value={TEST_CARD} />
        <figcaption>{dv.testCardCaption}</figcaption>
      </figure>
      <button type="button" className="btn btn-outlined no-print" onClick={() => window.print()}>
        {dv.printTest}
      </button>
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

const TABS = ['kiosks', 'phones', 'usb'] as const;
type DeviceTab = (typeof TABS)[number];

/** Who looks after each kind of device, and the module it is in. */
const TAB_NEEDS: Record<DeviceTab, { requires: 'kiosks.manage' | 'devices.manage'; module: 'kiosk' | 'scanners' }> = {
  kiosks: { requires: 'kiosks.manage', module: 'kiosk' },
  phones: { requires: 'devices.manage', module: 'scanners' },
  usb: { requires: 'devices.manage', module: 'scanners' },
};

export function DevicesPage() {
  const { claims } = useAuth();
  const { org, moduleState } = useWorkspace();
  const idBase = useId();
  const [params, setParams] = useSearchParams();
  const shown = TABS.filter((v) => allowed(claims, org?.id ?? null, TAB_NEEDS[v].requires) && moduleState(TAB_NEEDS[v].module) === 'ON');
  const asked = params.get('tab') as DeviceTab | null;
  const tab: DeviceTab | undefined = asked && shown.includes(asked) ? asked : shown[0];
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{dv.title}</PageTitle>
        <p className="muted">{dv.intro}</p>
      </header>
      {!tab ? <EmptyState icon="laptop" title={dv.noTabs} message={dv.noTabsBody} /> : <DeviceTabs idBase={idBase} orgId={org.id} tab={tab} shown={shown} setParams={setParams} />}
    </>
  );
}

function DeviceTabs({ idBase, orgId, tab, shown, setParams }: { idBase: string; orgId: string; tab: DeviceTab; shown: DeviceTab[]; setParams: ReturnType<typeof useSearchParams>[1] }) {
  return (
    <>
      <Tabs
        idBase={idBase}
        label={dv.tabsLabel}
        tabs={shown.map((v) => ({ value: v, label: dv.tabs[v] }))}
        value={tab}
        onChange={(v) =>
          setParams(
            (p) => {
              p.set('tab', v);
              return p;
            },
            { replace: true },
          )
        }
      />
      <TabPanel idBase={idBase} value={tab}>
        {tab === 'kiosks' ? (
          <NeedBranch>
            {(branchId) => (
              // Keyed by the branch, so the list and the forms start afresh at another branch.
              <div key={branchId}>
                <KioskList orgId={orgId} branchId={branchId} />
                <TestCard />
                <StaffCards orgId={orgId} branchId={branchId} />
              </div>
            )}
          </NeedBranch>
        ) : (
          <NeedBranch>{(branchId) => <div key={branchId}>{tab === 'phones' ? <ScanPhones orgId={orgId} branchId={branchId} /> : <UsbScanners orgId={orgId} branchId={branchId} />}</div>}</NeedBranch>
        )}
      </TabPanel>
    </>
  );
}
