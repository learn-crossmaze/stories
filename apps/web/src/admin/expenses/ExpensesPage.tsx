// Cash and bills → Expenses (docs/EXPENSES.md): a branch's expenses and vendor bills, each person's own or all of the
// branch's for those who approve or pay there, those waiting for the person's decision at any branch, and raising
// or changing one with its bill. Server: functions/src/expenses.
import { PageTitle } from '../../shared/pageTitle';
import { useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { type Expense, expenseForm, type ExpenseKind, type ExpenseStatus, expensesToApprove, KINDS, type ListView, listExpenses, saveExpense, STATUSES } from '../../data/expenses';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ex } from '../../strings/expenses';
import { Dialog, Form, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { NeedBranch, Notice } from '../components/kit';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';
import { dayWords, FileField, fileTypeOk, paiseOf, paiseOrZero, rupeeText } from '../cash/parts';

export const ExpenseBadge = makeStatusBadge<ExpenseStatus>({ DRAFT: 'muted', SUBMITTED: 'warn', APPROVED: 'info', REJECTED: 'danger', PAID: 'ok' }, ex.status);

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** The amount, with its GST under it when the bill shows one. */
export function AmountCell({ e }: { e: Pick<Expense, 'amountMinor' | 'gstMinor'> }) {
  return (
    <td className="num">
      {money(e.amountMinor)}
      {e.gstMinor > 0 && <div className="small muted">{ex.gstPart(money(e.gstMinor))}</div>}
    </td>
  );
}

/**
 * A new expense or bill, or changes to one still being written or sent back, with its bill; kept as a draft or sent
 * for approval. The categories and the branch's limit come from the branch's form.
 */
export function ExpenseDialog({
  orgId,
  branchId,
  existing,
  prefill,
  onClose,
  onSaved,
}: {
  orgId: string;
  branchId: string;
  existing?: Expense;
  /** A new one started from elsewhere (an upkeep task's bill): what it was for, who to and how much. */
  prefill?: { vendor: string; description: string; amount: string };
  onClose: () => void;
  onSaved: (r: { expenseId: string; number: string }, sent: boolean) => void;
}) {
  const form = useAsync(() => expenseForm(orgId, branchId), [orgId, branchId]);
  const [kind, setKind] = useState<ExpenseKind>(existing?.kind ?? 'EXPENSE');
  const [categoryId, setCategoryId] = useState(existing?.category.id ?? '');
  const [vendor, setVendor] = useState(existing?.vendor ?? prefill?.vendor ?? '');
  const [description, setDescription] = useState(existing?.description ?? prefill?.description ?? '');
  const [billNumber, setBillNumber] = useState(existing?.billNumber ?? '');
  const [billDate, setBillDate] = useState(existing?.billDate ?? todayIST());
  const [amount, setAmount] = useState(existing ? rupeeText(existing.amountMinor) : (prefill?.amount ?? ''));
  const [gst, setGst] = useState(rupeeText(existing?.gstMinor));
  const [dueOn, setDueOn] = useState(existing?.dueOn ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [removeFile, setRemoveFile] = useState(false);
  const [noBill, setNoBill] = useState(existing?.noBillReason ?? '');
  const [touched, setTouched] = useState(false);
  // Which button sent the form: a ref, read when the form is sent (state set in the same click isn't there yet);
  // the state shows the last attempt's problems.
  const sendRef = useRef(true);
  const [sending, setSending] = useState(true);

  const categories = form.data?.categories ?? [];
  // One no longer in use stays chosen on an expense that has it.
  const options = [
    ...categories.map((c) => ({ value: c.id, label: c.name })),
    ...(existing && !categories.some((c) => c.id === existing.category.id) ? [{ value: existing.category.id, label: existing.category.name }] : []),
  ];
  const chosen = categoryId || options[0]?.value || '';
  const paise = paiseOf(amount);
  const gstPaise = gst.trim() ? paiseOrZero(gst) : 0;
  const kept = existing?.file && !removeFile && !file ? existing.file : null;
  const hasBill = !!file || !!kept;
  const today = todayIST();
  const problems = (send: boolean) => ({
    vendor: vendor.trim().length >= 2 ? undefined : ex.vendorError,
    description: description.trim().length >= 3 ? undefined : ex.descriptionError,
    billDate: isDay(billDate) && billDate <= today ? undefined : ex.billDateError,
    amount: paise ? undefined : ex.amountError,
    gst: gstPaise !== null && (!paise || gstPaise <= paise) ? undefined : ex.gstError,
    dueOn: kind === 'BILL' && !isDay(dueOn) ? ex.dueOnError : undefined,
    file: file && !fileTypeOk(file) ? ex.fileWrongType : undefined,
    // Only needed to send it: a draft can wait for its bill.
    noBill: !send || hasBill || noBill.trim().length >= 3 ? undefined : ex.noBillHint,
  });
  const errors = problems(sending);
  const { busy, error, issues, submit } = useSubmit(async () => {
    const send = sendRef.current;
    setSending(send);
    setTouched(true);
    if (Object.values(problems(send)).some(Boolean)) return;
    const r = await saveExpense(
      orgId,
      branchId,
      existing?.expenseId ?? null,
      {
        kind,
        categoryId: chosen,
        vendor: vendor.trim(),
        description: description.trim(),
        billNumber: billNumber.trim(),
        billDate,
        amountMinor: paise!,
        gstMinor: gstPaise ?? 0,
        dueOn: isDay(dueOn) ? dueOn : null,
        noBillReason: hasBill ? '' : noBill.trim(),
      },
      { file, removeFile: !file && removeFile, submit: send },
    );
    onSaved(r, send);
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={existing ? ex.editTitle(existing.number) : ex.newTitle} onClose={onClose} busy={busy} wide>
      {form.loading && !form.data ? (
        <SkeletonRows rows={3} />
      ) : form.error && !form.data ? (
        <ErrorState message={form.error} onRetry={form.reload} />
      ) : (
        <Form onSubmit={submit} issues={issues} className="form-grid">
          <SelectField name="kind" label={ex.kindLabel} hint={ex.kindHint[kind]} value={kind} onChange={setKind} options={KINDS.map((k) => ({ value: k, label: ex.kind[k] }))} />
          <SelectField name="categoryId" label={ex.category} value={chosen} onChange={setCategoryId} options={options} />
          <TextField name="vendor" label={ex.vendor} hint={ex.vendorHint} value={vendor} onChange={setVendor} error={err('vendor')} />
          <TextField name="billNumber" label={ex.billNumber} value={billNumber} onChange={setBillNumber} />
          <div className="span-2">
            <TextField name="description" label={ex.description} value={description} onChange={setDescription} error={err('description')} />
          </div>
          <TextField name="billDate" label={ex.billDate} type="date" value={billDate} onChange={setBillDate} error={err('billDate')} />
          <TextField name="dueOn" label={ex.dueOn} hint={ex.dueOnHint} type="date" value={dueOn} onChange={setDueOn} error={err('dueOn')} />
          <TextField name="amountMinor" label={ex.amount} hint={ex.amountHint} value={amount} onChange={setAmount} error={err('amount')} />
          <TextField name="gstMinor" label={ex.gst} hint={ex.gstHint} value={gst} onChange={setGst} error={err('gst')} />
          <div className="span-2">
            <FileField name="file.content" label={ex.bill} hint={kept ? ex.billKept(kept.fileName) : ex.billHint} file={file} onChange={setFile} error={err('file')} />
            {existing?.file && !file && (
              <label className="check">
                <input type="checkbox" checked={removeFile} onChange={(e) => setRemoveFile(e.target.checked)} /> {ex.removeBill}
              </label>
            )}
          </div>
          {!hasBill && (
            <div className="span-2">
              <TextField name="noBillReason" label={ex.noBillReason} hint={ex.noBillHint} value={noBill} onChange={setNoBill} error={err('noBill')} />
            </div>
          )}
          {form.data && (
            <p className="span-2 muted small" role="note">
              {ex.limitNote(money(form.data.limit.value))}
            </p>
          )}
          <div className="span-2">
            <FormError error={error} />
            <div className="dialog-actions">
              <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
                {t.cancel}
              </button>
              <button type="submit" className="btn btn-outlined" disabled={busy} onClick={() => (sendRef.current = false)}>
                {ex.saveDraft}
              </button>
              <button type="submit" className="btn btn-filled" disabled={busy} onClick={() => (sendRef.current = true)}>
                {ex.saveSubmit}
              </button>
            </div>
          </div>
        </Form>
      )}
    </Dialog>
  );
}

function listSheet(branchName: string, view: string, list: Expense[]) {
  const c = ex.exportCols;
  return {
    baseName: exportName('expenses', branchName, view.toLowerCase()),
    sheet: {
      name: ex.sheetList,
      rows: [
        [c.number, c.kind, c.category, c.vendor, c.description, c.billNumber, c.billDate, c.amount, c.gst, c.dueOn, c.status, c.by, c.paidOn, c.method, c.reference],
        ...list.map((e) => [
          e.number,
          ex.kind[e.kind],
          e.category.name,
          e.vendor,
          e.description,
          e.billNumber,
          e.billDate,
          inRupees(e.amountMinor),
          inRupees(e.gstMinor),
          e.dueOn ?? '',
          ex.status[e.status],
          e.createdBy.name,
          e.paid?.paidOn ?? '',
          e.paid ? ex.method[e.paid.method] : '',
          e.paid?.reference ?? '',
        ]),
      ],
    },
  };
}

/** The table of expenses, each opening its page. */
export function ExpenseTable({ list, label, showBranch }: { list: Expense[]; label: string; showBranch?: (branchId: string) => string }) {
  return (
    <TableWrap label={label}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{ex.colNumber}</th>
            {showBranch && <th scope="col">{ex.colBranch}</th>}
            <th scope="col">{ex.colDate}</th>
            <th scope="col">{ex.colWhat}</th>
            <th scope="col">{ex.colCategory}</th>
            <th scope="col" className="num">
              {ex.colAmount}
            </th>
            <th scope="col">{ex.colStatus}</th>
            <th scope="col">{ex.colBy}</th>
          </tr>
        </thead>
        <tbody>
          {list.map((e) => (
            <tr key={e.expenseId}>
              <td className="nowrap">
                <Link to={paths.adminExpense(e.expenseId)} aria-label={ex.open(e.number)}>
                  {e.number}
                </Link>
              </td>
              {showBranch && <td>{showBranch(e.branchId)}</td>}
              <td className="nowrap">{dayWords(e.billDate)}</td>
              <td>
                {e.vendor}
                <div className="small muted">
                  {ex.kind[e.kind]} · {e.description}
                </div>
              </td>
              <td>{e.category.name}</td>
              <AmountCell e={e} />
              <td>
                <ExpenseBadge status={e.status} />
              </td>
              <td className="small">{e.createdBy.name}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

const VIEWS: ListView[] = ['ALL', 'MINE', ...STATUSES];

function BranchExpenses({ orgId, branchId, branchName }: { orgId: string; branchId: string; branchName: string }) {
  const { claims } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [view, setView] = useState<ListView>('ALL');
  // Opened from another page with a bill to raise (`?new=1&vendor=…&description=…&amount=…`).
  const [prefill] = useState(() => (params.get('new') === '1' ? { vendor: params.get('vendor') ?? '', description: params.get('description') ?? '', amount: params.get('amount') ?? '' } : undefined));
  const [adding, setAdding] = useState(!!prefill);
  const [done, setDone] = useState<string | null>(null);
  const list = useAsync(() => listExpenses(orgId, branchId, view), [orgId, branchId, view]);
  const maySubmit = can(claims, 'expenses.submit', orgId, branchId);
  const rows = list.data?.expenses ?? [];
  // Someone who sees only their own has no use for the lists by status.
  const views = list.data && !list.data.seesAll ? VIEWS.filter((v) => v === 'ALL' || STATUSES.includes(v as ExpenseStatus)) : VIEWS;
  return (
    <section className="section" aria-labelledby="branch-expenses">
      <div className="page-header-row">
        <h2 id="branch-expenses">{ex.listLabel}</h2>
        <div className="toolbar">
          {rows.length > 0 && <ExportMenu what={ex.exportList} build={() => listSheet(branchName, view, rows)} />}
          {maySubmit && (
            <button type="button" className="btn btn-filled" onClick={() => setAdding(true)}>
              <Icon name="plus" /> {ex.newExpense}
            </button>
          )}
        </div>
      </div>
      {done && <Notice tone="ok">{done}</Notice>}
      <div className="toolbar">
        <SelectField label={ex.show} value={view} onChange={setView} options={views.map((v) => ({ value: v, label: ex.views[v] }))} />
      </div>
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !rows.length ? (
        view === 'ALL' ? (
          <EmptyState icon="payments" title={ex.empty} message={ex.emptyHint} />
        ) : (
          <p className="muted">{ex.emptyView}</p>
        )
      ) : (
        <ExpenseTable list={rows} label={ex.listLabel} />
      )}
      {adding && maySubmit && (
        <ExpenseDialog
          orgId={orgId}
          branchId={branchId}
          prefill={prefill}
          onClose={() => setAdding(false)}
          onSaved={(r, sent) => {
            setDone(sent ? ex.submitted(r.number) : ex.saved(r.number));
            list.reload();
            if (sent) return;
            navigate(paths.adminExpense(r.expenseId));
          }}
        />
      )}
    </section>
  );
}

/** Waiting for the person's decision, at every branch they approve at (never their own). */
function ToApprove({ orgId }: { orgId: string }) {
  const { branches } = useWorkspace();
  const list = useAsync(() => expensesToApprove(orgId), [orgId]);
  const nameOf = (id: string) => branches.find((b) => b.id === id)?.name ?? id;
  return (
    <section className="section" aria-labelledby="to-approve">
      <h2 id="to-approve">{ex.toApprove}</h2>
      <p className="muted">{ex.toApproveHint}</p>
      {list.loading && !list.data ? (
        <SkeletonRows rows={2} />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !list.data?.length ? (
        <p className="muted">{ex.noneToApprove}</p>
      ) : (
        <ExpenseTable list={list.data} label={ex.toApprove} showBranch={nameOf} />
      )}
    </section>
  );
}

export function ExpensesPage() {
  const { org, myBranches } = useWorkspace();
  const { claims } = useAuth();
  if (!org) return <NoOrgState />;
  const approves = can(claims, 'expenses.approve', org.id);
  return (
    <>
      <header className="page-header">
        <PageTitle>{ex.nav}</PageTitle>
        <p className="muted">{ex.intro}</p>
      </header>
      {approves && <ToApprove orgId={org.id} />}
      <NeedBranch>{(branchId) => <BranchExpenses key={branchId} orgId={org.id} branchId={branchId} branchName={myBranches.find((b) => b.id === branchId)?.name ?? ''} />}</NeedBranch>
    </>
  );
}
