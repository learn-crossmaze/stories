// Cash and bills → Staff petty cash (docs/STAFF_CASH.md, D131): cash held by a person who works across branches (an
// area manager, a rider). Your own (confirm cash given to you, spend it with the bills, ask for more), and for those
// who manage it at a branch: the people holding it (give, take back, open one), the month's spends, the requests and
// the month's report, each with its Excel export. Server: functions/src/staffcash.
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import {
  addStaffSpendFile,
  addStaffSpendFiles,
  decideStaffRequest,
  decideStaffTopup,
  fetchStaffSpendFile,
  giveBackStaffCash,
  giveStaffCash,
  MAX_STAFF_FILES,
  myStaffCash,
  type Report,
  requestStaffCash,
  reverseStaffSpend,
  STAFF_BACKDATE_DAYS,
  type StaffEntry,
  staffCashPeople,
  staffCashPerson,
  staffCashReport,
  staffCashRequests,
  staffCashSpends,
  type StaffRequest,
  type StaffRequestStatus,
  staffSpendFiles,
  type StaffTopup,
  type StaffTopupStatus,
  spendStaffCash,
  type Spends,
} from '../../data/staffCash';
import { addDays, monthIST, todayIST } from '../../shared/dates';
import { viewFiles } from '../../shared/fileView';
import { money } from '../../shared/format';
import { EmptyState, ErrorState, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { PageTitle } from '../../shared/pageTitle';
import { sc } from '../../strings/staffCash';
import { dayWords, FileField, FilesField, fileTypeOk, paiseOf } from '../cash/parts';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { NeedBranch, Notice, Stat, TabPanel, Tabs } from '../components/kit';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';

const TopupBadge = makeStatusBadge<StaffTopupStatus>({ SENT: 'warn', RECEIVED: 'ok', DECLINED: 'muted', CANCELLED: 'muted' }, sc.topupStatus);
const RequestBadge = makeStatusBadge<StaffRequestStatus>({ REQUESTED: 'warn', GIVEN: 'ok', DECLINED: 'muted', WITHDRAWN: 'muted' }, sc.requestStatus);

type Tab = 'mine' | 'people' | 'spends' | 'requests' | 'report';

/** What an entry is about, in words. */
function details(e: StaffEntry) {
  const parts = [e.note];
  if (e.paidTo) parts.push(sc.paidToWords(e.paidTo));
  if (e.billNo) parts.push(sc.billWords(e.billNo));
  if (e.reverses) parts.push(sc.reverses(e.reverses.number));
  if (e.reversedBy) parts.push(sc.reversedBy(e.reversedBy.number));
  return parts.filter(Boolean).join(' · ');
}

/** The rows of an entries sheet, heading first. */
function entryRows(entries: StaffEntry[]) {
  const c = sc.cols;
  return [
    [c.number, c.day, c.person, c.branch, c.kind, c.inR, c.outR, c.balance, c.paidTo, c.billNo, c.bills, c.details, c.by],
    ...entries.map((e) => [
      e.number,
      e.day,
      e.holderName,
      e.branchName,
      sc.kind[e.kind],
      e.direction === 'IN' ? inRupees(e.amountMinor) : '',
      e.direction === 'OUT' ? inRupees(e.amountMinor) : '',
      inRupees(e.balanceAfterMinor),
      e.paidTo ?? '',
      e.billNo ?? '',
      e.fileCount,
      details(e),
      e.by,
    ]),
  ];
}

function reportSheet(r: Report) {
  const c = sc.cols;
  return {
    baseName: exportName('staff-petty-cash', 'report', r.month),
    sheet: {
      name: sc.sheetReport,
      rows: [
        [c.person, c.given, c.spent, c.returned, c.holds, c.waiting],
        ...r.people.map((p) => [p.name, inRupees(p.givenMinor), inRupees(p.spentMinor), inRupees(p.returnedMinor), inRupees(p.balanceMinor), inRupees(p.waitingMinor)]),
        [sc.total, inRupees(r.totals.givenMinor), inRupees(r.totals.spentMinor), inRupees(r.totals.returnedMinor), inRupees(r.totals.balanceMinor), ''],
        [],
        [c.branch, c.spent],
        ...r.branches.map((b) => [b.name, inRupees(b.spentMinor)]),
      ],
      boldRows: [1, r.people.length + 2, r.people.length + 4],
    },
    count: r.people.length,
  };
}

// ------------------------------------------------------------------ entries

/**
 * Entries of one person or of a branch. A spend's bills open in the viewer; the holder (or management) may add bills
 * up to 10; management may take back a spend someone else entered (the server checks each of these).
 */
function EntryTable({
  orgId,
  entries,
  showPerson,
  mayAddFile,
  mayReverse,
  onAddFile,
  onReverse,
}: {
  orgId: string;
  entries: StaffEntry[];
  showPerson: boolean;
  mayAddFile: (e: StaffEntry) => boolean;
  mayReverse: (e: StaffEntry) => boolean;
  onAddFile: (e: StaffEntry) => void;
  onReverse: (e: StaffEntry) => void;
}) {
  const opening = useAction();
  const openFiles = (e: StaffEntry) =>
    void opening.run(async () => {
      const files = await staffSpendFiles(orgId, e.entryId);
      await viewFiles(
        files.map((f, i) => ({ key: `staffcash:${e.entryId}:${f.fileId}`, name: `${f.fileName} (${i + 1}/${files.length})`, load: () => fetchStaffSpendFile(orgId, e.entryId, f.fileId) })),
      );
    });
  return (
    <>
      {opening.error && <FormError error={opening.error} />}
      <TableWrap label={sc.yourEntries}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{sc.colNumber}</th>
              <th scope="col">{sc.colDay}</th>
              {showPerson && <th scope="col">{sc.colPerson}</th>}
              <th scope="col">{sc.colKind}</th>
              <th scope="col">{sc.colBranch}</th>
              <th scope="col">{sc.colDetails}</th>
              <th scope="col" className="num">
                {sc.colAmount}
              </th>
              <th scope="col" className="num">
                {sc.colBalance}
              </th>
              <th scope="col">
                <span className="sr-only">{sc.colActions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.entryId}>
                <td>{e.number}</td>
                <td className="small">{dayWords(e.day)}</td>
                {showPerson && <td>{e.holderName}</td>}
                <td>{sc.kind[e.kind]}</td>
                <td className="small">{e.branchName}</td>
                <td className="small">{details(e)}</td>
                <td className="num">{`${e.direction === 'OUT' ? '−' : '+'}${money(e.amountMinor)}`}</td>
                <td className="num">{money(e.balanceAfterMinor)}</td>
                <td className="cell-actions">
                  {e.fileCount > 0 && (
                    <button type="button" className="btn btn-text" onClick={() => openFiles(e)} aria-label={sc.openFiles(sc.files(e.fileCount), e.number)}>
                      {sc.files(e.fileCount)}
                    </button>
                  )}
                  {e.kind === 'SPENT' && e.fileCount < MAX_STAFF_FILES && mayAddFile(e) && (
                    <button type="button" className="btn btn-text" onClick={() => onAddFile(e)} aria-label={sc.addFileLabel(e.number)}>
                      {sc.addFile}
                    </button>
                  )}
                  {e.kind === 'SPENT' && !e.reversedBy && mayReverse(e) && (
                    <button type="button" className="btn btn-text" onClick={() => onReverse(e)} aria-label={sc.reverseLabel(e.number)}>
                      {sc.reverse}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </>
  );
}

function AddFileDialog({ orgId, entry, onClose, onDone }: { orgId: string; entry: StaffEntry; onClose: () => void; onDone: (note: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const problem = !file ? sc.fileNeeded : !fileTypeOk(file) ? sc.fileWrongType : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (problem || !file) return;
    await addStaffSpendFile(orgId, entry.entryId, file);
    onDone(sc.fileAdded);
    onClose();
  });
  return (
    <Dialog title={sc.addFileTitle(entry.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <FileField name="file.content" label={sc.fileLabel} hint={sc.addFileHint(MAX_STAFF_FILES - entry.fileCount)} file={file} onChange={setFile} error={touched ? problem : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={sc.addFile} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** The add-a-bill and take-back dialogs an entries table opens. */
function useEntryDialogs(orgId: string, onDone: (note: string) => void) {
  const [adding, setAdding] = useState<StaffEntry | null>(null);
  const [reversing, setReversing] = useState<StaffEntry | null>(null);
  const dialogs = (
    <>
      {adding && <AddFileDialog orgId={orgId} entry={adding} onClose={() => setAdding(null)} onDone={onDone} />}
      {reversing && (
        <ConfirmWithReason
          title={sc.reverseTitle(reversing.number)}
          body={sc.reverseBody}
          confirmLabel={sc.reverse}
          onConfirm={async (reason) => {
            await reverseStaffSpend(orgId, reversing.entryId, reason);
            setReversing(null);
            onDone(sc.reversed);
          }}
          onClose={() => setReversing(null)}
        />
      )}
    </>
  );
  return { onAddFile: setAdding, onReverse: setReversing, dialogs };
}

// ------------------------------------------------------------------ your petty cash

function SpendDialog({ orgId, branches, onClose, onDone }: { orgId: string; branches: { branchId: string; name: string }[]; onClose: () => void; onDone: (note: string) => void }) {
  const { branch } = useWorkspace();
  const today = todayIST();
  const earliest = addDays(today, -STAFF_BACKDATE_DAYS);
  const [branchId, setBranchId] = useState(branches.find((b) => b.branchId === branch?.id)?.branchId ?? branches[0]?.branchId ?? '');
  const [amount, setAmount] = useState('');
  const [day, setDay] = useState(today);
  const [reason, setReason] = useState('');
  const [paidTo, setPaidTo] = useState('');
  const [billNo, setBillNo] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const file = files[0] ?? null;
  const [noBill, setNoBill] = useState('');
  const [touched, setTouched] = useState(false);
  const paise = paiseOf(amount);
  const errors = {
    amount: paise ? undefined : sc.amountError,
    day: day && day >= earliest && day <= today ? undefined : sc.dayError(STAFF_BACKDATE_DAYS),
    reason: reason.trim().length >= 3 ? undefined : sc.reasonError,
    paidTo: paidTo.trim().length >= 2 ? undefined : sc.paidToError,
    file: files.some((f) => !fileTypeOk(f)) ? sc.fileWrongType : files.length > MAX_STAFF_FILES ? sc.tooManyFiles(MAX_STAFF_FILES) : undefined,
    noBill: file || noBill.trim().length >= 3 ? undefined : sc.noBillError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const r = await spendStaffCash(orgId, { branchId, amountMinor: paise!, day, reason: reason.trim(), paidTo: paidTo.trim(), billNo: billNo.trim(), file, noBillReason: noBill.trim() });
    // The spend is saved: the other bills follow one by one, and any that fail are added later from the entry.
    const missed = await addStaffSpendFiles(orgId, r.entryId, files.slice(1));
    onDone(missed ? sc.spentFilesMissed(r.number, missed) : sc.spent(r.number));
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={sc.spendTitle} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <SelectField name="branchId" label={sc.branch} value={branchId} onChange={setBranchId} options={branches.map((b) => ({ value: b.branchId, label: b.name }))} />
        <TextField name="amountMinor" label={sc.amount} hint={sc.amountHint} value={amount} onChange={setAmount} error={err('amount')} />
        <TextField name="day" type="date" label={sc.day} hint={sc.dayHint(STAFF_BACKDATE_DAYS)} value={day} onChange={setDay} error={err('day')} />
        <TextField name="paidTo" label={sc.paidTo} value={paidTo} onChange={setPaidTo} error={err('paidTo')} />
        <div className="span-2">
          <TextField name="reason" label={sc.reason} value={reason} onChange={setReason} error={err('reason')} />
        </div>
        <TextField name="billNo" label={sc.billNo} value={billNo} onChange={setBillNo} />
        <div className="span-2">
          <FilesField name="file.content" label={sc.bill} hint={sc.billHint} files={files} onChange={setFiles} error={err('file')} />
        </div>
        {!file && (
          <div className="span-2">
            <TextField name="noBillReason" label={sc.noBill} hint={sc.noBillHint} value={noBill} onChange={setNoBill} error={err('noBill')} />
          </div>
        )}
        <div className="span-2">
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={sc.spendSave} onCancel={onClose} />
        </div>
      </Form>
    </Dialog>
  );
}

function AskDialog({ orgId, branches, onClose, onDone }: { orgId: string; branches: { branchId: string; name: string }[]; onClose: () => void; onDone: (note: string) => void }) {
  const { branch } = useWorkspace();
  const today = todayIST();
  const [branchId, setBranchId] = useState(branches.find((b) => b.branchId === branch?.id)?.branchId ?? branches[0]?.branchId ?? '');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [neededBy, setNeededBy] = useState('');
  const [touched, setTouched] = useState(false);
  const paise = paiseOf(amount);
  const errors = {
    amount: paise ? undefined : sc.amountError,
    reason: reason.trim().length >= 3 ? undefined : sc.reasonError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const r = await requestStaffCash(orgId, branchId, paise!, reason.trim(), neededBy && neededBy >= today ? neededBy : null);
    onDone(sc.asked(r.number));
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={sc.askTitle} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <SelectField name="branchId" label={sc.branch} value={branchId} onChange={setBranchId} options={branches.map((b) => ({ value: b.branchId, label: b.name }))} />
        <TextField name="amountMinor" label={sc.amount} hint={sc.amountHint} value={amount} onChange={setAmount} error={err('amount')} />
        <TextField name="reason" label={sc.askReason} value={reason} onChange={setReason} error={err('reason')} />
        <TextField name="neededBy" type="date" label={sc.neededBy} value={neededBy} onChange={setNeededBy} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={sc.askSave} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Cash given and waiting to be confirmed: the person confirms or says it didn't arrive; management cancels. */
function WaitingTable({
  orgId,
  list,
  showPerson,
  mine,
  mayCancel,
  onDone,
}: {
  orgId: string;
  list: StaffTopup[];
  showPerson: boolean;
  mine: boolean;
  mayCancel: boolean;
  onDone: (note: string) => void;
}) {
  const act = useAction();
  const [deciding, setDeciding] = useState<{ topup: StaffTopup; decision: 'DECLINE' | 'CANCEL' } | null>(null);
  return (
    <>
      {act.error && <FormError error={act.error} />}
      <TableWrap label={mine ? sc.waitingTitle : sc.waitingGiven}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{sc.colNumber}</th>
              {showPerson && <th scope="col">{sc.colPerson}</th>}
              <th scope="col">{sc.colBranch}</th>
              <th scope="col" className="num">
                {sc.colAmount}
              </th>
              <th scope="col">{sc.colBy}</th>
              <th scope="col">{sc.colStatus}</th>
              <th scope="col">
                <span className="sr-only">{sc.colActions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.map((t) => (
              <tr key={t.staffTopupId}>
                <td>{t.number}</td>
                {showPerson && <td>{t.holderName}</td>}
                <td className="small">{t.branchName}</td>
                <td className="num">{money(t.amountMinor)}</td>
                <td className="small">
                  {t.givenBy}
                  {t.note && <div className="muted">{t.note}</div>}
                </td>
                <td>
                  <TopupBadge status={t.status} />
                </td>
                <td className="cell-actions">
                  {mine && (
                    <>
                      <button
                        type="button"
                        className="btn btn-text"
                        disabled={act.busy}
                        aria-label={sc.confirmLabel(t.number)}
                        onClick={() =>
                          void act.run(async () => {
                            await decideStaffTopup(orgId, t.staffTopupId, 'RECEIVE');
                            onDone(sc.confirmed);
                          })
                        }
                      >
                        {sc.confirm}
                      </button>
                      <button type="button" className="btn btn-text" onClick={() => setDeciding({ topup: t, decision: 'DECLINE' })} aria-label={sc.notArrivedLabel(t.number)}>
                        {sc.notArrived}
                      </button>
                    </>
                  )}
                  {mayCancel && (
                    <button type="button" className="btn btn-text" onClick={() => setDeciding({ topup: t, decision: 'CANCEL' })} aria-label={sc.cancelLabel(t.number)}>
                      {sc.cancel}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {deciding && (
        <ConfirmWithReason
          title={deciding.decision === 'DECLINE' ? sc.notArrivedTitle(deciding.topup.number) : sc.cancelTitle(deciding.topup.number)}
          body={`${money(deciding.topup.amountMinor)} · ${deciding.topup.givenBy}`}
          confirmLabel={deciding.decision === 'DECLINE' ? sc.notArrived : sc.cancel}
          onConfirm={async (reason) => {
            await decideStaffTopup(orgId, deciding.topup.staffTopupId, deciding.decision, reason);
            setDeciding(null);
            onDone(deciding.decision === 'DECLINE' ? sc.notArrivedDone : sc.cancelled);
          }}
          onClose={() => setDeciding(null)}
        />
      )}
    </>
  );
}

function MineTab({ orgId }: { orgId: string }) {
  const data = useAsync(() => myStaffCash(orgId), [orgId]);
  const [dialog, setDialog] = useState<'spend' | 'ask' | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const act = useAction();
  const after = (note: string) => {
    setDone(note);
    data.reload();
  };
  const entryDialogs = useEntryDialogs(orgId, after);
  const d = data.data;
  if (data.loading && !d) return <SkeletonRows />;
  if (!d) return <ErrorState message={data.error ?? ''} onRetry={data.reload} />;
  const spends = d.holds && d.branches.length > 0;
  return (
    <>
      <div className="stats">
        <Stat label={sc.holding} value={money(d.balanceMinor)} note={sc.holdingNote} />
        <Stat label={sc.waiting} value={money(d.waitingMinor)} note={sc.waitingNote} tone={d.waitingMinor ? 'warn' : undefined} />
      </div>
      {!d.holds && <Notice tone="warn">{sc.notHolder}</Notice>}
      {done && <Notice tone="ok">{done}</Notice>}
      {spends && (
        <div className="toolbar">
          <button type="button" className="btn btn-filled" onClick={() => setDialog('spend')} disabled={d.balanceMinor <= 0}>
            {sc.spend}
          </button>
          <button type="button" className="btn btn-outlined" onClick={() => setDialog('ask')}>
            {sc.ask}
          </button>
        </div>
      )}
      {d.waiting.length > 0 && (
        <section className="section" aria-labelledby="staffcash-waiting">
          <h2 id="staffcash-waiting">{sc.waitingTitle}</h2>
          <WaitingTable orgId={orgId} list={d.waiting} showPerson={false} mine mayCancel={false} onDone={after} />
        </section>
      )}
      <section className="section" aria-labelledby="staffcash-entries">
        <h2 id="staffcash-entries">{sc.yourEntries}</h2>
        {d.entries.length ? (
          <EntryTable orgId={orgId} entries={d.entries} showPerson={false} mayAddFile={() => d.holds} mayReverse={() => false} onAddFile={entryDialogs.onAddFile} onReverse={entryDialogs.onReverse} />
        ) : (
          <EmptyState icon="wallet" title={sc.noEntries} message={sc.noEntriesHint} />
        )}
      </section>
      {d.requests.length > 0 && (
        <section className="section" aria-labelledby="staffcash-requests">
          <h2 id="staffcash-requests">{sc.yourRequests}</h2>
          {act.error && <FormError error={act.error} />}
          <RequestTable
            list={d.requests}
            showPerson={false}
            actions={(r) =>
              r.status === 'REQUESTED' ? (
                <button
                  type="button"
                  className="btn btn-text"
                  disabled={act.busy}
                  aria-label={sc.withdrawLabel(r.number)}
                  onClick={() =>
                    void act.run(async () => {
                      await decideStaffRequest(orgId, r.staffRequestId, 'WITHDRAW');
                      after(sc.withdrawn);
                    })
                  }
                >
                  {sc.withdraw}
                </button>
              ) : null
            }
          />
        </section>
      )}
      {dialog === 'spend' && <SpendDialog orgId={orgId} branches={d.branches} onClose={() => setDialog(null)} onDone={after} />}
      {dialog === 'ask' && <AskDialog orgId={orgId} branches={d.branches} onClose={() => setDialog(null)} onDone={after} />}
      {entryDialogs.dialogs}
    </>
  );
}

// ------------------------------------------------------------------ people (management)

function GiveDialog({
  orgId,
  branchId,
  person,
  request,
  onClose,
  onDone,
}: {
  orgId: string;
  branchId: string;
  person: { uid: string; name: string };
  request?: StaffRequest;
  onClose: () => void;
  onDone: (note: string) => void;
}) {
  const [amount, setAmount] = useState(request ? String(request.amountMinor / 100) : '');
  const [note, setNote] = useState(request ? request.reason : '');
  const [touched, setTouched] = useState(false);
  const paise = paiseOf(amount);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!paise) return;
    const r = await giveStaffCash(orgId, branchId, person.uid, paise, note.trim(), request?.staffRequestId);
    onDone(sc.given(r.number));
    onClose();
  });
  return (
    <Dialog title={sc.giveTitle(person.name)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{sc.giveHint}</p>
        <TextField name="amountMinor" label={sc.amount} hint={sc.amountHint} value={amount} onChange={setAmount} error={touched && !paise ? sc.amountError : undefined} />
        <TextField name="note" label={sc.note} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={sc.giveSave} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function GiveBackDialog({
  orgId,
  branchId,
  person,
  onClose,
  onDone,
}: {
  orgId: string;
  branchId: string;
  person: { uid: string; name: string; balanceMinor: number };
  onClose: () => void;
  onDone: (note: string) => void;
}) {
  const [amount, setAmount] = useState(String(person.balanceMinor / 100));
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const paise = paiseOf(amount);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!paise) return;
    await giveBackStaffCash(orgId, branchId, person.uid, paise, note.trim());
    onDone(sc.givenBack);
    onClose();
  });
  return (
    <Dialog title={sc.giveBackTitle(person.name)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{sc.giveBackHint(money(person.balanceMinor))}</p>
        <TextField name="amountMinor" label={sc.amount} hint={sc.amountHint} value={amount} onChange={setAmount} error={touched && !paise ? sc.amountError : undefined} />
        <TextField name="note" label={sc.note} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={sc.giveBackSave} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** One person's petty cash seen from the branch: what they hold, their entries and the cash given to them. */
function PersonDialog({ orgId, branchId, uid, mayManage, onClose, onDone }: { orgId: string; branchId: string; uid: string; mayManage: boolean; onClose: () => void; onDone: (note: string) => void }) {
  const { user } = useAuth();
  const data = useAsync(() => staffCashPerson(orgId, branchId, uid), [orgId, branchId, uid]);
  const after = (note: string) => {
    data.reload();
    onDone(note);
  };
  const entryDialogs = useEntryDialogs(orgId, after);
  const p = data.data;
  return (
    <Dialog title={p ? sc.personTitle(p.name) : sc.open} subtitle={p ? sc.personHolds(money(p.balanceMinor)) : undefined} onClose={onClose} wide>
      {data.loading && !p ? (
        <SkeletonRows />
      ) : !p ? (
        <ErrorState message={data.error ?? ''} onRetry={data.reload} />
      ) : (
        <>
          <div className="page-header-row">
            <span />
            {p.entries.length > 0 && (
              <ExportMenu
                what={sc.exportPerson}
                build={() => ({ baseName: exportName('staff-petty-cash', p.name), sheet: { name: sc.sheetSpends, rows: entryRows(p.entries) }, count: p.entries.length })}
              />
            )}
          </div>
          {p.entries.length ? (
            <EntryTable
              orgId={orgId}
              entries={p.entries}
              showPerson={false}
              mayAddFile={() => mayManage}
              mayReverse={(e) => mayManage && e.holderUid !== user?.uid && e.branchId === branchId}
              onAddFile={entryDialogs.onAddFile}
              onReverse={entryDialogs.onReverse}
            />
          ) : (
            <EmptyState icon="wallet" title={sc.noEntries} message={sc.noEntriesHint} />
          )}
          {p.given.length > 0 && (
            <section className="section" aria-labelledby="staffcash-given">
              <h2 id="staffcash-given">{sc.givenList}</h2>
              <WaitingTable orgId={orgId} list={p.given} showPerson={false} mine={false} mayCancel={false} onDone={after} />
            </section>
          )}
          {entryDialogs.dialogs}
        </>
      )}
    </Dialog>
  );
}

function PeopleTab({ orgId, branchId, mayManage, round, onDone }: { orgId: string; branchId: string; mayManage: boolean; round: number; onDone: (note: string) => void }) {
  const { user } = useAuth();
  const data = useAsync(() => staffCashPeople(orgId, branchId), [orgId, branchId, round]);
  const [giving, setGiving] = useState<{ uid: string; name: string } | null>(null);
  const [taking, setTaking] = useState<{ uid: string; name: string; balanceMinor: number } | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const d = data.data;
  if (data.loading && !d) return <SkeletonRows />;
  if (!d) return <ErrorState message={data.error ?? ''} onRetry={data.reload} />;
  return (
    <>
      <p className="muted">{sc.peopleIntro}</p>
      <div className="stats">
        <Stat label={sc.held} value={money(d.totals.balanceMinor)} note={sc.heldNote} />
        <Stat label={sc.givenToConfirm} value={money(d.totals.waitingMinor)} tone={d.totals.waitingMinor ? 'warn' : undefined} />
      </div>
      {d.people.length === 0 ? (
        <EmptyState icon="people" title={sc.noPeople} message={sc.noPeopleHint} />
      ) : (
        <TableWrap label={sc.tabs.people}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{sc.colPerson}</th>
                <th scope="col" className="num">
                  {sc.colHolds}
                </th>
                <th scope="col" className="num">
                  {sc.colWaiting}
                </th>
                <th scope="col">
                  <span className="sr-only">{sc.colActions}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {d.people.map((p) => {
                const self = p.uid === user?.uid;
                return (
                  <tr key={p.uid}>
                    <td>
                      {p.name}
                      {!p.holdsHere && <div className="muted small">{sc.notHereNow}</div>}
                    </td>
                    <td className="num">{money(p.balanceMinor)}</td>
                    <td className="num">{p.waitingMinor ? money(p.waitingMinor) : '—'}</td>
                    <td className="cell-actions">
                      <button type="button" className="btn btn-text" onClick={() => setOpened(p.uid)} aria-label={sc.openLabel(p.name)}>
                        {sc.open}
                      </button>
                      {mayManage && !self && p.holdsHere && (
                        <button type="button" className="btn btn-text" onClick={() => setGiving(p)} aria-label={sc.giveLabel(p.name)}>
                          {sc.give}
                        </button>
                      )}
                      {mayManage && !self && p.balanceMinor > 0 && (
                        <button type="button" className="btn btn-text" onClick={() => setTaking(p)} aria-label={sc.giveBackLabel(p.name)}>
                          {sc.giveBack}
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
      {d.waiting.length > 0 && (
        <section className="section" aria-labelledby="staffcash-waiting-given">
          <h2 id="staffcash-waiting-given">{sc.waitingGiven}</h2>
          <WaitingTable orgId={orgId} list={d.waiting} showPerson mine={false} mayCancel={mayManage} onDone={onDone} />
        </section>
      )}
      {giving && <GiveDialog orgId={orgId} branchId={branchId} person={giving} onClose={() => setGiving(null)} onDone={onDone} />}
      {taking && <GiveBackDialog orgId={orgId} branchId={branchId} person={taking} onClose={() => setTaking(null)} onDone={onDone} />}
      {opened && <PersonDialog orgId={orgId} branchId={branchId} uid={opened} mayManage={mayManage} onClose={() => setOpened(null)} onDone={onDone} />}
    </>
  );
}

// ------------------------------------------------------------------ spends, requests, report

function MonthPicker({ month, onChange }: { month: string; onChange: (m: string) => void }) {
  return (
    <div className="toolbar">
      <label className="field-inline">
        {sc.month}
        <input type="month" value={month} max={monthIST()} onChange={(e) => e.target.value && onChange(e.target.value)} />
      </label>
    </div>
  );
}

function spendsSheet(branchName: string, s: Spends) {
  return { baseName: exportName('staff-petty-cash', branchName, s.month), sheet: { name: sc.sheetSpends, rows: entryRows(s.entries) }, count: s.entries.length };
}

function SpendsTab({
  orgId,
  branchId,
  branchName,
  mayManage,
  round,
  onDone,
}: {
  orgId: string;
  branchId: string;
  branchName: string;
  mayManage: boolean;
  round: number;
  onDone: (note: string) => void;
}) {
  const { user } = useAuth();
  const [month, setMonth] = useState(monthIST());
  const data = useAsync(() => staffCashSpends(orgId, branchId, month), [orgId, branchId, month, round]);
  const entryDialogs = useEntryDialogs(orgId, onDone);
  const s = data.data;
  return (
    <>
      <div className="page-header-row">
        <p className="muted">{sc.spendsIntro}</p>
        {s && s.entries.length > 0 && <ExportMenu what={sc.exportSpends} build={() => spendsSheet(branchName, s)} />}
      </div>
      <MonthPicker month={month} onChange={setMonth} />
      {data.loading && !s ? (
        <SkeletonRows />
      ) : !s ? (
        <ErrorState message={data.error ?? ''} onRetry={data.reload} />
      ) : !s.entries.length ? (
        <EmptyState icon="calendar" title={sc.noSpends} message={sc.noSpendsHint} />
      ) : (
        <>
          <div className="stats">
            <Stat label={sc.totalGiven} value={money(s.totals.givenMinor)} />
            <Stat label={sc.totalSpent} value={money(s.totals.spentMinor - s.totals.reversedMinor)} />
            <Stat label={sc.totalReversed} value={money(s.totals.reversedMinor)} />
            <Stat label={sc.totalReturned} value={money(s.totals.returnedMinor)} />
          </div>
          {s.truncated && <Notice tone="warn">{sc.truncated}</Notice>}
          <EntryTable
            orgId={orgId}
            entries={s.entries}
            showPerson
            mayAddFile={(e) => mayManage || e.holderUid === user?.uid}
            mayReverse={(e) => mayManage && e.holderUid !== user?.uid}
            onAddFile={entryDialogs.onAddFile}
            onReverse={entryDialogs.onReverse}
          />
        </>
      )}
      {entryDialogs.dialogs}
    </>
  );
}

function RequestTable({ list, showPerson, actions }: { list: StaffRequest[]; showPerson: boolean; actions: (r: StaffRequest) => ReactNode }) {
  return (
    <TableWrap label={sc.tabs.requests}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{sc.colNumber}</th>
            {showPerson && <th scope="col">{sc.colAsked}</th>}
            <th scope="col">{sc.colBranch}</th>
            <th scope="col" className="num">
              {sc.colAmount}
            </th>
            <th scope="col">{sc.colReason}</th>
            <th scope="col">{sc.colNeededBy}</th>
            <th scope="col">{sc.colStatus}</th>
            <th scope="col">
              <span className="sr-only">{sc.colActions}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {list.map((r) => (
            <tr key={r.staffRequestId}>
              <td>{r.number}</td>
              {showPerson && <td>{r.holderName}</td>}
              <td className="small">{r.branchName}</td>
              <td className="num">{money(r.amountMinor)}</td>
              <td className="small">
                {r.reason}
                {r.declineReason && <div className="muted">{r.declineReason}</div>}
              </td>
              <td className="small">{r.neededBy ? dayWords(r.neededBy) : '—'}</td>
              <td>
                <RequestBadge status={r.status} />
                {r.topupNumber && <div className="muted small">{r.topupNumber}</div>}
              </td>
              <td className="cell-actions">{actions(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function RequestsTab({ orgId, branchId, mayManage, round, onDone }: { orgId: string; branchId: string; mayManage: boolean; round: number; onDone: (note: string) => void }) {
  const { user } = useAuth();
  const data = useAsync(() => staffCashRequests(orgId, branchId), [orgId, branchId, round]);
  const [giving, setGiving] = useState<StaffRequest | null>(null);
  const [declining, setDeclining] = useState<StaffRequest | null>(null);
  const list = data.data;
  if (data.loading && !list) return <SkeletonRows />;
  if (!list) return <ErrorState message={data.error ?? ''} onRetry={data.reload} />;
  return (
    <>
      <p className="muted">{sc.requestsIntro}</p>
      {list.length === 0 ? (
        <EmptyState icon="chat" title={sc.noRequests} message={sc.noRequestsHint} />
      ) : (
        <RequestTable
          list={list}
          showPerson
          actions={(r) =>
            mayManage && r.status === 'REQUESTED' && r.holderUid !== user?.uid ? (
              <>
                <button type="button" className="btn btn-text" onClick={() => setGiving(r)} aria-label={sc.giveForRequestLabel(r.number)}>
                  {sc.giveForRequest}
                </button>
                <button type="button" className="btn btn-text" onClick={() => setDeclining(r)} aria-label={sc.declineLabel(r.number)}>
                  {sc.decline}
                </button>
              </>
            ) : null
          }
        />
      )}
      {giving && <GiveDialog orgId={orgId} branchId={branchId} person={{ uid: giving.holderUid, name: giving.holderName }} request={giving} onClose={() => setGiving(null)} onDone={onDone} />}
      {declining && (
        <ConfirmWithReason
          title={sc.declineTitle(declining.number)}
          body={`${money(declining.amountMinor)} · ${declining.holderName}`}
          confirmLabel={sc.decline}
          onConfirm={async (reason) => {
            await decideStaffRequest(orgId, declining.staffRequestId, 'DECLINE', reason);
            setDeclining(null);
            onDone(sc.declined);
          }}
          onClose={() => setDeclining(null)}
        />
      )}
    </>
  );
}

function ReportTab({ orgId }: { orgId: string }) {
  const [month, setMonth] = useState(monthIST());
  const data = useAsync(() => staffCashReport(orgId, month), [orgId, month]);
  const r = data.data;
  return (
    <>
      <div className="page-header-row">
        <p className="muted">{sc.reportIntro}</p>
        {r && r.people.length > 0 && <ExportMenu what={sc.exportReport} build={() => reportSheet(r)} />}
      </div>
      <MonthPicker month={month} onChange={setMonth} />
      {data.loading && !r ? (
        <SkeletonRows />
      ) : !r ? (
        <ErrorState message={data.error ?? ''} onRetry={data.reload} />
      ) : !r.people.length ? (
        <EmptyState icon="insights" title={sc.noReport} message={sc.noReportHint} />
      ) : (
        <>
          <TableWrap label={sc.tabs.report}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{sc.colPerson}</th>
                  <th scope="col" className="num">
                    {sc.colGiven}
                  </th>
                  <th scope="col" className="num">
                    {sc.colSpent}
                  </th>
                  <th scope="col" className="num">
                    {sc.colReturned}
                  </th>
                  <th scope="col" className="num">
                    {sc.colHoldsNow}
                  </th>
                </tr>
              </thead>
              <tbody>
                {r.people.map((p) => (
                  <tr key={p.uid}>
                    <td>{p.name}</td>
                    <td className="num">{money(p.givenMinor)}</td>
                    <td className="num">{money(p.spentMinor)}</td>
                    <td className="num">{money(p.returnedMinor)}</td>
                    <td className="num">{money(p.balanceMinor)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{sc.total}</th>
                  <td className="num">{money(r.totals.givenMinor)}</td>
                  <td className="num">{money(r.totals.spentMinor)}</td>
                  <td className="num">{money(r.totals.returnedMinor)}</td>
                  <td className="num">{money(r.totals.balanceMinor)}</td>
                </tr>
              </tfoot>
            </table>
          </TableWrap>
          {r.branches.length > 0 && (
            <section className="section" aria-labelledby="staffcash-by-branch">
              <h2 id="staffcash-by-branch">{sc.byBranch}</h2>
              <TableWrap label={sc.byBranch}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{sc.colBranch}</th>
                      <th scope="col" className="num">
                        {sc.colSpent}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.branches.map((b) => (
                      <tr key={b.branchId}>
                        <td>{b.name}</td>
                        <td className="num">{money(b.spentMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </section>
          )}
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ the page

/** The tabs that need a branch (People, Spends, Requests), for the branch chosen in the top bar. */
function BranchTabs({ orgId, branchId, tab }: { orgId: string; branchId: string; tab: Tab }) {
  const { claims } = useAuth();
  const { myBranches } = useWorkspace();
  const [done, setDone] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const mayManage = can(claims, 'staffcash.manage', orgId, branchId);
  const after = (note: string) => {
    setDone(note);
    setRound((r) => r + 1);
  };
  const branchName = myBranches.find((b) => b.id === branchId)?.name ?? '';
  if (!can(claims, 'staffcash.view', orgId, branchId)) return <EmptyState icon="store" title={sc.notAtBranch} message={sc.notAtBranchHint} />;
  return (
    <>
      {done && <Notice tone="ok">{done}</Notice>}
      {tab === 'people' ? (
        <PeopleTab orgId={orgId} branchId={branchId} mayManage={mayManage} round={round} onDone={after} />
      ) : tab === 'spends' ? (
        <SpendsTab orgId={orgId} branchId={branchId} branchName={branchName} mayManage={mayManage} round={round} onDone={after} />
      ) : (
        <RequestsTab orgId={orgId} branchId={branchId} mayManage={mayManage} round={round} onDone={after} />
      )}
    </>
  );
}

export function StaffCashPage() {
  const { org, myBranches, branch, setBranchId } = useWorkspace();
  const { claims } = useAuth();
  const [params, setParams] = useSearchParams();
  const idBase = useId();
  const askedBranch = params.get('branch');
  // A notice names the branch (a request, cash not received): work there, if the person works there. Once per link, so
  // choosing another branch in the top bar afterwards isn't undone.
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (!askedBranch || followed.current === askedBranch || !myBranches.some((b) => b.id === askedBranch)) return;
    followed.current = askedBranch;
    if (askedBranch !== branch?.id) setBranchId(askedBranch);
  }, [askedBranch, branch?.id, myBranches, setBranchId]);
  if (!org) return <NoOrgState />;
  const holds = can(claims, 'staffcash.hold', org.id);
  const views = can(claims, 'staffcash.view', org.id);
  // Your own petty cash for those who may hold it (or who see nothing else); the rest for those who see it.
  const tabs: Tab[] = [...(holds || !views ? (['mine'] as Tab[]) : []), ...(views ? (['people', 'spends', 'requests', 'report'] as Tab[]) : [])];
  const asked = params.get('tab') as Tab | null;
  const tab: Tab = asked && tabs.includes(asked) ? asked : tabs[0];
  const pick = (v: Tab) =>
    setParams(
      (p) => {
        if (v === tabs[0]) p.delete('tab');
        else p.set('tab', v);
        return p;
      },
      { replace: true },
    );
  const body =
    tab === 'mine' ? (
      <MineTab orgId={org.id} />
    ) : tab === 'report' ? (
      <ReportTab orgId={org.id} />
    ) : (
      <NeedBranch>{(branchId) => <BranchTabs key={branchId} orgId={org.id} branchId={branchId} tab={tab} />}</NeedBranch>
    );
  return (
    <>
      <header className="page-header">
        <PageTitle>{sc.nav}</PageTitle>
        <p className="muted">{sc.intro}</p>
      </header>
      {tabs.length > 1 ? (
        <>
          <Tabs idBase={idBase} label={sc.tabsLabel} value={tab} onChange={pick} tabs={tabs.map((v) => ({ value: v, label: sc.tabs[v] }))} />
          <TabPanel idBase={idBase} value={tab}>
            {body}
          </TabPanel>
        </>
      ) : (
        body
      )}
    </>
  );
}
