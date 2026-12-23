import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { command } from '../../data/api';
import { label } from '../../data/common';
import { listLocations, type Location } from '../../data/inventory';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { useAsync } from '../../shared/useAsync';
import { EmptyState, ErrorState, Icon, NoOrgState, SkeletonRows, StatusBadge } from '../../shared/ui';
import { t } from '../../strings';
import { lt } from '../../strings/library';
import { mcx } from '../../strings/masterControl';
import { Dialog, DialogActions, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import type { LabelData } from '../components/labelsLink';
import { useWorkspace } from '../Workspace';

// Master data → Shelves (D95): where copies are kept at the branch the person is working at (shelves, displays,
// desks, back rooms), with a label for each to scan on Shelve books. Those who may look copies up see the list; those
// who keep them add and retire shelves (the server checks copies.manage at the branch).

export function ShelvesPage() {
  const { claims } = useAuth();
  const { org, branch } = useWorkspace();
  const orgId = org?.id ?? '';
  const branchId = branch?.id ?? '';
  const locations = useAsync(() => (orgId && branchId ? listLocations(orgId, branchId) : Promise.resolve([] as Location[])), [orgId, branchId]);
  const [adding, setAdding] = useState(false);
  const [retiring, setRetiring] = useState<Location | null>(null);
  if (!org) return <NoOrgState />;
  if (!branch) return <EmptyState page icon="shelves" title={mcx.shelvesTitle} message={t.noBranchMessage} />;
  const manage = can(claims, 'copies.manage', orgId, branchId);
  const active = (locations.data ?? []).filter((l) => l.status === 'ACTIVE');
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <PageTitle>{mcx.shelvesTitle}</PageTitle>
          <p className="muted">{mcx.shelvesIntro}</p>
        </div>
        <div className="row">
          {/* A label per shelf, holding its code: scanned on Shelve books, it picks the shelf. */}
          {active.length > 0 && (
            <Link className="btn btn-text" to={paths.adminLabels} state={{ labels: active.map((l): LabelData => ({ barcode: l.code, title: l.label })) }}>
              {lt.shelfLabels}
            </Link>
          )}
          {manage && (
            <button type="button" className="btn btn-outlined" onClick={() => setAdding(true)}>
              <Icon name="plus" /> {lt.newLocation}
            </button>
          )}
        </div>
      </header>
      {locations.error ? (
        <ErrorState message={locations.error} onRetry={locations.reload} />
      ) : locations.loading ? (
        <SkeletonRows rows={4} />
      ) : !locations.data?.length ? (
        <p className="muted">{lt.refEmpty}</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{mcx.shelfCode}</th>
                <th scope="col">{mcx.shelfLabel}</th>
                <th scope="col">{mcx.shelfKind}</th>
                <th scope="col">{mcx.shelfStatus}</th>
                {manage && (
                  <th scope="col">
                    <span className="sr-only">{mcx.shelfActions}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {locations.data.map((l) => (
                <tr key={l.id}>
                  <td className="mono">{l.code}</td>
                  <td>{l.label}</td>
                  <td>{label(l.kind)}</td>
                  <td>
                    <StatusBadge status={l.status} />
                  </td>
                  {manage && (
                    <td>
                      {l.status === 'ACTIVE' && (
                        <button type="button" className="btn btn-text" onClick={() => setRetiring(l)}>
                          {mcx.shelfArchive(l.code)}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <LocationDialog orgId={orgId} branchId={branchId} onClose={() => setAdding(false)} onSaved={locations.reload} />}
      {retiring && (
        <RetireDialog
          code={retiring.code}
          onClose={() => setRetiring(null)}
          onConfirm={async () => {
            await command('locations-archive', { orgId, branchId, locationId: retiring.id });
            locations.reload();
          }}
        />
      )}
    </>
  );
}

/** "Retire shelf A-03?": copies on it stay until shelved again; it can't be chosen for new ones. */
function RetireDialog({ code, onClose, onConfirm }: { code: string; onClose: () => void; onConfirm: () => Promise<void> }) {
  const { busy, error, submit } = useSubmit(async () => {
    await onConfirm();
    onClose();
  });
  return (
    <Dialog title={mcx.shelfArchive(code)} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <p>{mcx.shelfArchiveAsk(code)}</p>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={mcx.shelfArchive(code)} onCancel={onClose} danger />
      </form>
    </Dialog>
  );
}

/** A new shelf, display, desk or back room at the branch. */
export function LocationDialog({ orgId, branchId, onClose, onSaved }: { orgId: string; branchId: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: '', label: '', kind: 'SHELF' as 'SHELF' | 'DISPLAY' | 'DESK' | 'BACKROOM' });
  const { busy, error, submit } = useSubmit(async () => {
    await command('locations-create', { orgId, branchId, ...f, code: f.code.trim() });
    onSaved();
    onClose();
  });
  return (
    <Dialog title={lt.newLocation} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <TextField label={lt.code} value={f.code} onChange={(code) => setF({ ...f, code })} hint={`e.g. A-03-2. ${lt.locationCodeAuto}`} />
        <TextField label={lt.labelText} value={f.label} onChange={(l) => setF({ ...f, label: l })} hint="e.g. Children · bay 3 · shelf 2" />
        <SelectField
          label={lt.kind}
          value={f.kind}
          onChange={(kind) => setF({ ...f, kind })}
          options={['SHELF', 'DISPLAY', 'DESK', 'BACKROOM'].map((k) => ({ value: k as typeof f.kind, label: label(k) }))}
        />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.create} onCancel={onClose} />
      </form>
    </Dialog>
  );
}
