// Operations → Passwords (docs/VAULT.md, D82, D161): the passwords of the branches' devices and accounts, and of the
// whole organisation, as LITMUS lays them out: one list across every branch the person can see (or one branch), a
// search, where each device or account is, and who opened which. Opening one takes a code emailed to the person each
// time; what the server returns is held only in this page's memory for a minute, then dropped, and copied in the
// browser. Lists never carry a password or a PIN. Those who keep the passwords add and change entries and choose who
// may open each; a role's right to open every password where it is kept works alongside that sharing. Server:
// functions/src/vault.
import { useEffect, useId, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import {
  archiveEntry,
  type EntryInput,
  listEntries,
  MAX_EXTRA,
  MAX_PEOPLE,
  MAX_ROLES,
  MAX_VALUE,
  openPassword,
  restoreEntry,
  saveEntry,
  sendOpenCode,
  VAULT_KINDS,
  vaultChoices,
  type VaultEntry,
  type VaultKind,
  type VaultList,
  vaultReport,
} from '../../data/vault';
import { when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { vt } from '../../strings/vault';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, MultiPick, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { FormSection, ListScope, Notice, TabPanel, Tabs } from '../components/kit';
import { useWorkspace } from '../Workspace';

/** The branch choice meaning every branch the person can see (the organisation's own entries included). */
const ALL = '';
/** The form's choice for an entry of the whole organisation. */
const WHOLE = '*';
const CODE_DIGITS = 6;

const isCode = (s: string) => s.length === CODE_DIGITS && [...s].every((c) => c >= '0' && c <= '9');

/** What a search looks through: the words people remember about a device or account. */
function matches(e: VaultEntry, words: string, place: string): boolean {
  if (!words) return true;
  const text = [e.name, vt.kind[e.kind], e.where, e.username, e.url, e.notes, place].join(' ').toLowerCase();
  return words
    .toLowerCase()
    .split(' ')
    .filter(Boolean)
    .every((w) => text.includes(w));
}

/** Copies in the browser only; says whether it worked. */
function CopyButton({ value, label, onDone }: { value: string; label: string; onDone: (note: string) => void }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      onDone(vt.copied);
    } catch {
      onDone(vt.copyFailed);
    }
  };
  return (
    <button type="button" className="btn btn-outlined" onClick={() => void copy()}>
      {label}
    </button>
  );
}

/** What was opened, for `seconds`, then gone: closing the dialog drops it from memory. */
function Opened({ entry, value, extra, seconds, onClose }: { entry: VaultEntry; value: string; extra: string | null; seconds: number; onClose: () => void }) {
  const [left, setLeft] = useState(seconds);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    const tick = setInterval(() => setLeft((s) => s - 1), 1000);
    return () => clearInterval(tick);
  }, []);
  useEffect(() => {
    if (left <= 0) onClose();
  }, [left, onClose]);
  return (
    <>
      <p className="muted small">{vt.shownNote}</p>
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
        {extra && (
          <>
            <dt>{vt.pin}</dt>
            <dd>
              <output className="mono note-text" aria-label={vt.pin}>
                {extra}
              </output>
            </dd>
          </>
        )}
      </dl>
      <p className="muted small" aria-live="off">
        {vt.hiddenIn(Math.max(left, 0))}
      </p>
      {note && (
        <p role="status" className="muted small">
          {note}
        </p>
      )}
      <div className="row">
        <CopyButton value={value} label={vt.copyPassword} onDone={setNote} />
        {extra && <CopyButton value={extra} label={vt.copyPin} onDone={setNote} />}
        <button type="button" className="btn btn-filled" onClick={onClose}>
          {vt.hide}
        </button>
      </div>
    </>
  );
}

