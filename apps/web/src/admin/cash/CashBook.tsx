// Cash and bills → Cash at branch (docs/CASHBOOK.md): a branch's cash in hand, petty cash and cash on its way to the
// accountant, and whether it has held its cash too long or too much; a day's entries (cash payments come in by
// themselves) with other cash in and out, corrections and the close; the petty cash with its files (up to 10 a spend)
// and the cash head office sent, to confirm; handovers, and those waiting for the person who receives them.
// Server: functions/src/cashbook.
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import {
  addSpendFile,
  addSpendFiles,
  cashReceivers,
  closeDay,
  correctEntry,
  countOf,
  type DayBook,
  dayBook,
  decideTopup,
  DENOMINATIONS,
  type Denomination,
  type Direction,
  type Entry,
  feesWithRiders,
  type FeeWithRider,
  fetchReceipt,
  fetchSpendFile,
  givePetty,
  handInFees,
  handOver,
  type Handover,
  type HandoverStatus,
  listCloses,
  listHandovers,
  listTopups,
  MAX_SPEND_FILES,
  receiveHandover,
  recordCash,
  returnHandover,
  spendFiles,
  spendPetty,
  type Topup,
  type TopupStatus,
  topUpPetty,
  withdrawHandover,
} from '../../data/cash';
import { addDays } from '../../shared/dates';
import { inUse } from '../../shared/moduleUse';
import { viewFiles } from '../../shared/fileView';
import { money } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { cb } from '../../strings/cash';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { BranchOrAll, Notice, Stat, TabPanel, Tabs } from '../components/kit';
import { EveryBranch } from './CashReports';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';
import { dayWords, FileField, FilesField, fileTypeOk, paiseOf, paiseOrZero } from './parts';

export const HandoverBadge = makeStatusBadge<HandoverStatus>({ SUBMITTED: 'warn', RECEIVED: 'ok', RETURNED: 'muted', WITHDRAWN: 'muted' }, cb.handoverStatus);
const TopupBadge = makeStatusBadge<TopupStatus>({ SENT: 'warn', RECEIVED: 'ok', DECLINED: 'muted', CANCELLED: 'muted' }, cb.topupStatus);

type Tab = 'day' | 'petty' | 'handovers' | 'closes';
const TABS: Tab[] = ['day', 'petty', 'handovers', 'closes'];
const isDay = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** What an entry is about, in words: the member, the handover, the expense, the entry it corrects, who was paid. */
function details(e: Entry) {
  const parts = [e.note];
  if (e.payment?.memberCode) parts.push(cb.member(e.payment.memberCode));
  if (e.topup) parts.push(`${cb.fromOffice} (${e.topup.number})`);
  if (e.corrects) parts.push(cb.corrects(e.corrects.number, dayWords(e.corrects.day)));
  if (e.paidTo && e.kind !== 'EXPENSE') parts.push(cb.paidTo(e.paidTo));
  if (!e.hasReceipt && e.noReceiptReason) parts.push(cb.noReceipt(e.noReceiptReason));
  return parts.filter(Boolean).join(' · ');
}

// ------------------------------------------------------------------ dialogs

