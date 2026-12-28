// Finance → TDS (docs/TDS.md): the year's TDS by quarter (deducted, deposited, to deposit, the returns due or filed),
// the TDS deducted by month and section and each deduction with its challan, recording a challan for the deductions
// it deposited, the challans (corrected or cancelled with a reason), the quarterly returns filed, the vendors over a
// section's limit, the settings (the organisation's TAN and PAN, the sections), and the quarter's workbook for the CA.
// Server: functions/src/tds.
import { useId, useState } from 'react';
import { useSearchParams } from 'react-router';

import {
  amountsAgree,
  cancelChallan,
  type Challan,
  CHALLAN_MODES,
  type ChallanInput,
  type ChallanMode,
  correctChallan,
  type Deduction,
  BSR_RE,
  fyOf,
  lateInterestRupees,
  previousFy,
  type Quarter,
  recordChallan,
  recordReturn,
  SERIAL_RE,
  type TdsForm,
  tdsOverview,
  type TdsOverview,
  tdsWorkbook,
  TOKEN_RE,
} from '../../data/tds';
import { wholeRupeesMinor } from '../../data/finance';
import { todayIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { EmptyState, ErrorState, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { saveBlob, XLSX_TYPE, xlsxBookBytes } from '../../shared/xlsx';
import { PageTitle } from '../../shared/pageTitle';
import { tx } from '../../strings/tds';
import { dayWords } from '../cash/parts';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice, Stat, TabPanel, Tabs } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { TdsSettingsTab } from './TdsSettings';
import { workbookName, workbookSheets } from './workbook';

type Tab = 'deducted' | 'challans' | 'returns' | 'limits' | 'settings';
const TABS: Tab[] = ['deducted', 'challans', 'returns', 'limits', 'settings'];
const ChallanBadge = makeStatusBadge<Challan['status']>({ RECORDED: 'ok', CANCELLED: 'muted' }, tx.challanStatus);
const pct = (bp: number) => (bp ? `${bp / 100}%` : '—');
const rupeesOf = (s: string) => (/^\d{1,9}$/.test(s.trim()) ? Number(s.trim()) : null);

/**
 * The quarter tiles: what was deducted, deposited and is left to deposit, and each return filed or due. Each is a
 * toggle named by all it shows (WCAG 2.5.3: "Quarter 1 · …"), so it can be said by voice; aria-pressed says it's chosen.
 */
function QuarterTiles({ data, quarter, onPick }: { data: TdsOverview; quarter: Quarter | null; onPick: (q: Quarter | null) => void }) {
  return (
    <section aria-label={tx.quarterTiles} className="stats">
      {data.quarters.map((q) => (
        <button key={q.quarter} type="button" className="stat stat-button" aria-pressed={quarter === q.quarter} onClick={() => onPick(quarter === q.quarter ? null : q.quarter)}>
          <span className="stat-label">
            {tx.quarter(q.quarter)} · {tx.quarterRange(dayWords(q.from), dayWords(q.to))}
          </span>
          <span className="stat-value">{money(q.deductedMinor)}</span>
          <span className="stat-note">
            {tx.deposited} {money(q.depositedMinor)} · {tx.toDeposit} {money(q.toDepositMinor)}
            {q.overdue ? ` · ${tx.overdue(q.overdue)}` : ''}
          </span>
          <span className="stat-note">
            {q.returns
              .filter((r) => r.deductions > 0 || r.filedOn)
              .map((r) => (r.filedOn ? tx.returnFiled(r.form, dayWords(r.filedOn)) : tx.returnDue(r.form, dayWords(r.dueOn))))
              .join(' · ')}
          </span>
        </button>
      ))}
    </section>
  );
}

// ------------------------------------------------------------------ deducted

function ByMonth({ data, quarter }: { data: TdsOverview; quarter: Quarter | null }) {
  const months = data.months.filter((m) => m.tdsMinor > 0 && (!quarter || data.deductions.some((d) => d.month === m.month && d.quarter === quarter)));
  const sections = [...new Set(months.flatMap((m) => Object.keys(m.bySection)))].sort();
  if (!months.length) return null;
  return (
    <TableWrap label={tx.byMonth}>
      <table className="table">
        <caption>{tx.byMonth}</caption>
        <thead>
          <tr>
            <th scope="col">{tx.monthCol}</th>
            {sections.map((s) => (
              <th key={s} scope="col" className="num">
                {s}
              </th>
            ))}
            <th scope="col" className="num">
              {tx.totalCol}
            </th>
            <th scope="col" className="num">
              {tx.toDepositCol}
            </th>
            <th scope="col">{tx.dueCol}</th>
          </tr>
        </thead>
        <tbody>
          {months.map((m) => (
            <tr key={m.month}>
              <th scope="row">{m.month}</th>
              {sections.map((s) => (
                <td key={s} className="num">
                  {m.bySection[s] ? money(m.bySection[s]) : '—'}
                </td>
              ))}
              <td className="num">{money(m.tdsMinor)}</td>
              <td className="num">{m.toDepositMinor ? money(m.toDepositMinor) : '—'}</td>
              <td>{dayWords(m.dueOn)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

type Show = 'ALL' | 'PENDING' | 'DEPOSITED';

function DeductionTable({ list, chosen, onToggle, label }: { list: Deduction[]; chosen: Set<string> | null; onToggle?: (key: string) => void; label: string }) {
  const c = tx.cols;
  return (
    <TableWrap label={label}>
      <table className="table">
        <thead>
          <tr>
            {chosen && (
              <th scope="col">
                <span className="sr-only">{tx.chooseCol}</span>
              </th>
            )}
            <th scope="col">{c.date}</th>
            <th scope="col">{c.number}</th>
            <th scope="col">{c.deductee}</th>
            <th scope="col">{c.pan}</th>
            <th scope="col">{c.section}</th>
            <th scope="col">{c.branch}</th>
            <th scope="col" className="num">
              {c.amount}
            </th>
            <th scope="col" className="num">
              {c.rate}
            </th>
            <th scope="col" className="num">
              {c.tds}
            </th>
            <th scope="col">{c.challan}</th>
            <th scope="col" className="num">
              {c.interest}
            </th>
          </tr>
        </thead>
        <tbody>
          {list.map((d) => (
            <tr key={d.key}>
              {chosen && (
                <td>
                  {!d.challan || chosen.has(d.key) ? (
                    <input type="checkbox" checked={chosen.has(d.key)} onChange={() => onToggle?.(d.key)} aria-label={tx.select(`${d.number} ${d.deductee.name}`)} />
                  ) : null}
                </td>
              )}
              <td>{dayWords(d.date)}</td>
              <td>
                {d.kind === 'SALARY' ? tx.salaryOf(d.employees) : d.number}
                {d.bill && <div className="muted small">{d.bill}</div>}
              </td>
              <td>
                {d.deductee.name}
                <div className="muted small">{d.form}</div>
              </td>
              <td>{d.deductee.pan ?? (d.kind === 'SALARY' ? '—' : tx.noPan)}</td>
              <td>{d.section}</td>
              <td>{d.branchName}</td>
              <td className="num">{money(d.amountMinor)}</td>
              <td className="num">
                {pct(d.rateBp)}
                {d.noPan && <div className="muted small">{tx.noPanRate}</div>}
              </td>
              <td className="num">{money(d.tdsMinor)}</td>
              <td>
                {d.challan ? tx.depositedWith(d.challan.number, dayWords(d.challan.depositedOn)) : d.overdue ? <strong>{tx.lateBadge}</strong> : tx.notDeposited}
                {!d.challan && <div className="muted small">{dayWords(d.dueOn)}</div>}
              </td>
              <td className="num">{d.interestRupees ? money(d.interestRupees * 100) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function DeductedTab({ orgId, data, quarter, onDone }: { orgId: string; data: TdsOverview; quarter: Quarter | null; onDone: (note: string) => void }) {
  const [show, setShow] = useState<Show>(data.can.manage ? 'PENDING' : 'ALL');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [recording, setRecording] = useState(false);
  const list = data.deductions.filter((d) => (!quarter || d.quarter === quarter) && (show === 'ALL' || (show === 'PENDING' ? !d.challan : !!d.challan)));
  const picked = data.deductions.filter((d) => chosen.has(d.key));
  const toggle = (key: string) =>
    setChosen((was) => {
      const next = new Set(was);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <>
      <ByMonth data={data} quarter={quarter} />
      <div className="page-header-row">
        <h2>{tx.listTitle}</h2>
        <SelectField name="show" label={tx.filterLabel} value={show} onChange={setShow} options={(['PENDING', 'DEPOSITED', 'ALL'] as Show[]).map((v) => ({ value: v, label: tx.filters[v] }))} />
      </div>
      {data.can.manage && (
        <div className="row">
          <p className="muted small">{picked.length ? tx.selected(picked.length, money(picked.reduce((s, d) => s + d.tdsMinor, 0))) : tx.recordChallanHint}</p>
          <button type="button" className="btn btn-primary" disabled={!picked.length} onClick={() => setRecording(true)}>
            {tx.recordChallan}
          </button>
        </div>
      )}
      {list.length ? (
        <DeductionTable list={list} chosen={data.can.manage ? chosen : null} onToggle={toggle} label={tx.listTitle} />
      ) : (
        <EmptyState icon="sheet" title={tx.noDeductions} message={tx.noDeductionsHint} />
      )}
      {recording && (
        <ChallanDialog
          orgId={orgId}
          data={data}
          initial={picked}
          challan={null}
          onClose={() => setRecording(false)}
          onDone={(note) => {
            setChosen(new Set());
            onDone(note);
          }}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------ challans

interface ChallanForm {
  bsrCode: string;
  depositedOn: string;
  serial: string;
  crn: string;
  minorHead: '200' | '400';
  tax: string;
  surcharge: string;
  cess: string;
  interest: string;
  fee: string;
  others: string;
  mode: ChallanMode;
  bank: string;
  remarks: string;
}

/** Records a challan for the deductions chosen, or corrects one (its numbers, amounts and deductions) with a reason. */
function ChallanDialog({
  orgId,
  data,
  initial,
  challan,
  onClose,
  onDone,
}: {
  orgId: string;
  data: TdsOverview;
  initial: Deduction[];
  challan: Challan | null;
  onClose: () => void;
  onDone: (note: string) => void;
}) {
  const today = todayIST();
  const [keys, setKeys] = useState<Set<string>>(new Set(challan ? challan.keys : initial.map((d) => d.key)));
  const chosen = data.deductions.filter((d) => keys.has(d.key));
  const sumMinor = chosen.reduce((s, d) => s + d.tdsMinor, 0);
  const [f, setF] = useState<ChallanForm>(
    challan
      ? {
          bsrCode: challan.bsrCode,
          depositedOn: challan.depositedOn,
          serial: challan.serial,
          crn: challan.crn,
          minorHead: challan.minorHead,
          tax: String(challan.taxRupees),
          surcharge: String(challan.surchargeRupees),
          cess: String(challan.cessRupees),
          interest: String(challan.interestRupees),
          fee: String(challan.feeRupees),
          others: String(challan.othersRupees),
          mode: challan.mode,
          bank: challan.bank,
          remarks: challan.remarks,
        }
      : {
          bsrCode: '',
          depositedOn: today,
          serial: '',
          crn: '',
          minorHead: '200',
          tax: String(wholeRupeesMinor(sumMinor) / 100),
          surcharge: '0',
          cess: '0',
          interest: '0',
          fee: '0',
          others: '0',
          mode: 'NET_BANKING',
          bank: '',
          remarks: '',
        },
  );
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const set = (patch: Partial<ChallanForm>) => setF((was) => ({ ...was, ...patch }));
  const n = { tax: rupeesOf(f.tax), surcharge: rupeesOf(f.surcharge), cess: rupeesOf(f.cess), interest: rupeesOf(f.interest), fee: rupeesOf(f.fee), others: rupeesOf(f.others) };
  const kinds = new Set(chosen.map((d) => `${d.form}/${d.deductee.code}`));
  const estimate = chosen.reduce((s, d) => s + lateInterestRupees(d.tdsMinor, d.date, f.depositedOn || today, d.dueOn), 0);
  const errors = {
    bsrCode: BSR_RE.test(f.bsrCode.trim()) ? undefined : tx.bsrError,
    serial: SERIAL_RE.test(f.serial.trim()) ? undefined : tx.serialError,
    depositedOn: /^\d{4}-\d{2}-\d{2}$/.test(f.depositedOn) && f.depositedOn <= today ? undefined : tx.depositedOnError,
    tax:
      n.tax === null
        ? tx.rupeesError
        : n.tax + (n.surcharge ?? 0) + (n.cess ?? 0) !== 0 &&
            !amountsAgree(
              n.tax + (n.surcharge ?? 0) + (n.cess ?? 0),
              chosen.map((d) => d.tdsMinor),
            )
          ? tx.amountsDiffer
          : undefined,
    others: Object.values(n).some((v) => v === null) ? tx.rupeesError : undefined,
    keys: kinds.size > 1 ? tx.mixed : undefined,
    reason: challan && reason.trim().length < 3 ? tx.correctReason : undefined,
  };
  const ok = !Object.values(errors).some(Boolean) && chosen.length > 0;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (!ok) return;
    const input: ChallanInput = {
      keys: chosen.map((d) => d.key),
      bsrCode: f.bsrCode.trim(),
      depositedOn: f.depositedOn,
      serial: f.serial.trim(),
      crn: f.crn.trim(),
      minorHead: f.minorHead,
      taxRupees: n.tax!,
      surchargeRupees: n.surcharge!,
      cessRupees: n.cess!,
      interestRupees: n.interest!,
      feeRupees: n.fee!,
      othersRupees: n.others!,
      mode: f.mode,
      bank: f.bank.trim(),
      remarks: f.remarks.trim(),
    };
    if (challan) {
      await correctChallan(orgId, challan.id, input, reason.trim());
      onDone(tx.corrected(challan.number));
    } else {
      const r = await recordChallan(orgId, input);
      onDone(tx.challanDone(r.number));
    }
    onClose();
  });
  const shown = touched ? errors : ({} as Partial<typeof errors>);
  // A correction may take deductions out, or add ones of the same kind not deposited yet.
  const offered = challan ? data.deductions.filter((d) => keys.has(d.key) || (!d.challan && d.form === challan.form)) : [];
  return (
    <Dialog title={challan ? tx.correctTitle(challan.number) : tx.challanTitle} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <p className="span-2" role="status">
          {tx.tdsOfChosen(money(sumMinor))}
        </p>
        {shown.keys && (
          <p className="span-2 notice notice-warn" role="alert">
            {shown.keys}
          </p>
        )}
        <TextField name="bsrCode" label={tx.bsrCode} hint={tx.bsrHint} value={f.bsrCode} onChange={(bsrCode) => set({ bsrCode })} error={shown.bsrCode} />
        <TextField name="depositedOn" label={tx.depositedOn} type="date" value={f.depositedOn} onChange={(depositedOn) => set({ depositedOn })} error={shown.depositedOn} />
        <TextField name="serial" label={tx.serial} hint={tx.serialHint} value={f.serial} onChange={(serial) => set({ serial })} error={shown.serial} />
        <TextField name="crn" label={tx.crn} hint={tx.crnHint} value={f.crn} onChange={(crn) => set({ crn })} />
        <SelectField
          name="minorHead"
          label={tx.minorHead}
          value={f.minorHead}
          onChange={(minorHead) => set({ minorHead })}
          options={(['200', '400'] as const).map((v) => ({ value: v, label: tx.minorHeads[v] }))}
        />
        <SelectField name="mode" label={tx.mode} value={f.mode} onChange={(mode) => set({ mode })} options={CHALLAN_MODES.map((m) => ({ value: m, label: tx.modes[m] }))} />
        <TextField name="taxRupees" label={tx.taxRupees} value={f.tax} onChange={(tax) => set({ tax })} error={shown.tax} />
        <TextField name="surchargeRupees" label={tx.surchargeRupees} value={f.surcharge} onChange={(surcharge) => set({ surcharge })} />
        <TextField name="cessRupees" label={tx.cessRupees} value={f.cess} onChange={(cess) => set({ cess })} />
        <TextField name="interestRupees" label={tx.interestRupees} hint={tx.interestHint(money(estimate * 100))} value={f.interest} onChange={(interest) => set({ interest })} />
        <TextField name="feeRupees" label={tx.feeRupees} value={f.fee} onChange={(fee) => set({ fee })} />
        <TextField name="othersRupees" label={tx.othersRupees} value={f.others} onChange={(others) => set({ others })} error={shown.others} />
        <TextField name="bank" label={tx.bank} value={f.bank} onChange={(bank) => set({ bank })} />
        <TextField name="remarks" label={tx.remarks} value={f.remarks} onChange={(remarks) => set({ remarks })} />
        {challan && (
          <div className="span-2">
            <DeductionTable
              list={offered}
              chosen={keys}
              onToggle={(key) =>
                setKeys((was) => {
                  const next = new Set(was);
                  if (next.has(key)) next.delete(key);
                  else next.add(key);
                  return next;
                })
              }
              label={tx.deductionsIn}
            />
            <TextField name="reason" label={tx.correctReason} value={reason} onChange={setReason} error={shown.reason} />
          </div>
        )}
        <div className="span-2">
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={challan ? tx.correct : tx.challanSave} onCancel={onClose} />
        </div>
      </Form>
    </Dialog>
  );
}

function ChallansTab({ orgId, data, quarter, onDone }: { orgId: string; data: TdsOverview; quarter: Quarter | null; onDone: (note: string) => void }) {
  const [correcting, setCorrecting] = useState<Challan | null>(null);
  const [cancelling, setCancelling] = useState<Challan | null>(null);
  const list = data.challans.filter((c) => !quarter || c.periods.includes(`${data.fy}/Q${quarter}`));
  const c = tx.challanCols;
  if (!list.length) return <EmptyState icon="sheet" title={tx.noChallans} message={tx.recordChallanHint} />;
  return (
    <>
      <TableWrap label={tx.challansTitle}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{c.number}</th>
              <th scope="col">{c.depositedOn}</th>
              <th scope="col">{c.cin}</th>
              <th scope="col">{c.form}</th>
              <th scope="col">{c.section}</th>
              <th scope="col" className="num">
                {c.tds}
              </th>
              <th scope="col" className="num">
                {c.interest}
              </th>
              <th scope="col" className="num">
                {c.total}
              </th>
              <th scope="col" className="num">
                {c.deductions}
              </th>
              <th scope="col">{c.by}</th>
              <th scope="col">{c.status}</th>
              <th scope="col">
                <span className="sr-only">{tx.correct}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.map((ch) => {
              const mayChange = data.can.manage && ch.status === 'RECORDED' && (ch.mine || data.can.changeAnyChallan);
              return (
                <tr key={ch.id}>
                  <td>{ch.number}</td>
                  <td>{dayWords(ch.depositedOn)}</td>
                  <td>
                    {ch.bsrCode} · {ch.depositedOn} · {ch.serial}
                  </td>
                  <td>{ch.form}</td>
                  <td>{ch.sections.join(', ')}</td>
                  <td className="num">{money((ch.taxRupees + ch.surchargeRupees + ch.cessRupees) * 100)}</td>
                  <td className="num">{ch.interestRupees ? money(ch.interestRupees * 100) : '—'}</td>
                  <td className="num">{money(ch.totalRupees * 100)}</td>
                  <td className="num">{ch.keys.length}</td>
                  <td>{ch.recordedBy.name}</td>
                  <td>
                    <ChallanBadge status={ch.status} />
                    {ch.cancellation && <div className="muted small">{ch.cancellation.reason}</div>}
                  </td>
                  <td>
                    {mayChange && (
                      <div className="row">
                        <button type="button" className="btn btn-text" onClick={() => setCorrecting(ch)}>
                          {tx.correct}
                        </button>
                        <button type="button" className="btn btn-text" onClick={() => setCancelling(ch)}>
                          {tx.cancel}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
      {correcting && <ChallanDialog orgId={orgId} data={data} initial={[]} challan={correcting} onClose={() => setCorrecting(null)} onDone={onDone} />}
      {cancelling && (
        <ConfirmWithReason
          title={tx.cancelTitle(cancelling.number)}
          body={tx.cancelHint}
          confirmLabel={tx.cancel}
          onConfirm={async (reason) => {
            await cancelChallan(orgId, cancelling.id, reason);
            onDone(tx.cancelled(cancelling.number));
          }}
          onClose={() => setCancelling(null)}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------ returns

function ReturnDialog({
  orgId,
  fy,
  quarter,
  form,
  filed,
  onClose,
  onDone,
}: {
  orgId: string;
  fy: string;
  quarter: Quarter;
  form: TdsForm;
  filed: boolean;
  onClose: () => void;
  onDone: (note: string) => void;
}) {
  const today = todayIST();
  const [filedOn, setFiledOn] = useState(today);
  const [token, setToken] = useState('');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const errors = {
    filedOn: /^\d{4}-\d{2}-\d{2}$/.test(filedOn) && filedOn <= today ? undefined : tx.filedOnError,
    token: TOKEN_RE.test(token.trim()) ? undefined : tx.tokenError,
    reason: filed && reason.trim().length < 3 ? tx.returnReason : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await recordReturn(orgId, { fy, quarter, form, filedOn, token: token.trim(), reason: reason.trim() });
    onDone(tx.returnDone(form));
    onClose();
  });
  const shown = touched ? errors : ({} as Partial<typeof errors>);
  return (
    <Dialog title={tx.returnTitle(form, quarter)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="filedOn" label={tx.filedOn} type="date" value={filedOn} onChange={setFiledOn} error={shown.filedOn} />
        <TextField name="token" label={tx.token} hint={tx.tokenHint} value={token} onChange={setToken} error={shown.token} />
        {filed && <TextField name="reason" label={tx.returnReason} hint={tx.returnReasonHint} value={reason} onChange={setReason} error={shown.reason} />}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={tx.returnSave} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function ReturnsTab({ orgId, data, quarter, onDone }: { orgId: string; data: TdsOverview; quarter: Quarter | null; onDone: (note: string) => void }) {
  const [filing, setFiling] = useState<{ quarter: Quarter; form: TdsForm; filed: boolean } | null>(null);
  const c = tx.returnCols;
  const rows = data.quarters.filter((q) => !quarter || q.quarter === quarter).flatMap((q) => q.returns.map((r) => ({ ...r, quarter: q.quarter, over: data.today > q.to })));
  return (
    <>
      <p className="muted">{tx.returnsIntro}</p>
      {!data.can.manageAll && <p className="muted small">{tx.returnsAllOnly}</p>}
      <TableWrap label={tx.returnsTitle}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{c.quarter}</th>
              <th scope="col">{c.form}</th>
              <th scope="col" className="num">
                {c.deductions}
              </th>
              <th scope="col">{c.dueOn}</th>
              <th scope="col">{c.filedOn}</th>
              <th scope="col">{c.token}</th>
              <th scope="col">
                <span className="sr-only">{tx.markFiled}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.quarter}-${r.form}`}>
                <td>{tx.quarter(r.quarter)}</td>
                <td>{r.form}</td>
                <td className="num">{r.deductions}</td>
                <td>{dayWords(r.dueOn)}</td>
                <td>{r.filedOn ? dayWords(r.filedOn) : tx.notFiled}</td>
                <td>{r.token ?? '—'}</td>
                <td>
                  {data.can.manageAll && r.over && (
                    <button type="button" className="btn btn-text" onClick={() => setFiling({ quarter: r.quarter, form: r.form, filed: !!r.filedOn })}>
                      {r.filedOn ? tx.fileAgain : tx.markFiled}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {filing && <ReturnDialog orgId={orgId} fy={data.fy} {...filing} onClose={() => setFiling(null)} onDone={onDone} />}
    </>
  );
}

// ------------------------------------------------------------------ vendor limits

function LimitsTab({ data }: { data: TdsOverview }) {
  if (!data.warnings) return <p className="muted">{tx.limitsAllOnly}</p>;
  const c = tx.limitCols;
  return (
    <>
      <p className="muted">{tx.limitsIntro}</p>
      {data.warnings.length ? (
        <TableWrap label={tx.limitsTitle}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{c.vendor}</th>
                <th scope="col">{c.pan}</th>
                <th scope="col">{c.section}</th>
                <th scope="col">{c.limit}</th>
                <th scope="col" className="num">
                  {c.paid}
                </th>
                <th scope="col" className="num">
                  {c.tds}
                </th>
                <th scope="col" className="num">
                  {c.expected}
                </th>
                <th scope="col" className="num">
                  {c.short}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.warnings.map((w) => (
                <tr key={`${w.vendorId}-${w.section}`}>
                  <td>{w.name}</td>
                  <td>{w.pan ?? tx.noPan}</td>
                  <td>{w.section}</td>
                  <td>
                    {tx.limitKind[w.limit]} ({money(w.limitMinor)})
                  </td>
                  <td className="num">{money(w.paidMinor)}</td>
                  <td className="num">{money(w.tdsMinor)}</td>
                  <td className="num">{w.expectedMinor ? money(w.expectedMinor) : '—'}</td>
                  <td className="num">{w.shortMinor ? <strong>{money(w.shortMinor)}</strong> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : (
        <EmptyState icon="sheet" title={tx.noWarnings} message={tx.limitsIntro} />
      )}
    </>
  );
}

// ------------------------------------------------------------------ the page

export function TdsPage() {
  const { org } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const idBase = useId();
  const thisFy = fyOf(todayIST());
  const [fy, setFy] = useState(thisFy);
  const [quarter, setQuarter] = useState<Quarter | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const exporting = useAction();
  const overview = useAsync(() => (org ? tdsOverview(org.id, fy) : Promise.resolve(null)), [org?.id, fy]);
  if (!org) return <NoOrgState />;
  const data = overview.data;
  const asked = params.get('tab') as Tab | null;
  const tab: Tab = asked && TABS.includes(asked) ? asked : 'deducted';
  const pick = (v: Tab) =>
    setParams(
      (p) => {
        if (v === 'deducted') p.delete('tab');
        else p.set('tab', v);
        return p;
      },
      { replace: true },
    );
  const done = (n: string) => {
    setNote(n);
    overview.reload();
  };
  const years = [thisFy, previousFy(thisFy), previousFy(previousFy(thisFy))];
  const exportBook = () =>
    void exporting.run(async () => {
      if (!quarter) return;
      const w = await tdsWorkbook(org.id, fy, quarter);
      const name = workbookName(w);
      saveBlob(new Blob([xlsxBookBytes(workbookSheets(w))], { type: XLSX_TYPE }), name);
      setNote(tx.exportDone(name));
    });
  return (
    <>
      <header className="page-header">
        <div className="page-header-row">
          <PageTitle>{tx.nav}</PageTitle>
          {data?.can.workbook && (
            <button type="button" className="btn" disabled={!quarter || exporting.busy} onClick={exportBook} title={quarter ? undefined : tx.exportWorkbookHint}>
              {tx.exportWorkbook}
            </button>
          )}
        </div>
        <p className="muted">{tx.intro}</p>
      </header>
      <div className="toolbar">
        <SelectField
          name="fy"
          label={tx.year}
          value={fy}
          onChange={(v) => {
            setFy(v);
            setQuarter(null);
          }}
          options={years.map((y) => ({ value: y, label: y }))}
        />
        {data?.can.workbook && !quarter && <p className="muted small">{tx.exportWorkbookHint}</p>}
      </div>
      {note && <Notice tone="ok">{note}</Notice>}
      {exporting.error && <Notice tone="error">{exporting.error}</Notice>}
      {overview.loading && !data ? (
        <SkeletonRows rows={4} />
      ) : overview.error && !data ? (
        <ErrorState message={overview.error} onRetry={overview.reload} />
      ) : data ? (
        <>
          {!data.deductor.tan && <Notice tone="warn">{data.can.manageAll ? tx.noTan : tx.noTanReader}</Notice>}
          <QuarterTiles data={data} quarter={quarter} onPick={setQuarter} />
          <div className="stats">
            <Stat label={tx.deducted} value={money(data.quarters.reduce((s, q) => s + q.deductedMinor, 0))} note={quarter ? tx.quarter(quarter) : tx.allQuarters} />
            <Stat label={tx.toDeposit} value={money(data.quarters.reduce((s, q) => s + q.toDepositMinor, 0))} tone={data.quarters.some((q) => q.overdue) ? 'bad' : undefined} />
          </div>
          <Tabs idBase={idBase} label={tx.tabsLabel} value={tab} onChange={pick} tabs={TABS.map((v) => ({ value: v, label: tx.tabs[v] }))} />
          <TabPanel idBase={idBase} value={tab}>
            {tab === 'deducted' ? (
              <DeductedTab key={fy} orgId={org.id} data={data} quarter={quarter} onDone={done} />
            ) : tab === 'challans' ? (
              <ChallansTab orgId={org.id} data={data} quarter={quarter} onDone={done} />
            ) : tab === 'returns' ? (
              <ReturnsTab orgId={org.id} data={data} quarter={quarter} onDone={done} />
            ) : tab === 'limits' ? (
              <LimitsTab data={data} />
            ) : (
              <TdsSettingsTab orgId={org.id} onDone={done} />
            )}
          </TabPanel>
        </>
      ) : null}
    </>
  );
}