/** Opening one password: a code emailed to the person, entered here, then the password for a minute. */
function OpenDialog({ orgId, entry, onClose }: { orgId: string; entry: VaultEntry; onClose: (opened: boolean) => void }) {
  const [sent, setSent] = useState<{ sentTo: string; minutes: number } | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | undefined>();
  const [opened, setOpened] = useState<{ value: string; extra: string | null; seconds: number } | null>(null);
  const [everOpened, setEverOpened] = useState(false);
  const ask = useAction();
  const close = () => onClose(everOpened);
  const send = () =>
    void ask.run(async () => {
      const r = await sendOpenCode(orgId, entry.id);
      setSent({ sentTo: r.sentTo, minutes: r.minutes });
      setCode('');
      setCodeError(undefined);
    });
  const { busy, error, issues, submit } = useSubmit(async () => {
    const typed = code.trim();
    if (!isCode(typed)) {
      setCodeError(vt.codeError);
      return;
    }
    setCodeError(undefined);
    const r = await openPassword(orgId, entry.id, typed);
    if (!r.opened) {
      setCodeError(vt.wrongCode(r.triesLeft));
      return;
    }
    setCode('');
    setEverOpened(true);
    setOpened({ value: r.value, extra: r.extra, seconds: r.showSeconds });
  });
  return (
    <Dialog title={vt.openTitle(entry.name)} onClose={close} busy={busy || ask.busy} narrow>
      {opened ? (
        <Opened entry={entry} value={opened.value} extra={opened.extra} seconds={opened.seconds} onClose={close} />
      ) : !sent ? (
        <>
          <p>{vt.openIntro}</p>
          {ask.error && <Notice tone="error">{ask.error}</Notice>}
          <div className="dialog-actions">
            <button type="button" className="btn btn-outlined btn-secondary" onClick={close} disabled={ask.busy}>
              {vt.close}
            </button>
            <button type="button" className="btn btn-filled" onClick={send} disabled={ask.busy}>
              {ask.busy ? vt.sending : vt.sendCode}
            </button>
          </div>
        </>
      ) : (
        <Form onSubmit={submit} issues={issues}>
          <p role="status">{vt.codeSent(sent.sentTo, sent.minutes)}</p>
          <TextField name="code" label={vt.code} hint={vt.codeHint} autoComplete="one-time-code" value={code} onChange={(v) => setCode(v.slice(0, 12))} error={codeError} />
          {ask.error && <Notice tone="error">{ask.error}</Notice>}
          <p>
            <button type="button" className="btn btn-text" onClick={send} disabled={ask.busy || busy}>
              {ask.busy ? vt.sending : vt.newCode}
            </button>
          </p>
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={vt.openNow} onCancel={close} />
        </Form>
      )}
    </Dialog>
  );
}

const blank: EntryInput = { name: '', kind: 'WIFI', username: '', url: '', where: '', notes: '', roles: [], peopleUids: [] };

