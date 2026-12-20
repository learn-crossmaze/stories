// Operations → Password vault (docs/VAULT.md, D82): a branch's passwords. Those who keep the vault add and change
// entries and choose who may see each; everyone sees the entries shared with them and can have one password shown at a
// time (the server records every showing and may ask for the second sign-in step first). The password is held only
// in this page's memory while it is on screen and copied in the browser; lists never carry it. Server:
// functions/src/vault.
import { useEffect, useId, useState } from 'react';
import { useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import {
  archiveEntry,
  type EntryInput,
  listEntries,
  MAX_PEOPLE,
  MAX_ROLES,
  MAX_VALUE,
  restoreEntry,
  saveEntry,
  showPassword,
  VAULT_KINDS,
  vaultChoices,
  type VaultEntry,
  type VaultKind,
  vaultReport,
} from '../../data/vault';
import { when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { vt } from '../../strings/vault';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, MultiPick, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice, TabPanel, Tabs } from '../components/kit';
import { useWorkspace } from '../Workspace';

/** How long a shown password stays on screen. */
const SHOWN_FOR_MS = 60_000;

function ShowDialog({ entry, value, onClose }: { entry: VaultEntry; value: string; onClose: () => void }) {
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(onClose, SHOWN_FOR_MS);
    return () => clearTimeout(t);
  }, [onClose]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setNote(vt.copied);
    } catch {
      setNote(vt.copyFailed);
    }
  };
  return (
    <Dialog title={vt.shownTitle(entry.name)} subtitle={vt.shownNote} onClose={onClose} narrow>
      <dl className="facts">
        {entry.username && (
          <>
            <dt>{vt.username}</dt>
            <dd className="mono">{entry.username}</dd>
          </>
        )}
        <dt>{vt.password}</dt>
        <dd>
          <output className="mono" aria-label={vt.password}>
            {value}
          </output>
        </dd>
      </dl>
      {note && (
        <p role="status" className="muted small">
          {note}
        </p>
      )}
      <div className="row">
        <button type="button" className="btn btn-filled" onClick={() => void copy()}>
          {vt.copy}
        </button>
        <button type="button" className="btn btn-outlined" onClick={onClose}>
          {vt.hide}
        </button>
      </div>
    </Dialog>
  );
}

const blank: EntryInput = { name: '', kind: 'WIFI', username: '', url: '', notes: '', roles: [], peopleUids: [] };

