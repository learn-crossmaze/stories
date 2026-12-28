// Members → Member discounts (docs/INVOICES.md §6): the organization's fixed list of discounts staff may give when they
// sell a plan (a percentage or an amount, for some plans or all, between two dates), the amount above which one needs a
// second person, and the discounts given on plans paid for, by month, branch and discount, with their export. Those who
// keep the list (`discounts.manage`) change it; those who approve discounts see it and the reports. Server:
// functions/src/billing/discounts.ts.
import { useId, useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { branchScope } from '../../auth/claims';
import { listPlans } from '../../data/billing';
import { type Discount, type DiscountInput, type DiscountKind, discountReport, listDiscounts, saveDiscount, saveDiscountLimit, setDiscountStatus } from '../../data/invoices';
import { monthIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { iv } from '../../strings/invoices';
import { paiseOf, paiseOrZero, rupeeText } from '../cash/parts';
import { Dialog, DialogActions, Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { Notice, TabPanel, Tabs } from '../components/kit';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';

const StatusBadge = makeStatusBadge<string>({ ACTIVE: 'ok', ARCHIVED: 'muted' }, (s) => iv.statuses[s as Discount['status']] ?? s);

function DiscountDialog({ orgId, discount, onClose, onSaved }: { orgId: string; discount: Discount | null; onClose: () => void; onSaved: () => void }) {
  const plans = useAsync(() => listPlans(orgId), [orgId]);
  const [name, setName] = useState(discount?.name ?? '');
  const [kind, setKind] = useState<DiscountKind>(discount?.kind ?? 'PERCENT');
  const [percent, setPercent] = useState(discount?.percent ? String(discount.percent) : '');
  const [amount, setAmount] = useState(rupeeText(discount?.amountMinor));
  const [planIds, setPlanIds] = useState<string[]>(discount?.planIds ?? []);
  const [validFrom, setValidFrom] = useState(discount?.validFrom ?? '');
  const [validTo, setValidTo] = useState(discount?.validTo ?? '');
  const [note, setNote] = useState(discount?.note ?? '');
  const [touched, setTouched] = useState(false);
  const pct = Number(percent);
  const amountMinor = paiseOf(amount);
  const errors = {
    name: name.trim().length < 2 ? iv.discountNameHint : undefined,
    percent: kind === 'PERCENT' && !(Number.isInteger(pct) && pct >= 1 && pct <= 100) ? iv.percentError : undefined,
    amount: kind === 'AMOUNT' && (amountMinor === null || amountMinor < 100) ? iv.amountError : undefined,
    validTo: validFrom && validTo && validTo < validFrom ? iv.datesError : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const input: DiscountInput = {
      discountId: discount?.id ?? null,
      name: name.trim(),
      kind,
      percent: kind === 'PERCENT' ? pct : null,
      amountMinor: kind === 'AMOUNT' ? amountMinor : null,
      planIds,
      validFrom: validFrom || null,
      validTo: validTo || null,
      note: note.trim(),
    };
    await saveDiscount(orgId, input);
    onSaved();
    onClose();
  });
  const active = (plans.data ?? []).filter((p) => p.status === 'ACTIVE' || planIds.includes(p.id));
  return (
    <Dialog title={discount ? iv.editDiscount(discount.name) : iv.newDiscount} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="name" label={iv.discountName} hint={iv.discountNameHint} value={name} onChange={setName} error={touched ? errors.name : undefined} />
        <SelectField
          name="kind"
          label={iv.kind}
          value={kind}
          onChange={setKind}
          options={[
            { value: 'PERCENT', label: iv.kinds.PERCENT },
            { value: 'AMOUNT', label: iv.kinds.AMOUNT },
          ]}
        />
        {kind === 'PERCENT' ? (
          <TextField name="percent" label={iv.percent} type="number" value={percent} onChange={setPercent} error={touched ? errors.percent : undefined} />
        ) : (
          <TextField name="amountMinor" label={iv.amount} value={amount} onChange={setAmount} error={touched ? errors.amount : undefined} />
        )}
        <fieldset>
          <legend>{iv.plans}</legend>
          <p className="muted small">{iv.plansHint}</p>
          {plans.loading ? (
            <SkeletonRows rows={2} />
          ) : (
            active.map((p) => (
              <label key={p.id} className="check">
                <input type="checkbox" checked={planIds.includes(p.id)} onChange={(e) => setPlanIds((ids) => (e.target.checked ? [...ids, p.id] : ids.filter((x) => x !== p.id)))} /> {p.name}
              </label>
            ))
          )}
        </fieldset>
        <TextField name="validFrom" label={iv.validFrom} hint={iv.validHint} type="date" value={validFrom} onChange={setValidFrom} />
        <TextField name="validTo" label={iv.validTo} type="date" value={validTo} onChange={setValidTo} error={touched ? errors.validTo : undefined} />
        <TextField name="note" label={iv.note} value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function LimitForm({ orgId, value, standard, onSaved }: { orgId: string; value: number; standard: number; onSaved: () => void }) {
  const [text, setText] = useState(String(value / 100));
  const [saved, setSaved] = useState(false);
  const minor = paiseOrZero(text);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setSaved(false);
    if (minor === null) return;
    await saveDiscountLimit(orgId, minor);
    setSaved(true);
    onSaved();
  });
  return (
    <section className="card" aria-labelledby="discount-limit">
      <h2 id="discount-limit">{iv.limitTitle}</h2>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="approvalAboveMinor" label={iv.limit} hint={iv.limitHint(money(standard))} value={text} onChange={setText} error={minor === null ? iv.limitError : undefined} />
        <div className="span-2">
          <FormError error={error} />
          {saved && <Notice tone="ok">{iv.limitSaved}</Notice>}
          <button type="submit" className="btn btn-filled" disabled={busy}>
            {busy ? t.saving : iv.saveLimit}
          </button>
        </div>
      </Form>
    </section>
  );
}

function DiscountList({ orgId }: { orgId: string }) {
  const data = useAsync(() => listDiscounts(orgId), [orgId]);
  const plans = useAsync(() => listPlans(orgId), [orgId]);
  const [editing, setEditing] = useState<Discount | 'NEW' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const action = useAction();
  const d = data.data;
  if (data.loading && !d) return <SkeletonRows />;
  if (!d) return <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />;
  const planName = (id: string) => plans.data?.find((p) => p.id === id)?.name ?? id;
  const plansText = (x: Discount) => (x.planIds.length ? (x.planIds.length <= 2 ? x.planIds.map(planName).join(', ') : iv.nPlans(x.planIds.length)) : iv.everyPlan);
  return (
    <>
      {d.canManage ? (
        <LimitForm key={d.approvalAboveMinor} orgId={orgId} value={d.approvalAboveMinor} standard={d.standardApprovalAboveMinor} onSaved={data.reload} />
      ) : (
        <p className="muted">{iv.limitReadOnly(money(d.approvalAboveMinor))}</p>
      )}
      {d.canManage && (
        <div className="toolbar">
          <button type="button" className="btn btn-filled" onClick={() => setEditing('NEW')}>
            {iv.newDiscount}
          </button>
        </div>
      )}
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={action.error} />
      {!d.discounts.length ? (
        <EmptyState icon="payments" title={iv.discountsEmpty} message={iv.discountsEmptyHint} />
      ) : (
        <TableWrap label={iv.discountsTitle}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{iv.colName}</th>
                <th scope="col">{iv.colOff}</th>
                <th scope="col">{iv.colPlans}</th>
                <th scope="col">{iv.colValid}</th>
                <th scope="col">{iv.colStatus}</th>
                {d.canManage && (
                  <th scope="col">
                    <span className="sr-only">{iv.colActions}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {d.discounts.map((x) => (
                <tr key={x.id}>
                  <td>
                    {x.name}
                    {x.note && <div className="small muted">{x.note}</div>}
                  </td>
                  <td>{iv.offText(x, money)}</td>
                  <td>{plansText(x)}</td>
                  <td>{iv.fromTo(x.validFrom, x.validTo)}</td>
                  <td>
                    <StatusBadge status={x.status} />
                  </td>
                  {d.canManage && (
                    <td className="cell-actions">
                      <button type="button" className="btn btn-text" onClick={() => setEditing(x)} aria-label={iv.editDiscountLabel(x.name)}>
                        {t.edit}
                      </button>
                      <button
                        type="button"
                        className="btn btn-text"
                        disabled={action.busy}
                        aria-label={x.status === 'ACTIVE' ? iv.archiveOf(x.name) : iv.restoreOf(x.name)}
                        onClick={() =>
                          void action.run(async () => {
                            await setDiscountStatus(orgId, x.id, x.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE');
                            data.reload();
                          }, x.id)
                        }
                      >
                        {x.status === 'ACTIVE' ? iv.archive : iv.restore}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && (
        <DiscountDialog
          orgId={orgId}
          discount={editing === 'NEW' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setNotice(iv.discountSaved);
            data.reload();
          }}
        />
      )}
    </>
  );
}

const monthsBack = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 - n, 1));
  return d.toISOString().slice(0, 7);
};

function Report({ orgId }: { orgId: string }) {
  const { claims } = useAuth();
  const { branch, branchName } = useWorkspace();
  const seesAll = branchScope(claims, orgId) === 'ALL';
  const [to, setTo] = useState(monthIST());
  const [from, setFrom] = useState(monthsBack(monthIST(), 2));
  const [where, setWhere] = useState<'ALL' | 'BRANCH'>(seesAll ? 'ALL' : 'BRANCH');
  const branchId = where === 'BRANCH' ? (branch?.id ?? null) : null;
  const report = useAsync(() => (where === 'ALL' || branchId ? discountReport(orgId, from, to, branchId) : Promise.resolve(null)), [orgId, from, to, where, branchId]);
  const rows = report.data?.rows ?? [];
  const total = rows.reduce((a, r) => ({ count: a.count + r.count, offMinor: a.offMinor + r.offMinor, paidMinor: a.paidMinor + r.paidMinor }), { count: 0, offMinor: 0, paidMinor: 0 });
  return (
    <>
      <p className="muted">{iv.reportIntro}</p>
      <div className="toolbar">
        <label className="field-inline">
          {iv.from}
          <input type="month" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </label>
        <label className="field-inline">
          {iv.to}
          <input type="month" value={to} min={from} max={monthIST()} onChange={(e) => e.target.value && setTo(e.target.value)} />
        </label>
        {seesAll && branch && (
          <SelectField
            label={iv.branch}
            value={where}
            onChange={setWhere}
            options={[
              { value: 'ALL', label: iv.allBranches },
              { value: 'BRANCH', label: branch.name },
            ]}
          />
        )}
        {rows.length > 0 && (
          <div className="list-actions">
            <ExportMenu
              what={iv.reportWhat}
              build={() => ({
                baseName: exportName('discounts', where === 'ALL' ? 'all' : branch?.name, `${from}-${to}`),
                sheet: {
                  name: iv.reportWhat,
                  rows: [
                    [iv.month, iv.branch, iv.colName, iv.colGiven, iv.colOffTotal, iv.colPaid],
                    ...rows.map((r) => [r.month, branchName(r.branchId), r.name, r.count, inRupees(r.offMinor), inRupees(r.paidMinor)]),
                    [iv.totalRow, '', '', total.count, inRupees(total.offMinor), inRupees(total.paidMinor)],
                  ],
                  boldRows: [1, rows.length + 2],
                },
                count: rows.length,
              })}
            />
          </div>
        )}
      </div>
      {report.loading && !report.data ? (
        <SkeletonRows rows={4} />
      ) : report.error ? (
        <ErrorState message={report.error} onRetry={report.reload} />
      ) : !rows.length ? (
        <EmptyState icon="sheet" title={iv.reportEmpty} message="" />
      ) : (
        <TableWrap label={iv.reportWhat}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{iv.month}</th>
                <th scope="col">{iv.branch}</th>
                <th scope="col">{iv.colName}</th>
                <th scope="col" className="num">
                  {iv.colGiven}
                </th>
                <th scope="col" className="num">
                  {iv.colOffTotal}
                </th>
                <th scope="col" className="num">
                  {iv.colPaid}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.discountId}_${r.branchId}_${r.month}`}>
                  <td>{r.month}</td>
                  <td>{branchName(r.branchId)}</td>
                  <td>{r.name}</td>
                  <td className="num">{r.count}</td>
                  <td className="num">{money(r.offMinor)}</td>
                  <td className="num">{money(r.paidMinor)}</td>
                </tr>
              ))}
              <tr>
                <th scope="row" colSpan={3}>
                  {iv.totalRow}
                </th>
                <td className="num">{total.count}</td>
                <td className="num">{money(total.offMinor)}</td>
                <td className="num">{money(total.paidMinor)}</td>
              </tr>
            </tbody>
          </table>
        </TableWrap>
      )}
    </>
  );
}

export function DiscountsPage() {
  const { org } = useWorkspace();
  const [tab, setTab] = useState<'LIST' | 'REPORT'>('LIST');
  const tabsId = useId();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{iv.discountsTitle}</PageTitle>
        <p className="muted">{iv.discountsIntro}</p>
      </header>
      <Tabs
        idBase={tabsId}
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'LIST', label: iv.tabDiscounts },
          { value: 'REPORT', label: iv.tabReport },
        ]}
      />
      <TabPanel idBase={tabsId} value={tab}>
        {tab === 'LIST' ? <DiscountList orgId={org.id} /> : <Report orgId={org.id} />}
      </TabPanel>
    </>
  );
}