function EntryDialog({
  orgId,
  entry,
  places,
  firstPlace,
  onClose,
  onDone,
}: {
  orgId: string;
  entry: VaultEntry | null;
  /** Where a new entry may be kept: branch ids, and WHOLE for the whole organisation. */
  places: { value: string; label: string }[];
  firstPlace: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [place, setPlace] = useState(entry ? (entry.branchId ?? WHOLE) : firstPlace);
  const branchId = place === WHOLE ? null : place;
  const choices = useAsync(() => vaultChoices(orgId, branchId), [orgId, branchId]);
  const [f, setF] = useState<EntryInput>(() =>
    entry
      ? {
          name: entry.name,
          kind: entry.kind,
          username: entry.username,
          url: entry.url,
          where: entry.where,
          notes: entry.notes,
          roles: entry.roles ?? [],
          peopleUids: (entry.people ?? []).map((p) => p.uid),
        }
      : blank,
  );
  // Never filled in from the server: it doesn't send either secret back.
  const [value, setValue] = useState('');
  const [extra, setExtra] = useState('');
  const [removeExtra, setRemoveExtra] = useState(false);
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
    await saveEntry(
      orgId,
      branchId,
      entry?.id ?? null,
      { ...f, name: f.name.trim(), username: f.username.trim(), url: f.url.trim(), where: f.where.trim(), notes: f.notes.trim() },
      { value: value || undefined, extra: removeExtra ? undefined : extra || undefined, removeExtra },
    );
    setValue('');
    setExtra('');
    onDone();
    onClose();
  });
  const changePlace = (v: string) => {
    setPlace(v);
    // Roles and people are chosen from those at the place: a change of place starts the choice again.
    setF((s) => ({ ...s, roles: [], peopleUids: [] }));
  };
  return (
    <Dialog title={entry ? vt.editTitle(entry.name) : vt.addTitle} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues}>
        <FormSection title={vt.partAbout}>
          <div className="form-grid">
            {entry ? (
              <SelectField name="branchId" label={vt.placeLabel} hint={vt.placeFixed} value={place} onChange={setPlace} options={places} disabled />
            ) : (
              <SelectField name="branchId" label={vt.placeLabel} hint={vt.placeHint} value={place} onChange={changePlace} options={places} />
            )}
            <SelectField<VaultKind> name="kind" label={vt.kindLabel} value={f.kind} onChange={set('kind')} options={VAULT_KINDS.map((k) => ({ value: k, label: vt.kind[k] }))} />
            <TextField name="name" label={vt.name} hint={vt.nameHint} value={f.name} onChange={set('name')} error={err('name')} />
            <TextField name="where" label={vt.where} hint={vt.whereHint} value={f.where} onChange={set('where')} />
            <TextField name="url" label={vt.url} hint={vt.urlHint} value={f.url} onChange={set('url')} />
            <TextField name="username" label={vt.username} hint={vt.usernameHint} value={f.username} onChange={set('username')} />
          </div>
        </FormSection>
        <FormSection title={vt.partSecrets}>
          <div className="form-grid">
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
            <TextField
              name="extra"
              type="password"
              autoComplete="off"
              label={vt.extra}
              hint={entry?.hasExtra ? vt.extraKeepHint : vt.extraHint}
              value={extra}
              onChange={(v) => setExtra(v.slice(0, MAX_EXTRA))}
              disabled={removeExtra}
            />
            {entry?.hasExtra && (
              <label className="check span-2">
                <input type="checkbox" checked={removeExtra} onChange={(e) => setRemoveExtra(e.target.checked)} /> {vt.removeExtra}
              </label>
            )}
            <div className="span-2">
              <TextArea name="notes" label={vt.notes} hint={vt.notesHint} value={f.notes} onChange={set('notes')} rows={2} />
            </div>
          </div>
        </FormSection>
        <FormSection title={vt.partWho} hint={vt.partWhoHint}>
          {choices.error ? (
            <ErrorState message={choices.error} onRetry={choices.reload} />
          ) : (
            <div className="form-grid">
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
            </div>
          )}
        </FormSection>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={vt.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function OpeningsTable({ orgId, branchId, vaultEntryId, placeName }: { orgId: string; branchId: string | null; vaultEntryId: string | null; placeName: (id: string | null) => string }) {
  const shows = useAsync(() => vaultReport(orgId, branchId, vaultEntryId), [orgId, branchId, vaultEntryId]);
  if (shows.loading && !shows.data) return <SkeletonRows />;
  if (shows.error && !shows.data) return <ErrorState message={shows.error} onRetry={shows.reload} />;
  if (!shows.data?.length) return <EmptyState icon="history" title={vt.noShows} message={vt.reportIntro} />;
  const many = !vaultEntryId && !branchId;
  return (
    <TableWrap label={vt.reportLabel}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{vt.colWhen}</th>
            <th scope="col">{vt.colBy}</th>
            {!vaultEntryId && <th scope="col">{vt.colEntry}</th>}
            {many && <th scope="col">{vt.colBranch}</th>}
          </tr>
        </thead>
        <tbody>
          {shows.data.map((s) => (
            <tr key={s.id}>
              <td className="nowrap">{when(s.at)}</td>
              <td>{s.by.name}</td>
              {!vaultEntryId && <td>{s.entryName}</td>}
              {many && <td>{placeName(s.branchId)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function Entries({
  orgId,
  branchId,
  list,
  archived,
  words,
  onDone,
  placeName,
}: {
  orgId: string;
  branchId: string | null;
  list: VaultList;
  archived: boolean;
  words: string;
  onDone: (text: string | null) => void;
  placeName: (id: string | null) => string;
}) {
  const { claims } = useAuth();
  const { myBranches } = useWorkspace();
  const managesAny = list.entries.some((e) => e.canManage);
  const choices = useAsync(() => (managesAny && branchId !== null ? vaultChoices(orgId, branchId) : Promise.resolve(null)), [orgId, branchId, managesAny]);
  const [opening, setOpening] = useState<VaultEntry | null>(null);
  const [editing, setEditing] = useState<VaultEntry | 'new' | null>(null);
  const [status, setStatus] = useState<VaultEntry | null>(null);
  const [openings, setOpenings] = useState<VaultEntry | null>(null);
  const roleName = (id: string) => choices.data?.roles.find((r) => r.id === id)?.label ?? id;
  const rows = useMemo(() => list.entries.filter((e) => matches(e, words.trim(), placeName(e.branchId))), [list.entries, words, placeName]);
  const seesWho = list.entries.some((e) => e.roles !== undefined);
  const seesOpened = list.entries.some((e) => e.shown !== undefined);
  const places = [
    ...myBranches.filter((b) => can(claims, 'vault.manage', orgId, b.id)).map((b) => ({ value: b.id, label: b.name })),
    ...(list.canAddForOrganisation ? [{ value: WHOLE, label: vt.wholeOrganisation }] : []),
  ];
  const firstPlace = branchId ?? places[0]?.value ?? WHOLE;
  return (
    <>
      {list.canAdd && !archived && places.length > 0 && (
        <p className="row">
          <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
            {vt.add}
          </button>
        </p>
      )}
      {!list.entries.length ? (
        archived ? (
          <EmptyState icon="key" title={vt.noneArchived} message={vt.noneArchivedHint} />
        ) : list.canAdd ? (
          <EmptyState icon="key" title={vt.none} message={vt.noneHint} />
        ) : (
          <EmptyState icon="key" title={vt.noneShared} message={vt.noneSharedHint} />
        )
      ) : !rows.length ? (
        <EmptyState icon="search" title={vt.noneFound} message={vt.noneFoundHint} />
      ) : (
        <TableWrap label={vt.listLabel}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{vt.colWhat}</th>
                {branchId === null && <th scope="col">{vt.colBranch}</th>}
                <th scope="col">{vt.colWhere}</th>
                <th scope="col">{vt.colUsername}</th>
                {seesWho && branchId !== null && <th scope="col">{vt.colWho}</th>}
                {seesOpened && <th scope="col">{vt.colLastOpened}</th>}
                <th scope="col">{vt.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id}>
                  <td>
                    {e.name}
                    <div className="muted small">
                      {vt.kind[e.kind]}
                      {e.hasExtra && <> · {vt.hasPin}</>}
                    </div>
                    {e.url && <div className="muted small">{e.url}</div>}
                    {e.notes && <div className="muted small note-text">{e.notes}</div>}
                  </td>
                  {branchId === null && <td>{placeName(e.branchId)}</td>}
                  <td>{e.where || '—'}</td>
                  <td className="mono">{e.username || '—'}</td>
                  {seesWho && branchId !== null && <td>{e.roles ? vt.everyoneIn(e.roles.map(roleName).join(', '), (e.people ?? []).map((p) => p.name).join(', ')) : ''}</td>}
                  {seesOpened && (
                    <td>
                      {e.lastShownBy && e.lastShownAt ? vt.lastBy(e.lastShownBy.name, when(e.lastShownAt)) : e.shown === undefined ? '' : vt.never}
                      {(e.shown ?? 0) > 0 && <div className="muted small">{vt.times(e.shown ?? 0)}</div>}
                    </td>
                  )}
                  <td>
                    <div className="row">
                      {e.status === 'ACTIVE' && e.canOpen && (
                        <button type="button" className="btn btn-text" onClick={() => setOpening(e)} aria-label={vt.openLabel(e.name)}>
                          {vt.open}
                        </button>
                      )}
                      {e.canManage && e.status === 'ACTIVE' && (
                        <button type="button" className="btn btn-text" onClick={() => setEditing(e)} aria-label={vt.editLabel(e.name)}>
                          {vt.edit}
                        </button>
                      )}
                      {e.canAudit && (
                        <button type="button" className="btn btn-text" onClick={() => setOpenings(e)} aria-label={vt.whoOpenedLabel(e.name)}>
                          {vt.whoOpened}
                        </button>
                      )}
                      {e.canManage && (
                        <button type="button" className="btn btn-text" onClick={() => setStatus(e)} aria-label={e.status === 'ACTIVE' ? vt.archiveLabel(e.name) : vt.restoreLabel(e.name)}>
                          {e.status === 'ACTIVE' ? vt.archive : vt.restore}
                        </button>
                      )}
                      {e.status === 'ARCHIVED' && <Badge tone="muted">{vt.archived}</Badge>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {opening && (
        <OpenDialog
          orgId={orgId}
          entry={opening}
          onClose={(opened) => {
            setOpening(null);
            // The list shows who opened it last.
            if (opened) onDone(null);
          }}
        />
      )}
      {editing && (
        <EntryDialog
          orgId={orgId}
          entry={editing === 'new' ? null : editing}
          places={editing === 'new' ? places : [{ value: editing.branchId ?? WHOLE, label: placeName(editing.branchId) }]}
          firstPlace={firstPlace}
          onClose={() => setEditing(null)}
          onDone={() => onDone(vt.saved)}
        />
      )}
      {openings && (
        <Dialog title={vt.entryReport(openings.name)} onClose={() => setOpenings(null)} wide>
          <OpeningsTable orgId={orgId} branchId={null} vaultEntryId={openings.id} placeName={placeName} />
        </Dialog>
      )}
      {status && (
        <ConfirmWithReason
          title={status.status === 'ACTIVE' ? vt.archive : vt.restore}
          body={status.status === 'ACTIVE' ? vt.archiveBody : vt.restoreBody}
          confirmLabel={status.status === 'ACTIVE' ? vt.archive : vt.restore}
          onClose={() => setStatus(null)}
          onConfirm={async (reason) => {
            await (status.status === 'ACTIVE' ? archiveEntry(orgId, status.id, reason) : restoreEntry(orgId, status.id, reason));
            setStatus(null);
            onDone(vt.saved);
          }}
        />
      )}
    </>
  );
}

const TABS = ['entries', 'report'] as const;
type Tab = (typeof TABS)[number];

function Passwords({ orgId, orgName }: { orgId: string; orgName: string }) {
  const { claims } = useAuth();
  const { myBranches, branchName } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const [place, setPlace] = useState(ALL);
  const [archived, setArchived] = useState(false);
  const [words, setWords] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const idBase = useId();
  const branchId = place === ALL ? null : place;
  const list = useAsync(() => listEntries(orgId, branchId, archived ? 'ARCHIVED' : 'ACTIVE'), [orgId, branchId, archived]);
  // Who opened what: for those who may see it somewhere (the server decides, branch by branch, what each list holds).
  const audits = can(claims, 'vault.audit', orgId) || can(claims, 'vault.manage', orgId);
  const auditsEverywhere = can(claims, 'vault.audit', orgId, '*') || can(claims, 'vault.manage', orgId, '*');
  const tabs: readonly Tab[] = audits ? TABS : ['entries'];
  const asked = params.get('tab') as Tab;
  const tab: Tab = tabs.includes(asked) ? asked : 'entries';
  const placeName = useMemo(() => (id: string | null) => (id === null ? vt.wholeOrganisation : branchName(id)), [branchName]);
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
  const done = (text: string | null) => {
    setMessage(text);
    list.reload();
  };
  const data = list.data;
  const shownCount = data ? data.entries.filter((e) => matches(e, words.trim(), placeName(e.branchId))).length : null;
  const body =
    tab === 'report' ? (
      branchId === null && !auditsEverywhere ? (
        <EmptyState icon="history" title={vt.reportPickBranch} message={vt.reportPickBranchHint} />
      ) : (
        <>
          <p className="muted">{vt.reportIntro}</p>
          <OpeningsTable key={place} orgId={orgId} branchId={branchId} vaultEntryId={null} placeName={placeName} />
        </>
      )
    ) : list.loading && !data ? (
      <SkeletonRows />
    ) : !data ? (
      <ErrorState message={list.error ?? ''} onRetry={list.reload} />
    ) : (
      <>
        {shownCount !== null && shownCount > 0 && <ListScope count={shownCount} what={vt.what} where={branchId === null ? orgName : branchName(branchId)} />}
        <Entries orgId={orgId} branchId={branchId} list={data} archived={archived} words={words} onDone={done} placeName={placeName} />
      </>
    );
  return (
    <>
      {message && <Notice tone="ok">{message}</Notice>}
      <div className="toolbar">
        <SelectField name="branch" label={vt.branch} value={place} onChange={setPlace} options={[{ value: ALL, label: vt.allBranches }, ...myBranches.map((b) => ({ value: b.id, label: b.name }))]} />
        {tab === 'entries' && <TextField name="search" type="search" label={vt.search} hint={vt.searchHint} value={words} onChange={setWords} />}
        {tab === 'entries' && data?.canAdd && (
          <label className="check">
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> {vt.showArchived}
          </label>
        )}
      </div>
      {tabs.length > 1 ? (
        <>
          <Tabs idBase={idBase} label={vt.nav} value={tab} onChange={pick} tabs={tabs.map((v) => ({ value: v, label: vt.tabs[v] }))} />
          <TabPanel idBase={idBase} value={tab}>
            {body}
          </TabPanel>
        </>
      ) : (
        body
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
      <Passwords key={org.id} orgId={org.id} orgName={org.name} />
    </>
  );
}
