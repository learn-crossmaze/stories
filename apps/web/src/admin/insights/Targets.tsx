// Master Control → Branch targets (docs/INSIGHTS.md): what each branch aims for in a month, measured on the
// Dashboard's Branches side by side and in the monthly report. Owners with every branch set them
// (`targets.manage`); server: functions/src/insights/targets.ts.
import { useState } from 'react';

import { branchTargets, NO_TARGETS, setTargets, type Targets } from '../../data/insights';
import type { Branch } from '../../data/org';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { rt } from '../../strings/insights';
import { Dialog, DialogActions, Form, FormError, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useScopedBranches } from '../control/scope';
import { useWorkspace } from '../Workspace';

type Field = keyof Targets;
const MAX: Record<Field, number> = { newMembers: 100_000, renewalRate: 100, issues: 1_000_000 };

/** A target as typed: empty for none, else a whole number within its range (the server checks the same). */
export function parseTarget(text: string, field: Field): { value: number | null; error?: string } {
  const v = text.trim();
  if (!v) return { value: null };
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > MAX[field]) return { value: null, error: field === 'renewalRate' ? rt.targetRateError : rt.targetWholeError };
  return { value: n };
}

const asText = (v: number | null) => (v === null ? '' : String(v));

function TargetsDialog({ orgId, branch, targets, onClose, onSaved }: { orgId: string; branch: Branch; targets: Targets; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState<Record<Field, string>>({ newMembers: asText(targets.newMembers), renewalRate: asText(targets.renewalRate), issues: asText(targets.issues) });
  const [touched, setTouched] = useState(false);
  const parsed = {
    newMembers: parseTarget(text.newMembers, 'newMembers'),
    renewalRate: parseTarget(text.renewalRate, 'renewalRate'),
    issues: parseTarget(text.issues, 'issues'),
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(parsed).some((p) => p.error)) return;
    await setTargets(orgId, branch.id, { newMembers: parsed.newMembers.value, renewalRate: parsed.renewalRate.value, issues: parsed.issues.value });
    onSaved();
    onClose();
  });
  const field = (key: Field, label: string, hint?: string) => (
    <TextField
      label={label}
      name={key}
      type="number"
      value={text[key]}
      onChange={(v) => setText((x) => ({ ...x, [key]: v }))}
      hint={hint}
      error={touched ? parsed[key].error : undefined}
      disabled={busy}
    />
  );
  return (
    <Dialog title={rt.targetsAt(branch.name)} onClose={onClose} busy={busy}>
      <Form issues={issues} onSubmit={submit}>
        {field('newMembers', rt.targetNewMembers)}
        {field('issues', rt.targetIssues)}
        {field('renewalRate', rt.targetRenewalRate, rt.targetRenewalHint)}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

export function TargetsPage() {
  const { org, branches } = useWorkspace();
  const data = useAsync(() => (org ? branchTargets(org.id) : Promise.resolve(null)), [org?.id]);
  const [editing, setEditing] = useState<Branch | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  // In Master Control set to one branch: that branch's targets alone.
  const active = useScopedBranches(branches.filter((b) => b.status === 'ACTIVE'));
  if (!org) return <NoOrgState />;
  const show = (v: number | null, pct = false) => (v === null ? rt.noTarget : pct ? `${v}%` : String(v));
  return (
    <>
      <header className="page-header">
        <PageTitle>{rt.navTargets}</PageTitle>
        <p className="muted">{rt.targetsPageIntro}</p>
      </header>
      {saved && <Notice tone="ok">{saved}</Notice>}
      {data.loading && !data.data ? (
        <SkeletonRows />
      ) : data.error || !data.data ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : !active.length ? (
        <p className="muted">{rt.noActiveBranches}</p>
      ) : (
        <TableWrap label={rt.navTargets}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{rt.colBranch}</th>
                <th scope="col" className="num">
                  {rt.targetNewMembers}
                </th>
                <th scope="col" className="num">
                  {rt.targetIssues}
                </th>
                <th scope="col" className="num">
                  {rt.targetRenewalRate}
                </th>
                <th scope="col">
                  <span className="sr-only">{rt.change}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {active.map((b) => {
                const mine = data.data?.[b.id] ?? NO_TARGETS;
                return (
                  <tr key={b.id}>
                    <th scope="row">{b.name}</th>
                    <td className="num">{show(mine.newMembers)}</td>
                    <td className="num">{show(mine.issues)}</td>
                    <td className="num">{show(mine.renewalRate, true)}</td>
                    <td className="cell-actions">
                      <button type="button" className="btn btn-text" onClick={() => setEditing(b)} aria-label={`${rt.change}: ${b.name}`}>
                        {rt.change}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && (
        <TargetsDialog
          orgId={org.id}
          branch={editing}
          targets={data.data?.[editing.id] ?? NO_TARGETS}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setSaved(rt.targetsSaved(editing.name));
            data.reload();
          }}
        />
      )}
    </>
  );
}
