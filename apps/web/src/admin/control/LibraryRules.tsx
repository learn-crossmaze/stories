import { useState } from 'react';

import type { Branch } from '../../data/org';
import { libraryRules, type LibraryRules, setBranchLibraryRules, setLibraryRules } from '../../data/roles';
import { money, toMinor } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { Dialog, DialogActions, FormError, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { OverrideField, SourceBadge, sourceOf } from '../components/override';
import { useWorkspace } from '../Workspace';
import { RefundLimitSection } from './RefundLimit';
import { useScopedBranches, useSettingsScope } from './scope';

// Master Control → Library rules: the organization's rules that were only standard values in code (how long a
// reserved book waits, when a deposit adjustment needs a second person), and the branches that keep their own
// (docs/DECISIONS.md D31); below them, when a refund needs a second person (RefundLimit.tsx, D40). Server: functions/src/organization/libraryRules.ts.

const holdError = (n: number) => (Number.isInteger(n) && n >= 1 && n <= 336 ? undefined : ct.holdHoursError);
const thresholdError = (minor: number) => (Number.isFinite(minor) && minor >= 0 ? undefined : ct.thresholdError);

function Form({ orgId, rules, defaults, onSaved }: { orgId: string; rules: LibraryRules; defaults: LibraryRules; onSaved: () => void }) {
  const [hold, setHold] = useState(String(rules.reservationHoldHours));
  const [threshold, setThreshold] = useState(String(rules.makerCheckerThresholdMinor / 100));
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const holdN = Number(hold);
  const thresholdMinor = toMinor(threshold || '0');
  const errors = { hold: holdError(holdN), threshold: thresholdError(thresholdMinor) };
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    setSaved(false);
    if (errors.hold || errors.threshold) return;
    await setLibraryRules(orgId, { reservationHoldHours: holdN, makerCheckerThresholdMinor: thresholdMinor });
    setSaved(true);
    onSaved();
  });
  return (
    <form onSubmit={submit} noValidate>
      <section className="card">
        <TextField label={ct.holdHours} type="number" value={hold} onChange={setHold} hint={ct.holdHoursHint(defaults.reservationHoldHours)} error={touched ? errors.hold : undefined} />
        <TextField label={ct.threshold} type="number" value={threshold} onChange={setThreshold} hint={ct.thresholdHint} error={touched ? errors.threshold : undefined} />
        <FormError error={error} />
        {saved && <Notice tone="ok">{ct.rulesSaved}</Notice>}
        <button type="submit" className="btn btn-filled" disabled={busy}>
          {busy ? t.saving : t.save}
        </button>
      </section>
    </form>
  );
}

type Own = Partial<LibraryRules>;

