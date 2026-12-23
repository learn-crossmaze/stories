// Master Control → Expense settings (docs/EXPENSES.md §7): the categories staff choose from (and those whose bills
// need no purchase order, like rent), how much a branch may approve (with a branch's own limit, docs/DECISIONS.md D31) and how many days ahead bills show as due soon. Server:
// functions/src/expenses/settings.ts.
import { useState } from 'react';

import { type ExpenseSettings, expenseSettings, saveBranchExpenseLimit, saveExpenseSettings } from '../../data/expenses';
import { money } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, Icon, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { ex } from '../../strings/expenses';
import { fi } from '../../strings/finance';
import { Dialog, DialogActions, Form, FormError, IssueAt, SelectField, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { OverrideField, SourceBadge } from '../components/override';
import { useWorkspace } from '../Workspace';
import { paiseOrZero } from '../cash/parts';

interface Row {
  key: string;
  id: string | null;
  name: string;
  active: boolean;
  noOrder: boolean;
}

const limitText = (minor: number) => (minor ? String(minor / 100) : '0');

function OrgForm({ orgId, settings, onSaved }: { orgId: string; settings: ExpenseSettings; onSaved: () => void }) {
  const [rows, setRows] = useState<Row[]>(() => settings.categories.map((c) => ({ key: c.id, id: c.id, name: c.name, active: c.active, noOrder: !!c.noOrder })));
  const [limit, setLimit] = useState(limitText(settings.limitMinor));
  const [dueSoon, setDueSoon] = useState(String(settings.dueSoonDays));
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const [added, setAdded] = useState(0);
  const names = rows.map((r) => r.name.trim().toLowerCase());
  const rowError = (r: Row, i: number) => (r.name.trim().length < 2 || names.indexOf(r.name.trim().toLowerCase()) !== i ? ex.categoryNameError : undefined);
  const limitMinor = paiseOrZero(limit);
  const errors = {
    rows: rows.some(rowError) ? ex.categoryNameError : undefined,
    inUse: rows.some((r) => r.active) ? undefined : ex.noneInUse,
    limit: limitMinor === null ? ex.limitError : undefined,
    dueSoon: /^\d{1,2}$/.test(dueSoon) && Number(dueSoon) <= 30 ? undefined : ex.dueSoonError,
  };
  const set = (i: number, change: Partial<Row>) => setRows((list) => list.map((r, j) => (j === i ? { ...r, ...change } : r)));
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    setSaved(false);
    if (Object.values(errors).some(Boolean)) return;
    await saveExpenseSettings(orgId, { categories: rows.map((r) => ({ id: r.id, name: r.name.trim(), active: r.active, noOrder: r.noOrder })), limitMinor: limitMinor!, dueSoonDays: Number(dueSoon) });
    setSaved(true);
    onSaved();
  });
  return (
    <section className="card" aria-labelledby="expense-org">
      <h2 id="expense-org">{ct.areas.expenses.title}</h2>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="limitMinor" label={ex.limit} hint={ex.limitHint} value={limit} onChange={setLimit} error={touched ? errors.limit : undefined} />
        <TextField name="dueSoonDays" label={ex.dueSoonDays} type="number" value={dueSoon} onChange={setDueSoon} error={touched ? errors.dueSoon : undefined} />
        <fieldset className="span-2">
          <legend>{ex.categories}</legend>
          <p className="muted small">{ex.categoriesHint}</p>
          <div className="checklist-editor">
            {rows.map((r, i) => (
              <div key={r.key} className="checklist-row checklist-row-4">
                <TextField label={ex.categoryName(i)} value={r.name} onChange={(name) => set(i, { name })} error={touched ? rowError(r, i) : undefined} />
                <label className="check">
                  <input type="checkbox" checked={r.active} onChange={(e) => set(i, { active: e.target.checked })} /> {ex.categoryInUse}
                </label>
                <label className="check">
                  <input type="checkbox" checked={r.noOrder} onChange={(e) => set(i, { noOrder: e.target.checked })} /> {fi.noOrderCategory}
                </label>
                {/* Only a category not saved yet can go: one saved may be on expenses already, so it is put out of use instead. */}
                {r.id === null ? (
                  <button type="button" className="btn btn-text" onClick={() => setRows((list) => list.filter((_, j) => j !== i))} aria-label={ex.removeCategory(r.name)}>
                    <Icon name="close" />
                  </button>
                ) : (
                  <span />
                )}
              </div>
            ))}
          </div>
          {touched && errors.inUse && <p className="field-error">{errors.inUse}</p>}
          <IssueAt name="categories" value={rows} />
          <button
            type="button"
            className="btn btn-outlined"
            onClick={() => {
              setRows((list) => [...list, { key: `new-${added}`, id: null, name: '', active: true, noOrder: false }]);
              setAdded((n) => n + 1);
            }}
          >
            <Icon name="plus" /> {ex.addCategory}
          </button>
        </fieldset>
        <div className="span-2">
          <FormError error={error} />
          {saved && <Notice tone="ok">{ex.settingsSaved}</Notice>}
          <button type="submit" className="btn btn-filled" disabled={busy}>
            {busy ? t.saving : ex.saveSettings}
          </button>
        </div>
      </Form>
    </section>
  );
}

