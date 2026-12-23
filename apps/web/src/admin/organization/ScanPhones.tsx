// Organisation → Devices → Scanner phones (docs/DEVICES.md §2; docs/DECISIONS.md D141): "Add a scanner phone" (a
// name and who uses it), a one-time pairing link and QR code the phone opens before someone signs in on it, and the
// branch's phones with who used each one last and when, and a More menu (show the code, change, pair again, switch
// off, delete). The phone acts only with the rights of the person signed in on it.
import { useId, useState } from 'react';

import {
  createScanPhone,
  deleteScanPhone,
  listScanPhones,
  pairScanPhoneAgain,
  revokeScanPhone,
  type ScanPhone,
  scanPairUrl,
  scanPhonePairLink,
  scanPhoneStaff,
  updateScanPhone,
} from '../../data/devices';
import { confirmAsk } from '../../shared/askHost';
import { when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { atx } from '../../strings/attendance';
import { ct } from '../../strings/control';
import { dv } from '../../strings/devices';
import { MoreMenu, type MenuAction } from '../components/ActionMenu';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice, QrCode } from '../components/kit';

const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const timeOf = (iso: string) => clock.format(new Date(iso));
/** "Anyone working at this branch" in the picker. */
const BRANCH = '';

const linkWorks = (p: ScanPhone, now = Date.now()) => p.status === 'WAITING' && !!p.pairExpiresAt && Date.parse(p.pairExpiresAt) > now;

/** A phone's state in plain words, and how it shows. */
export function phoneState(p: ScanPhone, now = Date.now()): { text: string; tone: 'ok' | 'muted' | 'info' } {
  if (p.status === 'REVOKED') return { text: dv.stateOff, tone: 'muted' };
  if (p.status === 'WAITING') return linkWorks(p, now) ? { text: dv.stateWaiting, tone: 'info' } : { text: dv.stateLinkExpired, tone: 'muted' };
  return { text: dv.phoneStateWorking, tone: 'ok' };
}

/** Who may be given the phone: the branch's staff, and first "anyone working here". */
function useStaffOptions(orgId: string, branchId: string) {
  const staff = useAsync(() => scanPhoneStaff(orgId, branchId), [orgId, branchId]);
  return { loading: staff.loading, options: [{ value: BRANCH, label: dv.givenToBranch }, ...(staff.data ?? []).map((s) => ({ value: s.uid, label: s.name }))] };
}

