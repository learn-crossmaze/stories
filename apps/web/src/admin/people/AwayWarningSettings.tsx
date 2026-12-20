// HR settings → Leave: the share of staff away on one day above which leave approvals warn (docs/DECISIONS.md D44),
// the organization's and each branch's own (D31).
import { useState } from 'react';

import { AWAY_WARN_PERCENT, awayWarning, setAwayWarning } from '../../data/leave';
import type { Branch } from '../../data/org';
import { ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { ht } from '../../strings/hr';
import { Dialog, DialogActions, FormError, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { OverrideField, SourceBadge, sourceOf } from '../components/override';
import { useWorkspace } from '../Workspace';

const valid = (v: string) => /^\d{1,3}$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 100;

/** The organization's share (branch null) or one branch's own. */
function ShareDialog({ orgId, branch, own, orgValue, onClose, onSaved }: { orgId: string; branch: Branch | null; own: number | null; orgValue: number; onClose: () => void; onSaved: () => void }) {
  const [mine, setMine] = useState(own !== null);
  const [value, setValue] = useState(String(own ?? orgValue));
  const [touched, setTouched] = useState(false);
  const bad = (branch === null || mine) && !valid(value);
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (bad) return;
    await setAwayWarning(orgId, branch?.id ?? null, branch === null || mine ? Number(value) : null);
    onSaved();
    onClose();
  });
  const field = <TextField label={ht.awayWarningLabel} value={value} onChange={setValue} type="number" error={touched && bad ? ht.awayWarningInvalid : undefined} />;
  return (
    <Dialog title={branch ? ht.awayWarningAt(branch.name) : ht.awayWarningOrg} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        {branch ? (
          <OverrideField label={ht.awayWarningLabel} own={mine} onOwn={setMine} orgText={ht.awayWarningValue(orgValue)} disabled={busy}>
            {field}
          </OverrideField>
        ) : (
          field
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

export function AwayWarningSection({ orgId }: { orgId: string }) {
  const { branches } = useWorkspace();
  const shares = useAsync(() => awayWarning(orgId), [orgId]);
  const [editing, setEditing] = useState<Branch | 'org' | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const active = branches.filter((b) => b.status === 'ACTIVE');
  const orgValue = shares.data?.org ?? AWAY_WARN_PERCENT;
  return (
    <section className="section" aria-labelledby="away-warning">
      <h2 id="away-warning">{ht.awayWarningTitle}</h2>
      <p className="muted">{ht.awayWarningIntro}</p>
      {saved && <Notice tone="ok">{saved}</Notice>}
      {shares.loading ? (
        <SkeletonRows rows={2} />
      ) : shares.error || !shares.data ? (
        <ErrorState message={shares.error ?? t.errorGeneric} onRetry={shares.reload} />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ct.colBranch}</th>
                <th scope="col">{ht.awayWarningLabel}</th>
                <th scope="col">
                  <span className="sr-only">{ct.actionsCol}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">{ht.awayWarningOrg}</th>
                <td>{shares.data.org === null ? ht.awayWarningStandard(AWAY_WARN_PERCENT) : ht.awayWarningValue(shares.data.org)}</td>
                <td className="cell-actions">
                  <button type="button" className="btn btn-text" onClick={() => setEditing('org')} aria-label={`${ct.change}: ${ht.awayWarningOrg}`}>
                    {ct.change}
                  </button>
                </td>
              </tr>
              {active.map((b) => {
                const own = shares.data?.branches[b.id];
                return (
                  <tr key={b.id}>
                    <th scope="row">{b.name}</th>
                    <td>
                      {ht.awayWarningValue(own ?? orgValue)}
                      <div>
                        <SourceBadge from={sourceOf(own)} />
                      </div>
                    </td>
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
      )}
      {editing && (
        <ShareDialog
          orgId={orgId}
          branch={editing === 'org' ? null : editing}
          own={editing === 'org' ? (shares.data?.org ?? null) : (shares.data?.branches[editing.id] ?? null)}
          orgValue={orgValue}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setSaved(editing === 'org' ? ht.awayWarningSaved : ct.savedFor(editing.name));
            shares.reload();
          }}
        />
      )}
    </section>
  );
}