function EntryDialog({ orgId, branchId, entry, onClose, onDone }: { orgId: string; branchId: string; entry: VaultEntry | null; onClose: () => void; onDone: () => void }) {
  const choices = useAsync(() => vaultChoices(orgId, branchId), [orgId, branchId]);
  const [f, setF] = useState<EntryInput>(() =>
    entry ? { name: entry.name, kind: entry.kind, username: entry.username, url: entry.url, notes: entry.notes, roles: entry.roles ?? [], peopleUids: (entry.people ?? []).map((p) => p.uid) } : blank,
  );
  // Never filled in from the server: it doesn't send the password back.
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState(false);
  const set =
    <K extends keyof EntryInput>(k: K) =>
    (v: EntryInput[K]) =>
      setF((s) => ({ ...s, [k]: v }));
  const problems = {
    name: f.name.trim().length >= 2 ? undefined : vt.nameError,
    value: !entry && !value ? vt.valueError : undefined,
    roles: f.roles.length || f.peopleUids.length ? undefined : vt.whoError,
  };
  const err = (k: keyof typeof problems) => (touched ? problems[k] : undefined);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(problems).some(Boolean)) return;
    await saveEntry(orgId, branchId, entry?.id ?? null, { ...f, name: f.name.trim(), username: f.username.trim(), url: f.url.trim(), notes: f.notes.trim() }, value ? value : undefined);
    setValue('');
    onDone();
    onClose();
  });
  return (
    <Dialog title={entry ? vt.editTitle(entry.name) : vt.addTitle} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="name" label={vt.name} hint={vt.nameHint} value={f.name} onChange={set('name')} error={err('name')} />
        <SelectField<VaultKind> name="kind" label={vt.kindLabel} value={f.kind} onChange={set('kind')} options={VAULT_KINDS.map((k) => ({ value: k, label: vt.kind[k] }))} />
        <TextField name="username" label={vt.username} hint={vt.usernameHint} value={f.username} onChange={set('username')} />
        <TextField name="url" label={vt.url} hint={vt.urlHint} value={f.url} onChange={set('url')} />
        <TextField
          name="value"
          type="password"
          autoComplete="new-password"
          label={vt.value}
          hint={entry ? vt.valueKeepHint : vt.valueHint}
          value={value}
          onChange={(v) => setValue(v.slice(0, MAX_VALUE))}
          error={err('value')}
        />
        <div className="span-2">
          <TextArea name="notes" label={vt.notes} hint={vt.notesHint} value={f.notes} onChange={set('notes')} rows={2} />
        </div>
        {choices.error ? (
          <ErrorState message={choices.error} onRetry={choices.reload} />
        ) : (
          <>
            <MultiPick
              name="roles"
              legend={vt.roles}
              options={(choices.data?.roles ?? []).map((r) => ({ value: r.id, label: r.label }))}
              value={f.roles}
              onChange={set('roles')}
              max={MAX_ROLES}
              error={err('roles')}
            />
            <MultiPick
              name="peopleUids"
              legend={vt.people}
              options={(choices.data?.staff ?? []).map((s) => ({ value: s.uid, label: s.name }))}
              value={f.peopleUids}
              onChange={set('peopleUids')}
              max={MAX_PEOPLE}
            />
          </>
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={vt.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function Entries({ orgId, branchId, show, onDone }: { orgId: string; branchId: string; show: 'ACTIVE' | 'ARCHIVED'; onDone: (text: string) => void }) {
  const list = useAsync(() => listEntries(orgId, branchId, show), [orgId, branchId, show]);
  const manage = list.data?.canManage ?? false;
  const choices = useAsync(() => (manage ? vaultChoices(orgId, branchId) : Promise.resolve(null)), [orgId, branchId, manage]);
  const act = useAction();
  const [shown, setShown] = useState<{ entry: VaultEntry; value: string } | null>(null);
  const [editing, setEditing] = useState<VaultEntry | 'new' | null>(null);
  const [status, setStatus] = useState<VaultEntry | null>(null);
  const roleName = (id: string) => choices.data?.roles.find((r) => r.id === id)?.label ?? id;
  const reveal = (entry: VaultEntry) =>
    void act.run(async () => {
      setShown({ entry, value: await showPassword(orgId, entry.id) });
    }, entry.id);
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  const rows = list.data?.entries ?? [];
  const done = (text: string) => {
    list.reload();
    onDone(text);
  };
  return (
    <>
      {!manage && show === 'ACTIVE' && <p className="muted">{vt.introShared}</p>}
      {manage && show === 'ACTIVE' && (
        <p className="row">
          <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
            {vt.add}
          </button>
        </p>
      )}
      {act.error && <Notice tone="error">{act.error}</Notice>}
      {!rows.length ? (
        show === 'ARCHIVED' ? (
          <EmptyState icon="key" title={vt.noneArchived} message={vt.noneArchivedHint} />
        ) : manage ? (
          <EmptyState icon="key" title={vt.none} message={vt.noneHint} />
        ) : (
          <EmptyState icon="key" title={vt.noneShared} message={vt.noneSharedHint} />
        )
      ) : (
        <TableWrap label={vt.listLabel}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{vt.colName}</th>
                <th scope="col">{vt.colKind}</th>
                <th scope="col">{vt.colUsername}</th>
                {manage && <th scope="col">{vt.colWho}</th>}
                {manage && <th scope="col">{vt.colShown}</th>}
                <th scope="col">{vt.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id}>
                  <td>
                    {e.name}
                    {e.url && <div className="muted small">{e.url}</div>}
                    {e.notes && <div className="muted small note-text">{e.notes}</div>}
                  </td>
                  <td>{vt.kind[e.kind]}</td>
                  <td className="mono">{e.username || '—'}</td>
                  {manage && <td>{vt.everyoneIn((e.roles ?? []).map(roleName).join(', '), (e.people ?? []).map((p) => p.name).join(', '))}</td>}
                  {manage && (
                    <td>
                      {vt.times(e.shown ?? 0)}
                      {e.lastShownBy && <div className="muted small">{vt.lastBy(e.lastShownBy.name)}</div>}
                    </td>
                  )}
                  <td>
                    <div className="row">
                      {e.status === 'ACTIVE' && (
                        <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => reveal(e)} aria-label={vt.showLabel(e.name)}>
                          {vt.show}
                        </button>
                      )}
                      {manage && e.status === 'ACTIVE' && (
                        <button type="button" className="btn btn-text" onClick={() => setEditing(e)}>
                          {vt.edit}
                        </button>
                      )}
                      {manage && (
                        <button type="button" className="btn btn-text" onClick={() => setStatus(e)}>
                          {e.status === 'ACTIVE' ? vt.archive : vt.restore}
                        </button>
                      )}
                      {e.status === 'ARCHIVED' && <Badge tone="muted">{vt.tabs.archived}</Badge>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {shown && <ShowDialog entry={shown.entry} value={shown.value} onClose={() => setShown(null)} />}
      {editing && <EntryDialog orgId={orgId} branchId={branchId} entry={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onDone={() => done(vt.saved)} />}
      {status && (
        <ConfirmWithReason
          title={status.status === 'ACTIVE' ? vt.archive : vt.restore}
          body={status.status === 'ACTIVE' ? vt.archiveBody : vt.restoreBody}
          confirmLabel={status.status === 'ACTIVE' ? vt.archive : vt.restore}
          onClose={() => setStatus(null)}
          onConfirm={async (reason) => {
            await (status.status === 'ACTIVE' ? archiveEntry(orgId, status.id, reason) : restoreEntry(orgId, status.id, reason));
            setStatus(null);
            done(vt.saved);
          }}
        />
      )}
    </>
  );
}

function Report({ orgId, branchId }: { orgId: string; branchId: string }) {
  const shows = useAsync(() => vaultReport(orgId, branchId), [orgId, branchId]);
  if (shows.loading && !shows.data) return <SkeletonRows />;
  if (shows.error && !shows.data) return <ErrorState message={shows.error} onRetry={shows.reload} />;
  if (!shows.data?.length) return <EmptyState icon="history" title={vt.noShows} message={vt.reportIntro} />;
  return (
    <>
      <p className="muted">{vt.reportIntro}</p>
      <TableWrap label={vt.reportLabel}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{vt.colWhen}</th>
              <th scope="col">{vt.colBy}</th>
              <th scope="col">{vt.colEntry}</th>
            </tr>
          </thead>
          <tbody>
            {shows.data.map((s) => (
              <tr key={s.id}>
                <td className="nowrap">{when(s.at)}</td>
                <td>{s.by.name}</td>
                <td>{s.entryName}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </>
  );
}

const TABS = ['entries', 'archived', 'report'] as const;
type Tab = (typeof TABS)[number];

function BranchVault({ orgId, branchId, manage }: { orgId: string; branchId: string; manage: boolean }) {
  const [params, setParams] = useSearchParams();
  const tabs = manage ? TABS : (['entries'] as const);
  const asked = params.get('tab') as Tab;
  const tab: Tab = (tabs as readonly Tab[]).includes(asked) ? asked : 'entries';
  const idBase = useId();
  const [message, setMessage] = useState<string | null>(null);
  const pick = (v: Tab) => {
    setMessage(null);
    setParams(
      (p) => {
        if (v === 'entries') p.delete('tab');
        else p.set('tab', v);
        return p;
      },
      { replace: true },
    );
  };
  return (
    <>
      {message && <Notice tone="ok">{message}</Notice>}
      {!manage ? (
        // Someone it is shared with: only the passwords shared with them, no tabs.
        <Entries orgId={orgId} branchId={branchId} show="ACTIVE" onDone={setMessage} />
      ) : (
        <>
          <Tabs idBase={idBase} label={vt.nav} value={tab} onChange={pick} tabs={tabs.map((v) => ({ value: v, label: vt.tabs[v] }))} />
          <TabPanel idBase={idBase} value={tab}>
            {tab === 'report' ? (
              <Report orgId={orgId} branchId={branchId} />
            ) : (
              <Entries key={tab} orgId={orgId} branchId={branchId} show={tab === 'archived' ? 'ARCHIVED' : 'ACTIVE'} onDone={setMessage} />
            )}
          </TabPanel>
        </>
      )}
    </>
  );
}

export function VaultPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <h1>{vt.nav}</h1>
        <p className="muted">{vt.intro}</p>
      </header>
      <NeedBranch>{(branchId) => <VaultAt key={branchId} orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}

/** Whether the person keeps the vault here decides the tabs (the server decides what each list holds). */
function VaultAt({ orgId, branchId }: { orgId: string; branchId: string }) {
  const { claims } = useAuth();
  return <BranchVault orgId={orgId} branchId={branchId} manage={can(claims, 'vault.manage', orgId, branchId)} />;
}