/** One branch's rules: each its own value or the organization's. */
function BranchDialog({ orgId, branch, org, own, onClose, onSaved }: { orgId: string; branch: Branch; org: LibraryRules; own: Own; onClose: () => void; onSaved: () => void }) {
  const [holdOwn, setHoldOwn] = useState(own.reservationHoldHours !== undefined);
  const [thresholdOwn, setThresholdOwn] = useState(own.makerCheckerThresholdMinor !== undefined);
  const [hold, setHold] = useState(String(own.reservationHoldHours ?? org.reservationHoldHours));
  const [threshold, setThreshold] = useState(String((own.makerCheckerThresholdMinor ?? org.makerCheckerThresholdMinor) / 100));
  const [touched, setTouched] = useState(false);
  const holdN = Number(hold);
  const thresholdMinor = toMinor(threshold || '0');
  const errors = { hold: holdOwn ? holdError(holdN) : undefined, threshold: thresholdOwn ? thresholdError(thresholdMinor) : undefined };
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.hold || errors.threshold) return;
    await setBranchLibraryRules(orgId, branch.id, {
      reservationHoldHours: holdOwn ? holdN : null,
      makerCheckerThresholdMinor: thresholdOwn ? thresholdMinor : null,
    });
    onSaved();
    onClose();
  });
  return (
    <Dialog title={ct.rulesAt(branch.name)} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        <OverrideField label={ct.holdHours} own={holdOwn} onOwn={setHoldOwn} orgText={ct.hours(org.reservationHoldHours)} disabled={busy}>
          <TextField label={ct.holdHours} type="number" value={hold} onChange={setHold} error={touched ? errors.hold : undefined} />
        </OverrideField>
        <OverrideField label={ct.threshold} own={thresholdOwn} onOwn={setThresholdOwn} orgText={money(org.makerCheckerThresholdMinor)} disabled={busy}>
          <TextField label={ct.threshold} type="number" value={threshold} onChange={setThreshold} hint={ct.thresholdHint} error={touched ? errors.threshold : undefined} />
        </OverrideField>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

/** Each active branch's rules in use and where they come from. */
function BranchRules({ orgId, org, branches, own, onSaved }: { orgId: string; org: LibraryRules; branches: Branch[]; own: Record<string, Own>; onSaved: () => void }) {
  const [editing, setEditing] = useState<Branch | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  if (!branches.length) return null;
  const cell = (value: string, from: unknown) => (
    <>
      {value}
      <div>
        <SourceBadge from={sourceOf(from)} />
      </div>
    </>
  );
  return (
    <section className="section" aria-labelledby="rules-by-branch">
      <h2 id="rules-by-branch">{ct.byBranch}</h2>
      <p className="muted">{ct.byBranchIntro}</p>
      {saved && <Notice tone="ok">{saved}</Notice>}
      <TableWrap>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{ct.colBranch}</th>
              <th scope="col">{ct.holdHours}</th>
              <th scope="col">{ct.threshold}</th>
              <th scope="col">
                <span className="sr-only">{ct.actionsCol}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {branches.map((b) => {
              const mine = own[b.id] ?? {};
              return (
                <tr key={b.id}>
                  <td>{b.name}</td>
                  <td>{cell(ct.hours(mine.reservationHoldHours ?? org.reservationHoldHours), mine.reservationHoldHours)}</td>
                  <td>{cell(money(mine.makerCheckerThresholdMinor ?? org.makerCheckerThresholdMinor), mine.makerCheckerThresholdMinor)}</td>
                  <td className="cell-actions">
                    <button type="button" className="btn btn-text" onClick={() => setEditing(b)} aria-label={`${ct.change}: ${b.name}`}>
                      {ct.change}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
      {editing && (
        <BranchDialog
          orgId={orgId}
          branch={editing}
          org={org}
          own={own[editing.id] ?? {}}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setSaved(ct.savedFor(editing.name));
            onSaved();
          }}
        />
      )}
    </section>
  );
}

export function LibraryRulesPage() {
  const { org, branches } = useWorkspace();
  // In Master Control set to one branch: that branch's own rules only, never the organisation's form.
  const { branchId } = useSettingsScope();
  const shown = useScopedBranches(branches.filter((b) => b.status === 'ACTIVE'));
  const data = useAsync(() => (org ? libraryRules(org.id) : Promise.resolve(null)), [org?.id]);
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{ct.rulesTitle}</PageTitle>
        <p className="muted">{ct.rulesIntro}</p>
      </header>
      {data.loading ? (
        <SkeletonRows />
      ) : data.error || !data.data ? (
        <ErrorState message={data.error ?? ''} onRetry={data.reload} />
      ) : (
        <>
          {!branchId && <Form key={org.id} orgId={org.id} rules={data.data.rules} defaults={data.data.defaults} onSaved={data.reload} />}
          <BranchRules orgId={org.id} org={data.data.rules} branches={shown} own={data.data.branches ?? {}} onSaved={data.reload} />
          <RefundLimitSection orgId={org.id} branches={shown} />
        </>
      )}
    </>
  );
}