/** Other cash in or out of the drawer, with a reason. */
function RecordDialog({ orgId, branchId, direction, onClose, onDone }: { orgId: string; branchId: string; direction: Direction; onClose: () => void; onDone: (note: string) => void }) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const paise = paiseOf(amount);
  const errors = { amount: paise ? undefined : cb.amountError, reason: reason.trim().length >= 3 ? undefined : cb.reasonError };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.amount || errors.reason) return;
    const r = await recordCash(orgId, branchId, direction, paise!, reason.trim());
    onDone(cb.recorded(r.number));
    onClose();
  });
  return (
    <Dialog title={direction === 'IN' ? cb.recordIn : cb.recordOut} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{direction === 'IN' ? cb.recordInHint : cb.recordOutHint}</p>
        <TextField name="amountMinor" label={cb.amount} hint={cb.amountHint} value={amount} onChange={setAmount} error={touched ? errors.amount : undefined} />
        <TextField name="reason" label={cb.reason} hint={cb.reasonHint} value={reason} onChange={setReason} error={touched ? errors.reason : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={cb.record} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** A correction: a new entry in the same book, on the open day, naming the one it corrects. */
function CorrectDialog({ orgId, entry, onClose, onDone }: { orgId: string; entry: Entry; onClose: () => void; onDone: (note: string) => void }) {
  const [direction, setDirection] = useState<Direction>(entry.direction === 'IN' ? 'OUT' : 'IN');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const paise = paiseOf(amount);
  const errors = { amount: paise ? undefined : cb.amountError, reason: reason.trim().length >= 3 ? undefined : cb.reasonError };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.amount || errors.reason) return;
    const r = await correctEntry(orgId, entry.entryId, direction, paise!, reason.trim());
    onDone(cb.recorded(r.number));
    onClose();
  });
  return (
    <Dialog title={cb.correctTitle(entry.number)} subtitle={`${cb.kind[entry.kind]} · ${money(entry.amountMinor)} · ${dayWords(entry.day)}`} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{cb.correctBody}</p>
        <SelectField
          name="direction"
          label={cb.correctDirection}
          value={direction}
          onChange={setDirection}
          options={[
            { value: 'IN', label: cb.correctIn },
            { value: 'OUT', label: cb.correctOut },
          ]}
        />
        <TextField name="amountMinor" label={cb.amount} hint={cb.amountHint} value={amount} onChange={setAmount} error={touched ? errors.amount : undefined} />
        <TextField name="reason" label={cb.reason} hint={cb.reasonHint} value={reason} onChange={setReason} error={touched ? errors.reason : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={cb.saveCorrection} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/**
 * A top-up from the branch's own drawer (head office's cash is sent and confirmed instead). While the branch has cash
 * to hand over, only someone who receives cash for the organization moves it, with the reason (the server checks).
 */
function TopUpDialog({ orgId, branchId, over, onClose, onDone }: { orgId: string; branchId: string; over: boolean; onClose: () => void; onDone: (note: string) => void }) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const paise = paiseOf(amount);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!paise) return;
    await topUpPetty(orgId, branchId, paise, note.trim());
    onDone(cb.toppedUp);
    onClose();
  });
  return (
    <Dialog title={cb.topUpTitle} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{cb.topUpHint}</p>
        <TextField name="amountMinor" label={cb.amount} hint={cb.amountHint} value={amount} onChange={setAmount} error={touched && !paise ? cb.amountError : undefined} />
        {over ? (
          <TextField name="note" label={cb.topUpNoteOver} hint={cb.topUpNoteOverHint} value={note} onChange={setNote} />
        ) : (
          <TextField name="note" label={cb.note} value={note} onChange={setNote} />
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={cb.topUpSave} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Head office sends the branch petty cash: it counts once someone at the branch confirms it arrived. */
function SendPettyDialog({ orgId, branchId, branchName, onClose, onDone }: { orgId: string; branchId: string; branchName: string; onClose: () => void; onDone: (note: string) => void }) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const paise = paiseOf(amount);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!paise) return;
    await givePetty(orgId, branchId, paise, note.trim());
    onDone(cb.pettySent);
    onClose();
  });
  return (
    <Dialog title={cb.sendPettyTitle(branchName)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{cb.sendPettyHint}</p>
        <TextField name="amountMinor" label={cb.amount} hint={cb.amountHint} value={amount} onChange={setAmount} error={touched && !paise ? cb.amountError : undefined} />
        <TextField name="note" label={cb.note} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={cb.sendPettySave} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Another file for a spend (a bill, a payment record), up to 10 with its first receipt. */
function AddFileDialog({ orgId, entry, onClose, onDone }: { orgId: string; entry: Entry; onClose: () => void; onDone: (note: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const problem = !file ? cb.fileNeeded : !fileTypeOk(file) ? cb.fileWrongType : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (problem || !file) return;
    await addSpendFile(orgId, entry.entryId, file);
    onDone(cb.fileAdded);
    onClose();
  });
  return (
    <Dialog title={cb.addFileTitle(entry.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <FileField name="file.content" label={cb.fileLabel} hint={cb.addFileHint(MAX_SPEND_FILES - entry.fileCount)} file={file} onChange={setFile} error={touched ? problem : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={cb.addFile} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** A spend from the petty cash, with its receipt (a photo or PDF) or why there is none. */
function SpendDialog({ orgId, branchId, onClose, onDone }: { orgId: string; branchId: string; onClose: () => void; onDone: (note: string) => void }) {
  const [amount, setAmount] = useState('');
  const [paidTo, setPaidTo] = useState('');
  const [reason, setReason] = useState('');
  const [receipts, setReceipts] = useState<File[]>([]);
  const receipt = receipts[0] ?? null;
  const [noReceipt, setNoReceipt] = useState('');
  const [touched, setTouched] = useState(false);
  const paise = paiseOf(amount);
  const errors = {
    amount: paise ? undefined : cb.amountError,
    paidTo: paidTo.trim().length >= 2 ? undefined : cb.paidToError,
    reason: reason.trim().length >= 3 ? undefined : cb.reasonError,
    receipt: receipts.some((f) => !fileTypeOk(f)) ? cb.fileWrongType : receipts.length > MAX_SPEND_FILES ? cb.tooManyFiles(MAX_SPEND_FILES) : undefined,
    noReceipt: receipt || noReceipt.trim().length >= 3 ? undefined : cb.noReceiptError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const r = await spendPetty(orgId, branchId, { amountMinor: paise!, paidTo: paidTo.trim(), reason: reason.trim(), receipt, noReceiptReason: noReceipt.trim() });
    // The spend is saved: the other files follow one by one, and any that fail are added later from the entry.
    const missed = await addSpendFiles(orgId, r.entryId, receipts.slice(1));
    onDone(missed ? cb.spentFilesMissed(r.number, missed) : cb.spent(r.number));
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={cb.spendTitle} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="amountMinor" label={cb.amount} hint={cb.amountHint} value={amount} onChange={setAmount} error={err('amount')} />
        <TextField name="paidTo" label={cb.paidToLabel} value={paidTo} onChange={setPaidTo} error={err('paidTo')} />
        <div className="span-2">
          <TextField name="reason" label={cb.spentOn} value={reason} onChange={setReason} error={err('reason')} />
        </div>
        <div className="span-2">
          <FilesField name="receipt.content" label={cb.receiptFile} hint={cb.receiptHint} files={receipts} onChange={setReceipts} error={err('receipt')} />
        </div>
        {!receipt && (
          <div className="span-2">
            <TextField name="noReceiptReason" label={cb.noReceiptReason} hint={cb.noReceiptHint} value={noReceipt} onChange={setNoReceipt} error={err('noReceipt')} />
          </div>
        )}
        <div className="span-2">
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={cb.spendSave} onCancel={onClose} />
        </div>
      </Form>
    </Dialog>
  );
}

function HandOverDialog({ orgId, branchId, drawerMinor, onClose, onDone }: { orgId: string; branchId: string; drawerMinor: number; onClose: () => void; onDone: (note: string) => void }) {
  const receivers = useAsync(() => cashReceivers(orgId, branchId), [orgId, branchId]);
  const [toUid, setToUid] = useState('');
  const [amount, setAmount] = useState(drawerMinor > 0 ? String(drawerMinor / 100) : '');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const paise = paiseOf(amount);
  const list = receivers.data ?? [];
  const chosen = toUid || list[0]?.uid || '';
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!paise || !chosen) return;
    const r = await handOver(orgId, branchId, paise, chosen, note.trim());
    onDone(cb.handedOver(r.number));
    onClose();
  });
  return (
    <Dialog title={cb.handOverTitle} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{cb.handOverBody}</p>
        {receivers.loading && !receivers.data ? (
          <SkeletonRows rows={2} />
        ) : receivers.error && !receivers.data ? (
          <ErrorState message={receivers.error} onRetry={receivers.reload} />
        ) : !list.length ? (
          <Notice tone="warn">{cb.noReceivers}</Notice>
        ) : (
          <SelectField name="toUid" label={cb.receiver} value={chosen} onChange={setToUid} options={list.map((r) => ({ value: r.uid, label: r.name }))} />
        )}
        <TextField name="amountMinor" label={cb.amount} hint={cb.amountHint} value={amount} onChange={setAmount} error={touched && !paise ? cb.amountError : undefined} />
        <TextField name="note" label={cb.note} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={cb.handOverSave} onCancel={onClose} disabled={!list.length} />
      </Form>
    </Dialog>
  );
}

/** The receiver's count: what they counted, and a note when it differs from what was handed over. */
function ReceiveDialog({ orgId, handover, onClose, onDone }: { orgId: string; handover: Handover; onClose: () => void; onDone: (note: string) => void }) {
  const [counted, setCounted] = useState(String(handover.amountMinor / 100));
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const paise = paiseOrZero(counted);
  const diff = paise === null ? 0 : paise - handover.amountMinor;
  const errors = { counted: paise === null ? cb.countedError : undefined, note: diff !== 0 && note.trim().length < 3 ? cb.receiveNoteError : undefined };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.counted || errors.note) return;
    await receiveHandover(orgId, handover.handoverId, paise!, note.trim());
    onDone(cb.received(handover.number));
    onClose();
  });
  return (
    <Dialog title={cb.receiveTitle(handover.number)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{cb.receiveBody(money(handover.amountMinor), handover.from.name, handover.branchName)}</p>
        <TextField name="countedMinor" label={cb.counted} value={counted} onChange={setCounted} error={touched ? errors.counted : undefined} />
        {diff !== 0 && paise !== null && <Notice tone="warn">{cb.differs(diff, money)}</Notice>}
        <TextArea name="note" label={cb.receiveNote} rows={2} value={note} onChange={setNote} error={touched ? errors.note : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={cb.receiveSave} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** Closing a day: the drawer's count (by notes and coins if wished) against the book, with a note for a difference. */
function CloseDialog({
  orgId,
  branchId,
  day,
  expectedMinor,
  onClose,
  onDone,
}: {
  orgId: string;
  branchId: string;
  day: string;
  expectedMinor: number;
  onClose: () => void;
  onDone: (note: string) => void;
}) {
  const [byNotes, setByNotes] = useState(false);
  const [notes, setNotes] = useState<Partial<Record<Denomination, string>>>({});
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const counts = Object.fromEntries(DENOMINATIONS.map((d) => [d, Number((notes[d] ?? '').trim() || '0')])) as Record<Denomination, number>;
  const countsOk = DENOMINATIONS.every((d) => Number.isInteger(counts[d]) && counts[d] >= 0);
  const paise = byNotes ? (countsOk ? countOf(counts) : null) : paiseOrZero(counted);
  const diff = paise === null ? 0 : paise - expectedMinor;
  const errors = { counted: paise === null ? cb.countedError : undefined, note: diff !== 0 && note.trim().length < 3 ? cb.closeNoteError : undefined };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.counted || errors.note) return;
    const denominations = byNotes ? (Object.fromEntries(DENOMINATIONS.filter((d) => counts[d] > 0).map((d) => [d, counts[d]])) as Partial<Record<Denomination, number>>) : null;
    const r = await closeDay(orgId, branchId, { day, countedMinor: paise!, denominations, note: note.trim() });
    onDone(cb.closed(dayWords(r.day)));
    onClose();
  });
  return (
    <Dialog title={cb.closeTitle(dayWords(day))} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{cb.closeBody}</p>
        <Notice tone="ok">{cb.expected(money(expectedMinor))}</Notice>
        <label className="check">
          <input type="checkbox" checked={byNotes} onChange={(e) => setByNotes(e.target.checked)} /> {cb.byNotes}
        </label>
        <p className="muted small">{cb.byNotesHint}</p>
        {byNotes ? (
          <fieldset className="form-grid">
            <legend className="sr-only">{cb.byNotes}</legend>
            {DENOMINATIONS.map((d) => (
              <TextField key={d} name={`denominations.${d}`} label={cb.denominationCount(d)} type="number" value={notes[d] ?? ''} onChange={(v) => setNotes((s) => ({ ...s, [d]: v }))} />
            ))}
            <p className="span-2" aria-live="polite">
              <strong>{paise === null ? cb.countedError : cb.countTotal(money(paise))}</strong>
            </p>
          </fieldset>
        ) : (
          <TextField name="countedMinor" label={cb.counted} value={counted} onChange={setCounted} error={touched ? errors.counted : undefined} />
        )}
        {diff !== 0 && paise !== null && <Notice tone="warn">{cb.closeDiffers(diff, money)}</Notice>}
        <TextArea name="note" label={cb.closeNote} hint={cb.closeNoteHint} rows={2} value={note} onChange={setNote} error={touched ? errors.note : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={cb.closeSave} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ delivery fees with riders

/** One rider's fees: who has the cash, and the deliveries it was taken at. */
interface RiderGroup {
  key: string;
  name: string;
  fees: FeeWithRider[];
  totalMinor: number;
}

function byRider(fees: FeeWithRider[]): RiderGroup[] {
  const groups = new Map<string, RiderGroup>();
  for (const f of fees) {
    const key = `${f.with.uid ?? ''}|${f.with.name}`;
    const g = groups.get(key) ?? { key, name: f.with.name, fees: [], totalMinor: 0 };
    g.fees.push(f);
    g.totalMinor += f.amountMinor;
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** The cash a rider brings to the counter: the fees ticked are entered in the drawer as they are received. */
function HandInDialog({ orgId, branchId, group, onClose, onDone }: { orgId: string; branchId: string; group: RiderGroup; onClose: () => void; onDone: (note: string) => void }) {
  const [picked, setPicked] = useState<string[]>(group.fees.map((f) => f.deliveryId));
  const totalMinor = group.fees.filter((f) => picked.includes(f.deliveryId)).reduce((sum, f) => sum + f.amountMinor, 0);
  const { busy, error, issues, submit } = useSubmit(async () => {
    if (!picked.length) return;
    const r = await handInFees(orgId, branchId, picked);
    onDone(cb.handedIn(money(r.amountMinor), group.name));
    onClose();
  });
  return (
    <Dialog title={cb.handInTitle(group.name)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{cb.handInBody}</p>
        <fieldset className="checklist">
          <legend>{cb.handInWhich}</legend>
          {group.fees.map((f) => (
            <label key={f.deliveryId} className="check">
              <input
                type="checkbox"
                checked={picked.includes(f.deliveryId)}
                onChange={(e) => setPicked((list) => (e.target.checked ? [...list, f.deliveryId] : list.filter((x) => x !== f.deliveryId)))}
              />
              {cb.riderFee(f.memberName, dayWords(f.date), money(f.amountMinor))}
            </label>
          ))}
        </fieldset>
        <p aria-live="polite">
          <strong>{cb.handInTotal(money(totalMinor))}</strong>
        </p>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={cb.handInSave} onCancel={onClose} disabled={!picked.length} />
      </Form>
    </Dialog>
  );
}

/**
 * Delivery fees taken in cash at the door and not handed in yet: not in the drawer (the rider has the cash), so the
 * close doesn't count them; received here, they are entered in the drawer.
 */
function RiderFees({ orgId, branchId, mayManage, onDone }: { orgId: string; branchId: string; mayManage: boolean; onDone: (note: string) => void }) {
  const list = useAsync(() => feesWithRiders(orgId, branchId), [orgId, branchId]);
  const [handing, setHanding] = useState<RiderGroup | null>(null);
  const groups = byRider(list.data?.fees ?? []);
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  if (!groups.length) return null;
  return (
    <section className="section" aria-labelledby="cash-riders">
      <h2 id="cash-riders">{cb.ridersTitle(money(list.data?.totalMinor ?? 0))}</h2>
      <p className="muted">{cb.ridersHint}</p>
      <TableWrap label={cb.ridersLabel}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{cb.colRider}</th>
              <th scope="col">{cb.colFees}</th>
              <th scope="col" className="num">
                {cb.colAmount}
              </th>
              <th scope="col">
                <span className="sr-only">{cb.colActions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.key}>
                <td>{g.name}</td>
                <td className="small">{g.fees.map((f) => f.memberName).join(', ')}</td>
                <td className="num">{money(g.totalMinor)}</td>
                <td className="cell-actions">
                  {mayManage && (
                    <button type="button" className="btn btn-outlined" onClick={() => setHanding(g)} aria-label={cb.handInLabel(g.name)}>
                      {cb.handIn}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {handing && (
        <HandInDialog
          orgId={orgId}
          branchId={branchId}
          group={handing}
          onClose={() => setHanding(null)}
          onDone={(note) => {
            list.reload();
            onDone(note);
          }}
        />
      )}
    </section>
  );
}

// ------------------------------------------------------------------ the day's entries

function EntryTable({
  orgId,
  entries,
  showBook,
  onCorrect,
  onAddFile,
}: {
  orgId: string;
  entries: Entry[];
  showBook: boolean;
  onCorrect: ((e: Entry) => void) | null;
  onAddFile: ((e: Entry) => void) | null;
}) {
  const opening = useAction();
  const filesShown = (e: Entry) => (e.fileCount === 1 && e.hasReceipt ? cb.receipt : cb.files(e.fileCount));
  // A spend's files: its first receipt (`cash-receipt`) and those added later, opened one after another.
  const openFiles = (e: Entry) =>
    void opening.run(async () => {
      const files = e.fileCount > (e.hasReceipt ? 1 : 0) ? await spendFiles(orgId, e.entryId) : [];
      const items = files.length
        ? files.map((f, i) => ({
            key: `cash:${e.entryId}:${f.fileId ?? 'receipt'}`,
            name: `${f.fileName} (${i + 1}/${files.length})`,
            load: () => (f.fileId ? fetchSpendFile(orgId, e.entryId, f.fileId) : fetchReceipt(orgId, e.entryId)),
          }))
        : [{ key: `receipt:${e.entryId}`, name: `${cb.receipt} ${e.number}`, load: () => fetchReceipt(orgId, e.entryId) }];
      await viewFiles(items);
    });
  return (
    <>
      {opening.error && <FormError error={opening.error} />}
      <TableWrap label={cb.entriesLabel}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{cb.colNumber}</th>
              {showBook && <th scope="col">{cb.colBook}</th>}
              <th scope="col">{cb.colKind}</th>
              <th scope="col">{cb.colNote}</th>
              <th scope="col" className="num">
                {cb.colIn}
              </th>
              <th scope="col" className="num">
                {cb.colOut}
              </th>
              <th scope="col" className="num">
                {cb.colBalance}
              </th>
              <th scope="col">{cb.colBy}</th>
              <th scope="col">
                <span className="sr-only">{cb.colActions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.entryId}>
                <td>{e.number}</td>
                {showBook && <td>{cb.books[e.book]}</td>}
                <td>{cb.kind[e.kind]}</td>
                <td className="small">{details(e)}</td>
                <td className="num">{e.direction === 'IN' ? money(e.amountMinor) : ''}</td>
                <td className="num">{e.direction === 'OUT' ? money(e.amountMinor) : ''}</td>
                <td className="num">{money(e.balanceAfterMinor)}</td>
                <td className="small">{e.by}</td>
                <td className="cell-actions">
                  {e.fileCount > 0 && (
                    <button type="button" className="btn btn-text" onClick={() => openFiles(e)} aria-label={cb.openFiles(filesShown(e), e.number)}>
                      {filesShown(e)}
                    </button>
                  )}
                  {onAddFile && e.kind === 'SPEND' && e.fileCount < MAX_SPEND_FILES && (
                    <button type="button" className="btn btn-text" onClick={() => onAddFile(e)} aria-label={cb.addFileLabel(e.number)}>
                      {cb.addFile}
                    </button>
                  )}
                  {onCorrect && (
                    <button type="button" className="btn btn-text" onClick={() => onCorrect(e)} aria-label={cb.correctLabel(e.number)}>
                      {cb.correct}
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

/** The entries as a spreadsheet: one row each, amounts in rupees. */
function entriesSheet(branchName: string, day: string, entries: Entry[]) {
  const c = cb.exportCols;
  return {
    baseName: exportName('cash', branchName, day),
    sheet: {
      name: cb.sheetDay,
      rows: [
        [c.day, c.number, c.book, c.kind, c.note, c.in, c.out, c.balance, c.by],
        ...entries.map((e) => [
          e.day,
          e.number,
          cb.books[e.book],
          cb.kind[e.kind],
          details(e),
          e.direction === 'IN' ? inRupees(e.amountMinor) : '',
          e.direction === 'OUT' ? inRupees(e.amountMinor) : '',
          inRupees(e.balanceAfterMinor),
          e.by,
        ]),
      ],
    },
  };
}

type Dialogs =
  | { kind: 'record'; direction: Direction }
  | { kind: 'correct'; entry: Entry }
  | { kind: 'addFile'; entry: Entry }
  | { kind: 'topUp' }
  | { kind: 'sendPetty' }
  | { kind: 'spend' }
  | { kind: 'handOver' }
  | { kind: 'close' }
  | null;

/**
 * Moves between days, up to the open day: once today is closed, new entries go to tomorrow, and staff must be able to
 * see them (and correct a mistake) that same evening.
 */
function DayPicker({ day, today, openDay, onChange }: { day: string; today: string; openDay: string; onChange: (d: string) => void }) {
  const last = openDay > today ? openDay : today;
  return (
    <div className="toolbar">
      <button type="button" className="btn btn-text" onClick={() => onChange(addDays(day, -1))}>
        <Icon name="chevronLeft" /> {cb.prevDay}
      </button>
      <TextField label={cb.dayLabel} type="date" value={day} onChange={(v) => isDay(v) && v <= last && onChange(v)} />
      <button type="button" className="btn btn-text" disabled={day >= last} onClick={() => onChange(addDays(day, 1))}>
        {cb.nextDay} <Icon name="chevronRight" />
      </button>
      {day !== today && (
        <button type="button" className="btn btn-text" onClick={() => onChange(today)}>
          {cb.today}
        </button>
      )}
    </div>
  );
}

function DaySummary({ data, book }: { data: DayBook; book: 'DRAWER' | 'PETTY' }) {
  const f = data.figures;
  const open = f.open ? (book === 'DRAWER' ? f.open.drawerMinor : f.open.pettyMinor) : null;
  const inMinor = book === 'DRAWER' ? f.drawerInMinor : f.pettyInMinor;
  const outMinor = book === 'DRAWER' ? f.drawerOutMinor : f.pettyOutMinor;
  return (
    <div className="stats">
      <Stat label={cb.dayOpened} value={open === null ? cb.none : money(open)} />
      <Stat label={cb.dayIn} value={money(inMinor)} />
      <Stat label={cb.dayOut} value={money(outMinor)} />
      <Stat label={cb.dayClose} value={open === null ? cb.none : money(open + inMinor - outMinor)} />
    </div>
  );
}

function BranchCash({ orgId, branchId, branchName }: { orgId: string; branchId: string; branchName: string }) {
  const { claims } = useAuth();
  const { moduleState } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'day';
  const askedDay = params.get('day');
  const [day, setDay] = useState<string | null>(isDay(askedDay) ? askedDay : null);
  const data = useAsync(() => dayBook(orgId, branchId, day ?? undefined), [orgId, branchId, day]);
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [done, setDone] = useState<string | null>(null);
  const idBase = useId();
  const mayManage = can(claims, 'cash.manage', orgId, branchId);
  const receives = can(claims, 'cash.manage', orgId) && branchScope(claims, orgId) === 'ALL';
  const [round, setRound] = useState(0);
  const after = (note: string) => {
    setDone(note);
    setRound((r) => r + 1);
    data.reload();
  };
  const pick = (v: Tab) =>
    setParams(
      (p) => {
        if (v === 'day') p.delete('tab');
        else p.set('tab', v);
        return p;
      },
      { replace: true },
    );
  const d = data.data;
  const shownDay = d?.day ?? day ?? '';
  const closedDay = !!d?.book.closedThrough && shownDay <= d.book.closedThrough;
  return (
    <>
      {d && (
        <div className="stats">
          <Stat label={cb.drawer} value={money(d.book.drawerMinor)} note={cb.drawerNote} />
          <Stat label={cb.petty} value={money(d.book.pettyMinor)} note={cb.pettyNote} />
          <Stat label={cb.inTransit} value={money(d.book.inTransitMinor)} note={cb.inTransitNote} tone={d.book.inTransitMinor ? 'warn' : undefined} />
          <Stat label={cb.lastClosed} value={d.book.closedThrough ? dayWords(d.book.closedThrough) : cb.notClosedYet} />
        </div>
      )}
      {d?.held.toHandOver && (
        <Notice tone="warn">
          <strong>{cb.toHandOver}:</strong> {d.held.overDays && d.held.days !== null ? cb.heldTooLong(d.held.days, d.limits.holdDays) : cb.heldTooMuch(money(d.limits.holdLimitMinor))}
        </Notice>
      )}
      {d && d.openDay !== d.today && (
        <Notice tone="warn">
          {cb.openDayNote(dayWords(d.openDay))}{' '}
          {shownDay !== d.openDay && (
            <button type="button" className="btn btn-text" onClick={() => setDay(d.openDay)}>
              {cb.showOpenDay(dayWords(d.openDay))}
            </button>
          )}
        </Notice>
      )}
      {done && <Notice tone="ok">{done}</Notice>}
      <Tabs idBase={idBase} label={cb.tabsLabel} value={tab} onChange={pick} tabs={TABS.map((v) => ({ value: v, label: cb.tabs[v] }))} />
      <TabPanel idBase={idBase} value={tab}>
        {tab === 'handovers' ? (
          <HandoversTab key={round} orgId={orgId} branchId={branchId} receives={receives} mayManage={mayManage} onDone={after} />
        ) : tab === 'closes' ? (
          <ClosesTab key={round} orgId={orgId} branchId={branchId} />
        ) : data.loading && !d ? (
          <SkeletonRows />
        ) : data.error && !d ? (
          <ErrorState message={data.error} onRetry={data.reload} />
        ) : d ? (
          <>
            <DayPicker day={d.day} today={d.today} openDay={d.openDay} onChange={setDay} />
            {tab === 'day' ? (
              <>
                {mayManage && (
                  <div className="toolbar">
                    <button type="button" className="btn btn-outlined" onClick={() => setDialog({ kind: 'record', direction: 'IN' })}>
                      <Icon name="plus" /> {cb.cashIn}
                    </button>
                    <button type="button" className="btn btn-outlined" onClick={() => setDialog({ kind: 'record', direction: 'OUT' })}>
                      {cb.cashOut}
                    </button>
                    <button type="button" className="btn btn-outlined" onClick={() => setDialog({ kind: 'handOver' })}>
                      <Icon name="wallet" /> {cb.handOver}
                    </button>
                    {!closedDay && shownDay <= d.today && (
                      <button type="button" className="btn btn-filled" onClick={() => setDialog({ kind: 'close' })}>
                        <Icon name="check" /> {cb.closeDay}
                      </button>
                    )}
                  </div>
                )}
                <DaySummary data={d} book="DRAWER" />
                {inUse(moduleState('deliveries')) && <RiderFees key={round} orgId={orgId} branchId={branchId} mayManage={mayManage} onDone={after} />}
                {d.close && <Notice tone={d.close.differenceMinor ? 'warn' : 'ok'}>{cb.dayClosedBy(d.close.by, money(d.close.countedMinor), cb.diffText(d.close.differenceMinor, money))}</Notice>}
                {closedDay && <p className="muted">{cb.closedDayNote}</p>}
                <EntriesSection
                  orgId={orgId}
                  branchName={branchName}
                  data={d}
                  entries={d.entries}
                  showBook
                  onCorrect={mayManage ? (entry) => setDialog({ kind: 'correct', entry }) : null}
                  onAddFile={mayManage ? (entry) => setDialog({ kind: 'addFile', entry }) : null}
                />
              </>
            ) : (
              <>
                <p className="muted">{cb.pettyIntro}</p>
                {(mayManage || receives) && (
                  <div className="toolbar">
                    {mayManage && (
                      <>
                        <button type="button" className="btn btn-outlined" onClick={() => setDialog({ kind: 'topUp' })}>
                          <Icon name="plus" /> {cb.topUp}
                        </button>
                        <button type="button" className="btn btn-filled" onClick={() => setDialog({ kind: 'spend' })}>
                          {cb.spend}
                        </button>
                      </>
                    )}
                    {receives && (
                      <button type="button" className="btn btn-outlined" onClick={() => setDialog({ kind: 'sendPetty' })}>
                        <Icon name="wallet" /> {cb.sendPetty}
                      </button>
                    )}
                  </div>
                )}
                <WaitingTopups key={round} orgId={orgId} branchId={branchId} mayManage={mayManage} receives={receives} onDone={after} />
                <DaySummary data={d} book="PETTY" />
                <EntriesSection
                  orgId={orgId}
                  branchName={branchName}
                  data={d}
                  entries={d.entries.filter((e) => e.book === 'PETTY')}
                  showBook={false}
                  onCorrect={mayManage ? (entry) => setDialog({ kind: 'correct', entry }) : null}
                  onAddFile={mayManage ? (entry) => setDialog({ kind: 'addFile', entry }) : null}
                />
              </>
            )}
          </>
        ) : null}
      </TabPanel>
      {dialog?.kind === 'record' && <RecordDialog orgId={orgId} branchId={branchId} direction={dialog.direction} onClose={() => setDialog(null)} onDone={after} />}
      {dialog?.kind === 'correct' && <CorrectDialog orgId={orgId} entry={dialog.entry} onClose={() => setDialog(null)} onDone={after} />}
      {dialog?.kind === 'topUp' && <TopUpDialog orgId={orgId} branchId={branchId} over={!!d?.held.toHandOver} onClose={() => setDialog(null)} onDone={after} />}
      {dialog?.kind === 'sendPetty' && <SendPettyDialog orgId={orgId} branchId={branchId} branchName={branchName} onClose={() => setDialog(null)} onDone={after} />}
      {dialog?.kind === 'addFile' && <AddFileDialog orgId={orgId} entry={dialog.entry} onClose={() => setDialog(null)} onDone={after} />}
      {dialog?.kind === 'spend' && <SpendDialog orgId={orgId} branchId={branchId} onClose={() => setDialog(null)} onDone={after} />}
      {dialog?.kind === 'handOver' && d && <HandOverDialog orgId={orgId} branchId={branchId} drawerMinor={d.book.drawerMinor} onClose={() => setDialog(null)} onDone={after} />}
      {dialog?.kind === 'close' && d && <CloseDialog orgId={orgId} branchId={branchId} day={d.day} expectedMinor={d.book.drawerMinor} onClose={() => setDialog(null)} onDone={after} />}
    </>
  );
}

function EntriesSection({
  orgId,
  branchName,
  data,
  entries,
  showBook,
  onCorrect,
  onAddFile,
}: {
  orgId: string;
  branchName: string;
  data: DayBook;
  entries: Entry[];
  showBook: boolean;
  onCorrect: ((e: Entry) => void) | null;
  onAddFile: ((e: Entry) => void) | null;
}) {
  return (
    <section className="section" aria-label={cb.entriesLabel}>
      <div className="page-header-row">
        <h2>{`${cb.entriesLabel}: ${dayWords(data.day)}`}</h2>
        {entries.length > 0 && <ExportMenu what={cb.exportWhat} build={() => entriesSheet(branchName, data.day, entries)} />}
      </div>
      {entries.length ? (
        <EntryTable orgId={orgId} entries={entries} showBook={showBook} onCorrect={onCorrect} onAddFile={onAddFile} />
      ) : (
        <EmptyState icon="wallet" title={cb.noEntries} message={cb.noEntriesHint} />
      )}
    </section>
  );
}

// ------------------------------------------------------------------ petty cash from head office

/**
 * Petty cash head office sent the branch and nobody has confirmed yet: those who keep the branch's cash confirm it
 * arrived or say it didn't (never the person who sent it; the server checks); head office may cancel it.
 */
function WaitingTopups({ orgId, branchId, mayManage, receives, onDone }: { orgId: string; branchId: string; mayManage: boolean; receives: boolean; onDone: (note: string) => void }) {
  const { user, claims } = useAuth();
  // Confirmed by someone who works at the branch: Cash at branch for all branches is head office's, who send it.
  const atBranch = mayManage && branchScope(claims, orgId) !== 'ALL';
  const data = useAsync(() => listTopups(orgId, branchId), [orgId, branchId]);
  const [deciding, setDeciding] = useState<{ topup: Topup; decision: 'DECLINE' | 'CANCEL' } | null>(null);
  const act = useAction();
  const waiting = (data.data ?? []).filter((t) => t.status === 'SENT');
  const done = (note: string) => {
    data.reload();
    onDone(note);
  };
  if (data.error) return <ErrorState message={data.error} onRetry={data.reload} />;
  if (!waiting.length) return null;
  return (
    <section className="section" aria-labelledby={`waiting-${branchId}`}>
      <h2 id={`waiting-${branchId}`}>{cb.waitingTopups}</h2>
      {act.error && <FormError error={act.error} />}
      <TableWrap label={cb.waitingTopups}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{cb.colNumber}</th>
              <th scope="col" className="num">
                {cb.amount}
              </th>
              <th scope="col">{cb.colSentBy}</th>
              <th scope="col">{cb.colNote}</th>
              <th scope="col">{cb.colStatus}</th>
              <th scope="col">
                <span className="sr-only">{cb.colActions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {waiting.map((t) => {
              const mine = t.givenBy.uid === user?.uid;
              return (
                <tr key={t.topupId}>
                  <td>{t.number}</td>
                  <td className="num">{money(t.amountMinor)}</td>
                  <td className="small">{t.givenBy.name}</td>
                  <td className="small">{t.note}</td>
                  <td>
                    <TopupBadge status={t.status} />
                  </td>
                  <td className="cell-actions">
                    {atBranch && !mine && (
                      <>
                        <button
                          type="button"
                          className="btn btn-text"
                          disabled={act.busy}
                          onClick={() =>
                            void act.run(async () => {
                              await decideTopup(orgId, t.topupId, 'RECEIVE');
                              done(cb.topupConfirmed);
                            })
                          }
                          aria-label={cb.confirmTopupLabel(t.number)}
                        >
                          {cb.confirmTopup}
                        </button>
                        <button type="button" className="btn btn-text" onClick={() => setDeciding({ topup: t, decision: 'DECLINE' })} aria-label={cb.declineTopupLabel(t.number)}>
                          {cb.declineTopup}
                        </button>
                      </>
                    )}
                    {receives && (
                      <button type="button" className="btn btn-text" onClick={() => setDeciding({ topup: t, decision: 'CANCEL' })} aria-label={cb.cancelTopupLabel(t.number)}>
                        {cb.cancelTopup}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
      {deciding && (
        <ConfirmWithReason
          title={deciding.decision === 'DECLINE' ? cb.declineTopupTitle(deciding.topup.number) : cb.cancelTopupTitle(deciding.topup.number)}
          body={`${money(deciding.topup.amountMinor)} · ${deciding.topup.givenBy.name}`}
          confirmLabel={deciding.decision === 'DECLINE' ? cb.declineTopup : cb.cancelTopup}
          onConfirm={async (reason) => {
            await decideTopup(orgId, deciding.topup.topupId, deciding.decision, reason);
            setDeciding(null);
            done(deciding.decision === 'DECLINE' ? cb.topupDeclined : cb.topupCancelled);
          }}
          onClose={() => setDeciding(null)}
        />
      )}
    </section>
  );
}

// ------------------------------------------------------------------ handovers

function HandoverTable({ rows, actions, showBranch }: { rows: Handover[]; actions: (h: Handover) => ReactNode; showBranch: boolean }) {
  return (
    <TableWrap label={cb.tabs.handovers}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{cb.colHandover}</th>
            {showBranch && <th scope="col">{cb.colBranch}</th>}
            <th scope="col">{cb.colDay}</th>
            <th scope="col" className="num">
              {cb.colAmount}
            </th>
            <th scope="col">{cb.colFrom}</th>
            <th scope="col">{cb.colTo}</th>
            <th scope="col">{cb.colStatus}</th>
            <th scope="col">{cb.colCounted}</th>
            <th scope="col">
              <span className="sr-only">{cb.colActions}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((h) => (
            <tr key={h.handoverId}>
              <td className="nowrap">{h.number}</td>
              {showBranch && <td>{h.branchName}</td>}
              <td className="nowrap">{dayWords(h.day)}</td>
              <td className="num">{money(h.amountMinor)}</td>
              <td>{h.from.name}</td>
              <td>{h.to.name}</td>
              <td>
                <HandoverBadge status={h.status} />
              </td>
              <td className="small">
                {h.countedMinor === null ? cb.none : h.differenceMinor ? `${money(h.countedMinor)} (${cb.flagged(h.differenceMinor, money)})` : cb.asHanded}
                {h.decisionNote && <div className="muted">{h.decisionNote}</div>}
              </td>
              <td className="cell-actions">{actions(h)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function HandoversTab({ orgId, branchId, receives, mayManage, onDone }: { orgId: string; branchId: string; receives: boolean; mayManage: boolean; onDone: (note: string) => void }) {
  const mine = useAsync(() => (receives ? listHandovers(orgId, null) : Promise.resolve([])), [orgId, receives]);
  const here = useAsync(() => listHandovers(orgId, branchId), [orgId, branchId]);
  const [receiving, setReceiving] = useState<Handover | null>(null);
  const [backing, setBacking] = useState<{ h: Handover; how: 'RETURN' | 'WITHDRAW' } | null>(null);
  const reload = (note: string) => {
    mine.reload();
    here.reload();
    onDone(note);
  };
  const waiting = mine.data ?? [];
  return (
    <>
      {receives && (
        <section className="section" aria-labelledby="cash-waiting">
          <h2 id="cash-waiting">{cb.waitingForYou}</h2>
          <p className="muted">{cb.waitingForYouHint}</p>
          {mine.loading && !mine.data ? (
            <SkeletonRows rows={2} />
          ) : mine.error && !mine.data ? (
            <ErrorState message={mine.error} onRetry={mine.reload} />
          ) : !waiting.length ? (
            <p className="muted">{cb.noneWaiting}</p>
          ) : (
            <HandoverTable
              rows={waiting}
              showBranch
              actions={(h) => (
                <>
                  <button type="button" className="btn btn-filled" onClick={() => setReceiving(h)}>
                    {cb.receive}
                  </button>
                  <button type="button" className="btn btn-text" onClick={() => setBacking({ h, how: 'RETURN' })}>
                    {cb.sendBack}
                  </button>
                </>
              )}
            />
          )}
        </section>
      )}
      <section className="section" aria-labelledby="cash-branch-handovers">
        <h2 id="cash-branch-handovers">{cb.branchHandovers}</h2>
        {here.loading && !here.data ? (
          <SkeletonRows />
        ) : here.error && !here.data ? (
          <ErrorState message={here.error} onRetry={here.reload} />
        ) : !here.data?.length ? (
          <EmptyState icon="wallet" title={cb.noHandovers} message={cb.noHandoversHint} />
        ) : (
          <HandoverTable
            rows={here.data}
            showBranch={false}
            actions={(h) =>
              mayManage && h.status === 'SUBMITTED' ? (
                <button type="button" className="btn btn-text" onClick={() => setBacking({ h, how: 'WITHDRAW' })}>
                  {cb.takeBack}
                </button>
              ) : null
            }
          />
        )}
      </section>
      {receiving && <ReceiveDialog orgId={orgId} handover={receiving} onClose={() => setReceiving(null)} onDone={reload} />}
      {backing && (
        <ConfirmWithReason
          title={backing.how === 'RETURN' ? cb.sendBackTitle(backing.h.number) : cb.takeBackTitle(backing.h.number)}
          body={backing.how === 'RETURN' ? cb.sendBackBody : cb.takeBackBody}
          confirmLabel={backing.how === 'RETURN' ? cb.sendBack : cb.takeBack}
          onClose={() => setBacking(null)}
          onConfirm={async (reason) => {
            if (backing.how === 'RETURN') await returnHandover(orgId, backing.h.handoverId, reason);
            else await withdrawHandover(orgId, backing.h.handoverId, reason);
            setBacking(null);
            reload(backing.how === 'RETURN' ? cb.handoverStatus.RETURNED : cb.handoverStatus.WITHDRAWN);
          }}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------ closes

function ClosesTab({ orgId, branchId }: { orgId: string; branchId: string }) {
  const list = useAsync(() => listCloses(orgId, branchId), [orgId, branchId]);
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  const rows = list.data ?? [];
  if (!rows.length) return <EmptyState icon="check" title={cb.noCloses} message={cb.noClosesHint} />;
  return (
    <TableWrap label={cb.closesLabel}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{cb.colDay}</th>
            <th scope="col" className="num">
              {cb.colExpected}
            </th>
            <th scope="col" className="num">
              {cb.colCounted}
            </th>
            <th scope="col" className="num">
              {cb.colDifference}
            </th>
            <th scope="col" className="num">
              {cb.colPetty}
            </th>
            <th scope="col">{cb.colNotes}</th>
            <th scope="col">{cb.colClosedBy}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.day}>
              <td className="nowrap">{dayWords(c.day)}</td>
              <td className="num">{money(c.expectedMinor)}</td>
              <td className="num">{money(c.countedMinor)}</td>
              <td className="num">{c.differenceMinor ? cb.flagged(c.differenceMinor, money) : cb.none}</td>
              <td className="num">{money(c.pettyMinor)}</td>
              <td className="small">
                {c.denominations ? cb.denominationsText(c.denominations) : cb.none}
                {c.note && <div className="muted">{c.note}</div>}
              </td>
              <td className="small">{c.by}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

// ------------------------------------------------------------------ the page

export function CashBookPage() {
  const { org, myBranches, branch, setBranchId } = useWorkspace();
  const [params] = useSearchParams();
  const askedBranch = params.get('branch');
  // A link names the branch (a notice about a close): work there, if the person works there. Once per link, so
  // choosing another branch in the top bar afterwards isn't undone.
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
        <PageTitle>{cb.nav}</PageTitle>
        <p className="muted">{cb.intro}</p>
      </header>
      {/* Under "All branches" (D181): the cash at every branch; the day book itself is kept at one. */}
      <BranchOrAll>
        {(branchId) =>
          branchId ? (
            <BranchCash key={branchId} orgId={org.id} branchId={branchId} branchName={myBranches.find((b) => b.id === branchId)?.name ?? ''} />
          ) : (
            <>
              <EveryBranch orgId={org.id} />
              <p className="muted small">{cb.dayBookOneBranch}</p>
            </>
          )
        }
      </BranchOrAll>
    </>
  );
}
