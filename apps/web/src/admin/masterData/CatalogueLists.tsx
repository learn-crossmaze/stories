import { useId, useState } from 'react';

import { command } from '../../data/api';
import { listRefs, type RefItem } from '../../data/catalogue';
import { PageTitle } from '../../shared/pageTitle';
import { useAsync } from '../../shared/useAsync';
import { ErrorState, SkeletonRows, StatusBadge } from '../../shared/ui';
import { t } from '../../strings';
import { lt } from '../../strings/library';
import { mcx } from '../../strings/masterControl';
import { useCanEditCatalogue } from '../catalogue/Catalogue';
import { ConfirmWithReason, Dialog, DialogActions, FormError, TextField, useSubmit } from '../components/Dialog';
import { TabPanel, Tabs } from '../components/kit';

// Master data → Catalogue lists (D95): the authors, publishers and categories books are filed under, shared by every
// branch (they belong to head office, as the catalogue does: the server checks it on every change).

type RefKind = 'authors' | 'publishers' | 'categories';

export function CatalogueListsPage() {
  const canEdit = useCanEditCatalogue();
  const [kind, setKind] = useState<RefKind>('authors');
  const tabsId = useId();
  const items = useAsync(() => listRefs(kind), [kind]);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<RefItem | null>(null);
  const [archiving, setArchiving] = useState<RefItem | null>(null);
  const add = useSubmit(async () => {
    if (name.trim().length < 2) return;
    await command(`${kind}-create`, { name: name.trim() });
    setName('');
    items.reload();
  });
  return (
    <>
      <header className="page-header">
        <PageTitle>{mcx.listsTitle}</PageTitle>
        <p className="muted">{mcx.listsIntro}</p>
      </header>
      <Tabs idBase={tabsId} tabs={(['authors', 'publishers', 'categories'] as const).map((k) => ({ value: k, label: mcx.listKinds[k] }))} value={kind} onChange={setKind} />
      <TabPanel idBase={tabsId} value={kind}>
        {canEdit && (
          <>
            <form onSubmit={add.submit} className="inline-form">
              <TextField label={lt.refName} value={name} onChange={setName} />
              <button type="submit" className="btn btn-filled" disabled={add.busy || name.trim().length < 2}>
                {mcx.listAdd(mcx.listKinds[kind])}
              </button>
            </form>
            <FormError error={add.error} />
          </>
        )}
        {items.error ? (
          <ErrorState message={items.error} onRetry={items.reload} />
        ) : items.loading ? (
          <SkeletonRows rows={3} />
        ) : !items.data?.length ? (
          <p className="muted">{mcx.listNone}</p>
        ) : (
          <ul className="plain-list">
            {items.data.map((i) => (
              <li key={i.id}>
                <span>{i.name}</span>
                <StatusBadge status={i.status} />
                {canEdit && i.status === 'ACTIVE' && (
                  <span className="cell-actions">
                    <button type="button" className="btn btn-text" onClick={() => setRenaming(i)} aria-label={mcx.listRename(i.name)}>
                      {t.rename}
                    </button>
                    <button type="button" className="btn btn-text" onClick={() => setArchiving(i)} aria-label={mcx.listArchive(i.name)}>
                      {mcx.listRetire}
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </TabPanel>
      {renaming && <RenameDialog kind={kind} item={renaming} onClose={() => setRenaming(null)} onSaved={items.reload} />}
      {archiving && (
        <ConfirmWithReason
          title={mcx.listArchive(archiving.name)}
          body={mcx.listArchiveAsk(archiving.name)}
          confirmLabel={mcx.listRetire}
          onClose={() => setArchiving(null)}
          onConfirm={async (reason) => {
            await command(`${kind}-archive`, { id: archiving.id, reason });
            items.reload();
            setArchiving(null);
          }}
        />
      )}
    </>
  );
}

function RenameDialog({ kind, item, onClose, onSaved }: { kind: RefKind; item: RefItem; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(item.name);
  const { busy, error, submit } = useSubmit(async () => {
    await command(`${kind}-rename`, { id: item.id, name: name.trim() });
    onSaved();
    onClose();
  });
  return (
    <Dialog title={mcx.listRename(item.name)} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <TextField label={lt.refName} value={name} onChange={setName} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </form>
    </Dialog>
  );
}
