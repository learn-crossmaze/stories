// Operations → Stock (docs/STOCK.md): a branch's stock of items and every move of it, receiving, using, writing off,
// sending to another branch, counting, low levels, and the organization's list of items. Notices about low stock
// link here with `?branch=`. Server: functions/src/stock.
import { useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { ratesToOffer, startRate } from '../../data/control';
import {
  adjustStock,
  cancelTransfer,
  ITEM_CATEGORIES,
  type ItemCategory,
  type ItemInput,
  type Level,
  type Line,
  listCounts,
  listItems,
  listTransfers,
  MOVE_KINDS,
  type MoveKind,
  receiveStock,
  receiveTransfer,
  recordCount,
  saveItem,
  sendTransfer,
  setLowLevel,
  type StockItem,
  stockLevels,
  stockMoves,
} from '../../data/stock';
import { confirmAsk } from '../../shared/askHost';
import { money, toMinor, when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { sk } from '../../strings/stock';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice, TabPanel, Tabs } from '../components/kit';
import { useControl } from '../useControl';
import { useWorkspace } from '../Workspace';

const TABS = ['levels', 'moves', 'transfers', 'counts', 'items'] as const;
type Tab = (typeof TABS)[number];
const whole = (s: string) => /^\d{1,6}$/.test(s.trim());
/** Rupees with at most two places of paise: 45, 45.5, 45.50. */
const rupeesOk = (s: string) => {
  const [rupees, paise, ...rest] = s.trim().split('.');
  return !rest.length && /^\d{1,6}$/.test(rupees) && (paise === undefined || /^\d{1,2}$/.test(paise));
};

/** Lines of items and how many, for receiving and transfers. */
function LinesField({
  items,
  lines,
  onChange,
  touched,
}: {
  items: { id: string; label: string }[];
  lines: { itemId: string; qty: string }[];
  onChange: (l: { itemId: string; qty: string }[]) => void;
  touched: boolean;
}) {
  const set = (i: number, patch: Partial<{ itemId: string; qty: string }>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <fieldset className="choices span-2">
      <legend>{sk.colItem}</legend>
      {lines.map((l, i) => (
        <div key={i} className="form-grid-3">
          <SelectField
            name={`lines.${i}.itemId`}
            label={sk.lineN(i + 1)}
            value={l.itemId}
            onChange={(itemId) => set(i, { itemId })}
            options={[{ value: '', label: sk.pickItem }, ...items.filter((it) => it.id === l.itemId || !lines.some((x) => x.itemId === it.id)).map((it) => ({ value: it.id, label: it.label }))]}
            error={touched && !l.itemId ? sk.pickItemError : undefined}
          />
          <TextField
            name={`lines.${i}.qty`}
            type="number"
            label={sk.qty}
            value={l.qty}
            onChange={(qty) => set(i, { qty })}
            error={touched && (!whole(l.qty) || Number(l.qty) < 1) ? sk.qtyError : undefined}
          />
          {lines.length > 1 && (
            <button type="button" className="btn btn-text" onClick={() => onChange(lines.filter((_, j) => j !== i))} aria-label={sk.removeLine(i + 1)}>
              {sk.removeLine(i + 1)}
            </button>
          )}
        </div>
      ))}
      {lines.length < items.length && (
        <button type="button" className="btn btn-text" onClick={() => onChange([...lines, { itemId: '', qty: '1' }])}>
          {sk.addLine}
        </button>
      )}
    </fieldset>
  );
}

const linesValid = (lines: { itemId: string; qty: string }[]) => lines.every((l) => l.itemId && whole(l.qty) && Number(l.qty) >= 1);
const toLines = (lines: { itemId: string; qty: string }[]): Line[] => lines.map((l) => ({ itemId: l.itemId, qty: Number(l.qty) }));
const itemOptions = (levels: Level[]) => levels.map((l) => ({ id: l.itemId, label: `${l.name} (${l.sku})` }));

function ReceiveDialog({ orgId, branchId, levels, onClose, onDone }: { orgId: string; branchId: string; levels: Level[]; onClose: () => void; onDone: () => void }) {
  const [lines, setLines] = useState([{ itemId: '', qty: '1' }]);
  const [note, setNote] = useState('');
  const [po, setPo] = useState('');
  const [touched, setTouched] = useState(false);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!linesValid(lines)) return;
    await receiveStock(orgId, branchId, toLines(lines), note.trim(), po.trim() || undefined);
    onDone();
    onClose();
  });
  return (
    <Dialog title={sk.receiveTitle} subtitle={sk.receiveIntro} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <LinesField items={itemOptions(levels)} lines={lines} onChange={setLines} touched={touched} />
        <TextField name="note" label={sk.note} value={note} onChange={setNote} />
        <TextField name="purchaseOrderId" label={sk.poId} hint={sk.poIdHint} value={po} onChange={setPo} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={sk.receive} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function AdjustDialog({
  orgId,
  branchId,
  level,
  kind,
  mayWriteOff,
  onClose,
  onDone,
}: {
  orgId: string;
  branchId: string;
  level: Level;
  kind: 'USED' | 'WRITTEN_OFF';
  mayWriteOff: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [qty, setQty] = useState('1');
  const [note, setNote] = useState('');
  const [short, setShort] = useState('');
  const [touched, setTouched] = useState(false);
  const n = Number(qty);
  const over = whole(qty) && n > level.available;
  const writeOff = kind === 'WRITTEN_OFF';
  const errors = {
    qty: whole(qty) && n >= 1 ? undefined : sk.qtyError,
    note: writeOff && note.trim().length < 3 ? sk.reasonError : undefined,
    short: over && mayWriteOff && short.trim().length > 0 && short.trim().length < 3 ? sk.reasonError : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await adjustStock(orgId, branchId, {
      itemId: level.itemId,
      kind,
      qty: n,
      note: writeOff ? '' : note.trim(),
      ...(writeOff ? { reason: note.trim() } : {}),
      ...(over && short.trim() ? { shortReason: short.trim() } : {}),
    });
    onDone();
    onClose();
  });
  return (
    <Dialog title={writeOff ? sk.writeOffTitle(level.name) : sk.useTitle(level.name)} subtitle={writeOff ? sk.writeOffIntro : sk.useIntro} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="qty" type="number" label={sk.qty} value={qty} onChange={setQty} error={touched ? errors.qty : undefined} />
        <TextField name={writeOff ? 'reason' : 'note'} label={writeOff ? sk.reason : sk.note} value={note} onChange={setNote} error={touched ? errors.note : undefined} />
        {over && mayWriteOff && (
          <TextField name="shortReason" label={sk.shortReason} hint={sk.shortReasonHint(level.available)} value={short} onChange={setShort} error={touched ? errors.short : undefined} />
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={writeOff ? sk.writeOff : sk.use} onCancel={onClose} danger={writeOff} />
      </Form>
    </Dialog>
  );
}

function LowDialog({ orgId, branchId, level, onClose, onDone }: { orgId: string; branchId: string; level: Level; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState(level.branchLevel === null ? '' : String(level.branchLevel));
  const valid = value.trim() === '' || whole(value);
  const { busy, error, issues, submit } = useSubmit(async () => {
    if (!valid) return;
    await setLowLevel(orgId, branchId, level.itemId, value.trim() === '' ? null : Number(value));
    onDone();
    onClose();
  });
  return (
    <Dialog title={sk.lowTitle(level.name)} subtitle={sk.lowIntro} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="lowLevel" type="number" label={sk.lowLevel} hint={sk.lowLevelHint(level.lowLevel)} value={value} onChange={setValue} error={valid ? undefined : sk.lowLevelError} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={sk.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function TransferDialog({
  orgId,
  branchId,
  levels,
  mayWriteOff,
  onClose,
  onDone,
}: {
  orgId: string;
  branchId: string;
  levels: Level[];
  mayWriteOff: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { branches } = useWorkspace();
  const targets = branches.filter((b) => b.id !== branchId && b.status === 'ACTIVE');
  const [to, setTo] = useState('');
  const [lines, setLines] = useState([{ itemId: '', qty: '1' }]);
  const [note, setNote] = useState('');
  const [short, setShort] = useState('');
  const [touched, setTouched] = useState(false);
  const over = lines.some((l) => whole(l.qty) && Number(l.qty) > (levels.find((x) => x.itemId === l.itemId)?.available ?? 0));
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!to || !linesValid(lines)) return;
    await sendTransfer(orgId, branchId, to, toLines(lines), note.trim(), over && short.trim() ? short.trim() : undefined);
    onDone();
    onClose();
  });
  return (
    <Dialog title={sk.transferTitle} subtitle={sk.transferIntro} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <SelectField
          name="toBranchId"
          label={sk.toBranch}
          value={to}
          onChange={setTo}
          options={[{ value: '', label: sk.toBranch }, ...targets.map((b) => ({ value: b.id, label: b.name }))]}
          error={touched && !to ? sk.toBranchError : undefined}
        />
        <TextField name="note" label={sk.note} value={note} onChange={setNote} />
        <LinesField items={itemOptions(levels)} lines={lines} onChange={setLines} touched={touched} />
        {over && mayWriteOff && <TextField name="shortReason" label={sk.shortReason} hint={sk.shortReasonHint(0)} value={short} onChange={setShort} />}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={sk.transfer} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function CountDialog({ orgId, branchId, levels, onClose, onDone }: { orgId: string; branchId: string; levels: Level[]; onClose: () => void; onDone: (differences: number) => void }) {
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const entered = levels.filter((l) => (counted[l.itemId] ?? '').trim() !== '');
  const differs = entered.some((l) => Number(counted[l.itemId]) !== l.onHand);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setProblem(null);
    if (!entered.length) return setProblem(sk.countNone);
    if (entered.some((l) => !whole(counted[l.itemId]))) return setProblem(sk.qtyError);
    if (differs && reason.trim().length < 3) return setProblem(sk.reasonError);
    const r = await recordCount(
      orgId,
      branchId,
      entered.map((l) => ({ itemId: l.itemId, counted: Number(counted[l.itemId]) })),
      differs ? reason.trim() : '',
    );
    onDone(r.differences);
    onClose();
  });
  return (
    <Dialog title={sk.countTitle} subtitle={sk.countIntro} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        {levels.map((l) => (
          <TextField
            key={l.itemId}
            type="number"
            label={sk.counted(l.name)}
            hint={sk.expected(l.onHand)}
            value={counted[l.itemId] ?? ''}
            onChange={(v) => setCounted((c) => ({ ...c, [l.itemId]: v }))}
          />
        ))}
        <div className="span-2">
          <TextArea name="reason" label={sk.countReason} hint={sk.countReasonHint} value={reason} onChange={setReason} rows={2} />
        </div>
        <FormError error={problem ?? error} />
        <DialogActions busy={busy} submitLabel={sk.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

type LevelDialog = { kind: 'receive' | 'transfer' | 'count' } | { kind: 'use' | 'writeOff' | 'low'; level: Level } | null;

function LevelsTab({ orgId, branchId, onDone }: { orgId: string; branchId: string; onDone: (text: string) => void }) {
  const { claims } = useAuth();
  const levels = useAsync(() => stockLevels(orgId, branchId), [orgId, branchId]);
  const [dialog, setDialog] = useState<LevelDialog>(null);
  const mayManage = can(claims, 'stock.manage', orgId, branchId);
  const mayWriteOff = can(claims, 'stock.writeOff', orgId, branchId);
  const done = (text: string) => {
    levels.reload();
    onDone(text);
  };
  if (levels.loading && !levels.data) return <SkeletonRows />;
  if (levels.error && !levels.data) return <ErrorState message={levels.error} onRetry={levels.reload} />;
  const list = levels.data ?? [];
  const low = list.filter((l) => l.low).length;
  return (
    <>
      {mayManage && list.length > 0 && (
        <p className="row">
          <button type="button" className="btn btn-filled" onClick={() => setDialog({ kind: 'receive' })}>
            {sk.receive}
          </button>
          <button type="button" className="btn btn-outlined" onClick={() => setDialog({ kind: 'count' })}>
            {sk.count}
          </button>
          <button type="button" className="btn btn-outlined" onClick={() => setDialog({ kind: 'transfer' })}>
            {sk.transfer}
          </button>
        </p>
      )}
      {low > 0 && <Notice tone="warn">{sk.lowNote(low)}</Notice>}
      {!list.length ? (
        <EmptyState icon="parcel" title={sk.noItems} message={sk.noItemsHint} />
      ) : (
        <TableWrap label={sk.levelsLabel}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{sk.colItem}</th>
                <th scope="col" className="num">
                  {sk.colOnHand}
                </th>
                <th scope="col" className="num" title={sk.heldHint}>
                  {sk.colHeld}
                </th>
                <th scope="col" className="num">
                  {sk.colAvailable}
                </th>
                <th scope="col" className="num">
                  {sk.colLow}
                </th>
                {mayManage && <th scope="col">{sk.colActions}</th>}
              </tr>
            </thead>
            <tbody>
              {list.map((l) => (
                <tr key={l.itemId}>
                  <td>
                    {l.name} <span className="muted small mono">{l.sku}</span> {l.low && <Badge tone="warn">{sk.low}</Badge>}
                    <div className="muted small">{sk.category[l.category]}</div>
                  </td>
                  <td className="num">{l.onHand}</td>
                  <td className="num">{l.held}</td>
                  <td className="num">{l.available}</td>
                  <td className="num">{l.branchLevel ?? l.lowLevel}</td>
                  {mayManage && (
                    <td>
                      <div className="row">
                        <button type="button" className="btn btn-text" onClick={() => setDialog({ kind: 'use', level: l })} aria-label={`${sk.use}: ${l.name}`}>
                          {sk.use}
                        </button>
                        {mayWriteOff && (
                          <button type="button" className="btn btn-text" onClick={() => setDialog({ kind: 'writeOff', level: l })} aria-label={`${sk.writeOff}: ${l.name}`}>
                            {sk.writeOff}
                          </button>
                        )}
                        <button type="button" className="btn btn-text" onClick={() => setDialog({ kind: 'low', level: l })} aria-label={`${sk.setLow}: ${l.name}`}>
                          {sk.setLow}
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {dialog?.kind === 'receive' && <ReceiveDialog orgId={orgId} branchId={branchId} levels={list} onClose={() => setDialog(null)} onDone={() => done(sk.done)} />}
      {dialog?.kind === 'transfer' && <TransferDialog orgId={orgId} branchId={branchId} levels={list} mayWriteOff={mayWriteOff} onClose={() => setDialog(null)} onDone={() => done(sk.done)} />}
      {dialog?.kind === 'count' && <CountDialog orgId={orgId} branchId={branchId} levels={list} onClose={() => setDialog(null)} onDone={(n) => done(sk.countDone(n))} />}
      {(dialog?.kind === 'use' || dialog?.kind === 'writeOff') && (
        <AdjustDialog
          orgId={orgId}
          branchId={branchId}
          level={dialog.level}
          kind={dialog.kind === 'use' ? 'USED' : 'WRITTEN_OFF'}
          mayWriteOff={mayWriteOff}
          onClose={() => setDialog(null)}
          onDone={() => done(sk.done)}
        />
      )}
      {dialog?.kind === 'low' && <LowDialog orgId={orgId} branchId={branchId} level={dialog.level} onClose={() => setDialog(null)} onDone={() => done(sk.done)} />}
    </>
  );
}

function MovesTab({ orgId, branchId }: { orgId: string; branchId: string }) {
  const [itemId, setItemId] = useState('');
  const [kind, setKind] = useState<MoveKind | ''>('');
  const items = useAsync(() => listItems(orgId, true), [orgId]);
  const moves = useAsync(() => stockMoves(orgId, branchId, { ...(itemId ? { itemId } : {}), ...(kind ? { kind } : {}) }), [orgId, branchId, itemId, kind]);
  return (
    <>
      <div className="form-grid-3">
        <SelectField
          label={sk.filterItem}
          value={itemId}
          onChange={setItemId}
          options={[{ value: '', label: sk.allItems }, ...(items.data ?? []).map((i) => ({ value: i.id, label: `${i.name} (${i.sku})` }))]}
        />
        <SelectField<MoveKind | ''>
          label={sk.filterKind}
          value={kind}
          onChange={setKind}
          options={[{ value: '', label: sk.allKinds }, ...MOVE_KINDS.map((k) => ({ value: k, label: sk.moveKind[k] }))]}
        />
      </div>
      {moves.loading && !moves.data ? (
        <SkeletonRows />
      ) : moves.error && !moves.data ? (
        <ErrorState message={moves.error} onRetry={moves.reload} />
      ) : !moves.data?.length ? (
        <EmptyState icon="parcel" title={sk.noMoves} message={sk.noMovesHint} />
      ) : (
        <TableWrap label={sk.movesLabel}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{sk.colWhen}</th>
                <th scope="col">{sk.colItem}</th>
                <th scope="col">{sk.colKind}</th>
                <th scope="col" className="num">
                  {sk.colQty}
                </th>
                <th scope="col" className="num">
                  {sk.colAfter}
                </th>
                <th scope="col">{sk.colNote}</th>
              </tr>
            </thead>
            <tbody>
              {moves.data.map((m) => (
                <tr key={m.id}>
                  <td className="nowrap">{when(m.at)}</td>
                  <td>
                    {m.name} <span className="muted small mono">{m.sku}</span>
                  </td>
                  <td>{sk.moveKind[m.kind]}</td>
                  <td className="num">{m.qty > 0 ? `+${m.qty}` : m.qty}</td>
                  <td className="num">{m.onHandAfter}</td>
                  <td>
                    {m.note}
                    {m.shortReason && <div className="small badge-warn">{sk.belowZero(m.shortReason)}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </>
  );
}

function TransfersTab({ orgId, branchId, onDone }: { orgId: string; branchId: string; onDone: (text: string) => void }) {
  const { claims } = useAuth();
  const { branchName } = useWorkspace();
  const list = useAsync(() => listTransfers(orgId, branchId), [orgId, branchId]);
  const act = useAction();
  const [cancelling, setCancelling] = useState<string | null>(null);
  const receive = async (id: string) => {
    if (!(await confirmAsk({ title: sk.receiveTransfer, message: sk.receiveTransferAsk, confirmLabel: sk.receiveTransfer }))) return;
    if (await act.run(() => receiveTransfer(orgId, id), id)) {
      list.reload();
      onDone(sk.done);
    }
  };
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  if (!list.data?.length) return <EmptyState icon="parcel" title={sk.noTransfers} message={sk.noTransfersHint} />;
  return (
    <>
      {act.error && <Notice tone="error">{act.error}</Notice>}
      <TableWrap label={sk.transfersLabel}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{sk.colWhen}</th>
              <th scope="col">{sk.colFrom}</th>
              <th scope="col">{sk.colTo}</th>
              <th scope="col">{sk.colLines}</th>
              <th scope="col">{sk.colStatus}</th>
              <th scope="col">{sk.colActions}</th>
            </tr>
          </thead>
          <tbody>
            {list.data.map((x) => (
              <tr key={x.id}>
                <td className="nowrap">{when(x.sentAt)}</td>
                <td>{branchName(x.fromBranchId)}</td>
                <td>{branchName(x.toBranchId)}</td>
                <td>
                  {x.lines.map((l) => `${l.name} × ${l.qty}`).join(', ')}
                  {x.cancelReason && <div className="muted small">{x.cancelReason}</div>}
                </td>
                <td>
                  <Badge tone={x.status === 'SENT' ? 'warn' : x.status === 'RECEIVED' ? 'ok' : 'muted'}>{sk.transferStatus[x.status]}</Badge>
                </td>
                <td>
                  {x.status === 'SENT' && x.toBranchId === branchId && can(claims, 'stock.manage', orgId, x.toBranchId) && (
                    <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void receive(x.id)}>
                      {sk.receiveTransfer}
                    </button>
                  )}
                  {x.status === 'SENT' && x.fromBranchId === branchId && can(claims, 'stock.manage', orgId, x.fromBranchId) && (
                    <button type="button" className="btn btn-text" onClick={() => setCancelling(x.id)}>
                      {sk.cancelTransfer}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {cancelling && (
        <ConfirmWithReason
          title={sk.cancelTransfer}
          body={sk.cancelTransferBody}
          confirmLabel={sk.cancelTransfer}
          onClose={() => setCancelling(null)}
          onConfirm={async (reason) => {
            await cancelTransfer(orgId, cancelling, reason);
            setCancelling(null);
            list.reload();
            onDone(sk.done);
          }}
        />
      )}
    </>
  );
}

function CountsTab({ orgId, branchId }: { orgId: string; branchId: string }) {
  const list = useAsync(() => listCounts(orgId, branchId), [orgId, branchId]);
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  if (!list.data?.length) return <EmptyState icon="parcel" title={sk.noCounts} message={sk.noCountsHint} />;
  return (
    <TableWrap label={sk.countsLabel}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{sk.colWhen}</th>
            <th scope="col" className="num">
              {sk.colDifferences}
            </th>
            <th scope="col">{sk.colNote}</th>
          </tr>
        </thead>
        <tbody>
          {list.data.map((c) => (
            <tr key={c.id}>
              <td className="nowrap">{when(c.at)}</td>
              <td className="num">{c.differences}</td>
              <td>
                {c.reason}
                <ul className="small muted">
                  {c.lines
                    .filter((l) => l.difference !== 0)
                    .map((l) => (
                      <li key={l.itemId}>{sk.difference(l.name, l.expected, l.counted)}</li>
                    ))}
                </ul>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

const blankItem: ItemInput = { sku: '', name: '', category: 'MERCHANDISE', unit: 'piece', priceMinor: 0, gstRateBps: 1800, hsn: '', forSale: true, lowLevel: 5, description: '', status: 'ACTIVE' };

function ItemDialog({ orgId, item, onClose, onDone }: { orgId: string; item: StockItem | null; onClose: () => void; onDone: () => void }) {
  // The rates Master Control offers, and the item's own (D95).
  const { gstRates } = useControl();
  const [f, setF] = useState(() => {
    const { id: _id, ...rest } = item ?? { id: '', ...blankItem, gstRateBps: startRate(gstRates, blankItem.gstRateBps) };
    return { ...rest, price: String(rest.priceMinor / 100), low: String(rest.lowLevel) };
  });
  // The list arrives after the form opened: a new item never starts on a rate taken off it.
  useEffect(() => {
    if (!item) setF((s) => (gstRates.includes(s.gstRateBps) ? s : { ...s, gstRateBps: startRate(gstRates, blankItem.gstRateBps) }));
  }, [item, gstRates]);
  const [touched, setTouched] = useState(false);
  const set =
    <K extends keyof typeof f>(k: K) =>
    (v: (typeof f)[K]) =>
      setF((s) => ({ ...s, [k]: v }));
  const sku = f.sku.trim().toUpperCase();
  const errors = {
    sku: /^[A-Z0-9][A-Z0-9-]{1,23}$/.test(sku) ? undefined : sk.skuError,
    name: f.name.trim().length >= 2 ? undefined : sk.nameError,
    unit: f.unit.trim() ? undefined : sk.unitError,
    price: rupeesOk(f.price) ? undefined : sk.priceError,
    hsn: f.hsn.trim() === '' || ([4, 6, 8].includes(f.hsn.trim().length) && /^\d+$/.test(f.hsn.trim())) ? undefined : sk.hsnError,
    low: whole(f.low) ? undefined : sk.lowLevelError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await saveItem(orgId, item?.id ?? null, {
      sku,
      name: f.name.trim(),
      category: f.category,
      unit: f.unit.trim(),
      priceMinor: toMinor(f.price),
      gstRateBps: f.gstRateBps,
      hsn: f.hsn.trim(),
      forSale: f.forSale,
      lowLevel: Number(f.low),
      description: f.description.trim(),
      status: f.status,
    });
    onDone();
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={item ? sk.editItem(item.name) : sk.newItem} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="sku" label={sk.sku} hint={sk.skuHint} value={f.sku} onChange={set('sku')} error={err('sku')} />
        <TextField name="name" label={sk.name} value={f.name} onChange={set('name')} error={err('name')} />
        <SelectField<ItemCategory> name="category" label={sk.categoryLabel} value={f.category} onChange={set('category')} options={ITEM_CATEGORIES.map((c) => ({ value: c, label: sk.category[c] }))} />
        <TextField name="unit" label={sk.unit} hint={sk.unitHint} value={f.unit} onChange={set('unit')} error={err('unit')} />
        <TextField name="priceMinor" label={sk.price} hint={sk.priceHint} value={f.price} onChange={set('price')} error={err('price')} />
        <SelectField
          name="gstRateBps"
          label={sk.gst}
          value={String(f.gstRateBps)}
          onChange={(v) => set('gstRateBps')(Number(v))}
          options={ratesToOffer(gstRates, item?.gstRateBps).map((r) => ({ value: String(r), label: sk.gstRate(r) }))}
        />
        <TextField name="hsn" label={sk.hsn} hint={sk.hsnHint} value={f.hsn} onChange={set('hsn')} error={err('hsn')} />
        <TextField name="lowLevel" type="number" label={sk.itemLowLevel} hint={sk.itemLowLevelHint} value={f.low} onChange={set('low')} error={err('low')} />
        <div className="span-2">
          <TextArea name="description" label={sk.itemDescription} value={f.description} onChange={set('description')} rows={2} />
        </div>
        <label className="check span-2">
          <input type="checkbox" checked={f.forSale} onChange={(e) => set('forSale')(e.target.checked)} /> {sk.forSale}
        </label>
        {item && (
          <label className="check span-2">
            <input type="checkbox" checked={f.status === 'ARCHIVED'} onChange={(e) => set('status')(e.target.checked ? 'ARCHIVED' : 'ACTIVE')} /> {sk.archive}
          </label>
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={sk.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function ItemsTab({ orgId, onDone }: { orgId: string; onDone: (text: string) => void }) {
  const { claims } = useAuth();
  const [archived, setArchived] = useState(false);
  const list = useAsync(() => listItems(orgId, archived), [orgId, archived]);
  const [editing, setEditing] = useState<StockItem | 'new' | null>(null);
  const mayEdit = can(claims, 'stock.items', orgId, '*');
  return (
    <>
      <div className="row">
        {mayEdit && (
          <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
            {sk.newItem}
          </button>
        )}
        <label className="check">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> {sk.showArchived}
        </label>
      </div>
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !list.data?.length ? (
        <EmptyState icon="parcel" title={sk.noItems} message={sk.noItemsHint} />
      ) : (
        <TableWrap label={sk.itemsLabel}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{sk.colSku}</th>
                <th scope="col">{sk.colItem}</th>
                <th scope="col">{sk.colCategory}</th>
                <th scope="col" className="num">
                  {sk.colPrice}
                </th>
                <th scope="col">{sk.gst}</th>
                <th scope="col">{sk.colSale}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((i) => (
                <tr key={i.id}>
                  <td className="mono">{i.sku}</td>
                  <td>
                    {mayEdit ? (
                      <button type="button" className="btn btn-text" onClick={() => setEditing(i)} aria-label={sk.editItem(i.name)}>
                        {i.name}
                      </button>
                    ) : (
                      i.name
                    )}{' '}
                    {i.status === 'ARCHIVED' && <Badge tone="muted">{sk.archived}</Badge>}
                  </td>
                  <td>{sk.category[i.category]}</td>
                  <td className="num">{money(i.priceMinor)}</td>
                  <td>{sk.gstRate(i.gstRateBps)}</td>
                  <td>{i.forSale ? sk.yes : sk.no}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && (
        <ItemDialog
          orgId={orgId}
          item={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            list.reload();
            onDone(sk.done);
          }}
        />
      )}
    </>
  );
}

function BranchStock({ orgId, branchId }: { orgId: string; branchId: string }) {
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'levels';
  const idBase = useId();
  const [message, setMessage] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const pick = (v: Tab) => {
    setMessage(null);
    setParams(
      (p) => {
        if (v === 'levels') p.delete('tab');
        else p.set('tab', v);
        return p;
      },
      { replace: true },
    );
  };
  const done = (text: string) => {
    setMessage(text);
    setRound((r) => r + 1);
  };
  return (
    <>
      {message && <Notice tone="ok">{message}</Notice>}
      <Tabs idBase={idBase} label={sk.nav} value={tab} onChange={pick} tabs={TABS.map((v) => ({ value: v, label: sk.tabs[v] }))} />
      <TabPanel idBase={idBase} value={tab}>
        {tab === 'levels' ? (
          <LevelsTab orgId={orgId} branchId={branchId} onDone={done} />
        ) : tab === 'moves' ? (
          <MovesTab key={round} orgId={orgId} branchId={branchId} />
        ) : tab === 'transfers' ? (
          <TransfersTab orgId={orgId} branchId={branchId} onDone={done} />
        ) : tab === 'counts' ? (
          <CountsTab key={round} orgId={orgId} branchId={branchId} />
        ) : (
          <ItemsTab orgId={orgId} onDone={done} />
        )}
      </TabPanel>
    </>
  );
}

export function StockPage() {
  const { org, myBranches, branch, setBranchId } = useWorkspace();
  const [params] = useSearchParams();
  const askedBranch = params.get('branch');
  // A low-stock notice names the branch: work there, if the person works there. Once per link.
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
        <h1>{sk.nav}</h1>
        <p className="muted">{sk.intro}</p>
      </header>
      <NeedBranch>{(branchId) => <BranchStock key={branchId} orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}