/** The pairing link and its QR code, for the phone to open within 30 minutes. */
function PhonePairDialog({ orgId, phone, onClose }: { orgId: string; phone: { scanPhoneId: string; name: string }; onClose: () => void }) {
  const link = useAsync(() => scanPhonePairLink(orgId, phone.scanPhoneId), [orgId, phone.scanPhoneId]);
  const [copied, setCopied] = useState<string | null>(null);
  const linkId = useId();
  const url = link.data ? scanPairUrl(link.data) : '';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(dv.copied);
    } catch {
      setCopied(dv.copyFailed);
    }
  };
  return (
    <Dialog title={dv.pairTitle(phone.name)} onClose={onClose} narrow>
      {link.loading ? (
        <SkeletonRows rows={3} />
      ) : link.error || !link.data ? (
        <p className="field-error" role="alert">
          {link.error ?? dv.pairExpired}
        </p>
      ) : (
        <>
          <p>{dv.phonePairSteps}</p>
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
          <p className="muted small">{dv.phonePairAfter}</p>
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

function AddPhone({ orgId, branchId, onAdded }: { orgId: string; branchId: string; onAdded: (p: { scanPhoneId: string; name: string }) => void }) {
  const [name, setName] = useState('');
  const [givenTo, setGivenTo] = useState(BRANCH);
  const [touched, setTouched] = useState(false);
  const staff = useStaffOptions(orgId, branchId);
  const nameError = name.trim().length >= 2 ? undefined : t.required;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (nameError) return;
    const made = await createScanPhone(orgId, branchId, name.trim(), givenTo || null);
    onAdded({ scanPhoneId: made.scanPhoneId, name: name.trim() });
    setName('');
    setGivenTo(BRANCH);
    setTouched(false);
  });
  return (
    <section className="section card" aria-labelledby="phone-add">
      <h2 id="phone-add">{dv.phoneAddTitle}</h2>
      <p className="muted">{dv.phoneAddIntro}</p>
      <Form onSubmit={submit} issues={issues}>
        <div className="form-row">
          <TextField label={dv.phoneName} name="name" value={name} onChange={setName} hint={dv.phoneNameHint} error={touched ? nameError : undefined} />
          <SelectField label={dv.givenTo} name="givenToUid" value={givenTo} onChange={setGivenTo} options={staff.options} hint={dv.givenToHint} disabled={staff.loading} />
        </div>
        <FormError error={error} />
        <button type="submit" className="btn btn-filled" disabled={busy}>
          {busy ? t.saving : dv.setUpPhone}
        </button>
      </Form>
    </section>
  );
}

function ChangePhone({ orgId, phone, onClose, onSaved }: { orgId: string; phone: ScanPhone; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(phone.name);
  const [givenTo, setGivenTo] = useState(phone.givenTo?.uid ?? BRANCH);
  const [touched, setTouched] = useState(false);
  const staff = useStaffOptions(orgId, phone.branchId);
  // Someone no longer at the branch stays in the picker until changed, so the form shows what is set.
  const options = phone.givenTo && !staff.options.some((o) => o.value === phone.givenTo?.uid) ? [...staff.options, { value: phone.givenTo.uid, label: phone.givenTo.name }] : staff.options;
  const nameError = name.trim().length >= 2 ? undefined : t.required;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (nameError) return;
    await updateScanPhone(orgId, phone.scanPhoneId, name.trim(), givenTo || null);
    onSaved();
    onClose();
  });
  return (
    <Dialog title={dv.changePhoneTitle(phone.name)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField label={dv.phoneName} name="name" value={name} onChange={setName} error={touched ? nameError : undefined} />
        <SelectField label={dv.givenTo} name="givenToUid" value={givenTo} onChange={setGivenTo} options={options} hint={dv.givenToHint} disabled={staff.loading} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

type Opened = { kind: 'pair'; phone: { scanPhoneId: string; name: string } } | { kind: 'change' | 'off' | 'delete'; phone: ScanPhone };

/** The Scanner phones tab: add one, the branch's phones. */
export function ScanPhones({ orgId, branchId }: { orgId: string; branchId: string }) {
  const list = useAsync(() => listScanPhones(orgId, branchId), [orgId, branchId]);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const act = useAction();
  const done = (text: string) => {
    setNotice(text);
    list.reload();
  };
  const pairAgain = async (p: ScanPhone) => {
    if (p.status === 'ACTIVE' && !(await confirmAsk({ title: dv.pairAgainTitle(p.name), message: dv.phonePairAgainBody, confirmLabel: dv.pairAgain, danger: true }))) return;
    if (await act.run(() => pairScanPhoneAgain(orgId, p.scanPhoneId), p.scanPhoneId)) {
      list.reload();
      setOpened({ kind: 'pair', phone: p });
    }
  };
  const actionsFor = (p: ScanPhone): MenuAction[] => {
    const open = (kind: 'change' | 'off' | 'delete') => () => setOpened({ kind, phone: p });
    return [
      ...(linkWorks(p) ? [{ key: 'code', label: dv.showCode, icon: 'scan' as const, onSelect: () => setOpened({ kind: 'pair', phone: p }) }] : []),
      ...(p.status !== 'REVOKED' ? [{ key: 'change', label: dv.changePhone, onSelect: open('change') }] : []),
      ...(linkWorks(p) ? [] : [{ key: 'pair', label: dv.pairAgain, onSelect: () => void pairAgain(p) }]),
      ...(p.status !== 'REVOKED' ? [{ key: 'off', label: dv.switchOff, danger: true, onSelect: open('off') }] : []),
      { key: 'delete', label: dv.delete, danger: true, disabledReason: p.status === 'ACTIVE' ? dv.deleteNeedsOff : null, onSelect: open('delete') },
    ];
  };
  return (
    <>
      <AddPhone
        orgId={orgId}
        branchId={branchId}
        onAdded={(p) => {
          setNotice(dv.phoneAdded(p.name));
          list.reload();
          setOpened({ kind: 'pair', phone: p });
        }}
      />
      <section className="section" aria-labelledby="phone-list">
        <h2 id="phone-list">{dv.phoneListTitle}</h2>
        {notice && <Notice tone="ok">{notice}</Notice>}
        <FormError error={act.error} />
        {list.loading ? (
          <SkeletonRows rows={3} />
        ) : list.error || !list.data ? (
          <ErrorState message={list.error ?? t.errorGeneric} onRetry={list.reload} />
        ) : !list.data.length ? (
          <EmptyState icon="phone" title={dv.phonesNone} message={dv.phonesNoneBody} />
        ) : (
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{dv.colPhone}</th>
                  <th scope="col">{dv.colUsedBy}</th>
                  <th scope="col">{dv.colState}</th>
                  <th scope="col">{dv.colLastSeen}</th>
                  <th scope="col">
                    <span className="sr-only">{ct.actionsCol}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((p) => {
                  const state = phoneState(p);
                  return (
                    <tr key={p.scanPhoneId}>
                      <td data-label={dv.colPhone}>{p.name}</td>
                      <td data-label={dv.colUsedBy}>{p.givenTo?.name ?? dv.givenToBranch}</td>
                      <td data-label={dv.colState}>
                        <Badge tone={state.tone}>{state.text}</Badge>
                        {p.status === 'REVOKED' && p.revokeReason && <div className="muted small">{p.revokeReason}</div>}
                      </td>
                      <td data-label={dv.colLastSeen}>{p.lastSeenAt ? dv.phoneLastSeen(p.lastSeenBy?.name ?? '', when(p.lastSeenAt)) : dv.never}</td>
                      <td className="cell-actions">
                        <MoreMenu what={p.name} actions={actionsFor(p)} />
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
        <PhonePairDialog
          orgId={orgId}
          phone={opened.phone}
          onClose={() => {
            setOpened(null);
            list.reload();
          }}
        />
      )}
      {opened?.kind === 'change' && <ChangePhone orgId={orgId} phone={opened.phone} onClose={() => setOpened(null)} onSaved={() => done(dv.saved)} />}
      {opened?.kind === 'off' && (
        <ConfirmWithReason
          title={dv.switchOffTitle(opened.phone.name)}
          body={dv.phoneSwitchOffBody}
          confirmLabel={atx.switchOff}
          onClose={() => setOpened(null)}
          onConfirm={async (reason) => {
            await revokeScanPhone(orgId, opened.phone.scanPhoneId, reason);
            setOpened(null);
            done(dv.switchedOff(opened.phone.name));
          }}
        />
      )}
      {opened?.kind === 'delete' && (
        <ConfirmWithReason
          title={dv.deleteTitle(opened.phone.name)}
          body={dv.phoneDeleteBody}
          confirmLabel={dv.deleteAction}
          onClose={() => setOpened(null)}
          onConfirm={async (reason) => {
            await deleteScanPhone(orgId, opened.phone.scanPhoneId, reason);
            setOpened(null);
            done(dv.deleted(opened.phone.name));
          }}
        />
      )}
    </>
  );
}