function BranchLimitDialog({
  orgId,
  branch,
  own,
  orgLimit,
  onClose,
  onSaved,
}: {
  orgId: string;
  branch: { id: string; name: string };
  own: number | undefined;
  orgLimit: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [hasOwn, setHasOwn] = useState(own !== undefined);
  const [limit, setLimit] = useState(own !== undefined ? limitText(own) : limitText(orgLimit));
  const [touched, setTouched] = useState(false);
  const minor = paiseOrZero(limit);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (hasOwn && minor === null) return;
    await saveBranchExpenseLimit(orgId, branch.id, hasOwn ? minor : null);
    onSaved();
    onClose();
  });
  return (
    <Dialog title={ex.branchLimitTitle(branch.name)} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <OverrideField label={ex.branchLimitLabel} own={hasOwn} onOwn={setHasOwn} orgText={money(orgLimit)} disabled={busy}>
          <TextField name="limitMinor" label={ex.limit} hint={ex.limitHint} value={limit} onChange={setLimit} error={touched && minor === null ? ex.limitError : undefined} />
        </OverrideField>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

export function ExpenseSettingsPage() {
  const { org, branches } = useWorkspace();
  const data = useAsync(() => (org ? expenseSettings(org.id) : Promise.resolve(null)), [org?.id]);
  const [editing, setEditing] = useState<string | null>(null);
  const [filter, setFilter] = useState<'ALL' | 'OWN'>('ALL');
  if (!org) return <NoOrgState />;
  const d = data.data;
  const active = branches.filter((b) => b.status === 'ACTIVE');
  const shown = filter === 'OWN' && d ? active.filter((b) => d.branches[b.id]) : active;
  const editingBranch = active.find((b) => b.id === editing);
  return (
    <>
      <header className="page-header">
        <PageTitle>{ex.navSettings}</PageTitle>
        <p className="muted">{ex.settingsIntro}</p>
      </header>
      {data.loading && !d ? (
        <SkeletonRows />
      ) : !d ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : (
        <>
          <OrgForm key={JSON.stringify(d.settings)} orgId={org.id} settings={d.settings} onSaved={data.reload} />
          {active.length > 0 && (
            <section className="section" aria-labelledby="expense-branches">
              <h2 id="expense-branches">{ex.branchLimits}</h2>
              <p className="muted">{ex.branchLimitsIntro}</p>
              <div className="toolbar">
                <SelectField
                  label={ex.show}
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: 'ALL', label: ex.allBranchLimits },
                    { value: 'OWN', label: ex.ownBranchLimits },
                  ]}
                />
              </div>
              <TableWrap label={ex.branchLimits}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{ex.colBranch}</th>
                      <th scope="col" className="num">
                        {ex.colLimit}
                      </th>
                      <th scope="col">
                        <span className="sr-only">{ex.colActions}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((b) => {
                      const own = d.branches[b.id]?.limitMinor;
                      return (
                        <tr key={b.id}>
                          <td>{b.name}</td>
                          <td className="num">
                            {money(own ?? d.settings.limitMinor)} <SourceBadge from={own !== undefined ? 'branch' : 'org'} />
                          </td>
                          <td className="cell-actions">
                            <button type="button" className="btn btn-text" onClick={() => setEditing(b.id)} aria-label={ex.setLimit(b.name)}>
                              {t.edit}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            </section>
          )}
          {editingBranch && (
            <BranchLimitDialog
              orgId={org.id}
              branch={editingBranch}
              own={d.branches[editingBranch.id]?.limitMinor}
              orgLimit={d.settings.limitMinor}
              onClose={() => setEditing(null)}
              onSaved={data.reload}
            />
          )}
        </>
      )}
    </>
  );
}
