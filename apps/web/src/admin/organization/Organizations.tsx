import { useState } from 'react';

import { command } from '../../data/api';
import { type Invite, inviteOwner, listOwnerInvites, resendInvite } from '../../data/invites';
import type { Org, OrgType } from '../../data/org';
import { t } from '../../strings';
import { inx } from '../../strings/invites';
import { day } from '../../shared/format';
import { EmptyState, ErrorState, Icon, SkeletonRows, StatusBadge, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { Dialog, DialogActions, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { useWorkspace } from '../Workspace';
import { CancelInvite, InviteTable } from './Invites';

const emailPattern = /^[^@\s]+@[^\s@][^\s.@]*\.[^\s@]+$/;

/** A new franchise owner invited by email: their organization is made when they accept (docs/RBAC.md §4.3). */
function OwnerInviteDialog({ onClose, onSent }: { onClose: () => void; onSent: () => void }) {
  const [orgName, setOrgName] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [touched, setTouched] = useState(false);
  const errors = {
    orgName: orgName.trim().length < 2 ? t.required : undefined,
    name: name.trim().length < 2 ? t.required : undefined,
    email: emailPattern.test(email.trim()) ? undefined : inx.validationEmail,
  };
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.orgName || errors.name || errors.email) return;
    await inviteOwner({ orgName: orgName.trim(), name: name.trim(), email: email.trim() });
    onSent();
    onClose();
  });
  return (
    <Dialog title={inx.ownerTitle} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        <p className="muted">{inx.ownerIntro}</p>
        <TextField label={inx.orgName} value={orgName} onChange={setOrgName} error={touched ? errors.orgName : undefined} />
        <TextField label={inx.name} value={name} onChange={setName} error={touched ? errors.name : undefined} />
        <TextField label={inx.email} type="email" value={email} onChange={setEmail} error={touched ? errors.email : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={inx.send} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

/** Invitations to new franchise owners, with their sending again and cancelling. */
function OwnerInvitations({ reloadKey }: { reloadKey: number }) {
  const list = useAsync(() => listOwnerInvites(), [reloadKey]);
  const act = useAction();
  const [note, setNote] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<Invite | null>(null);
  if (list.loading) return <SkeletonRows rows={2} />;
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />;
  if (!list.data?.length) return null;
  return (
    <section aria-labelledby="owner-invitations">
      <h2 id="owner-invitations">{inx.ownerPendingTitle}</h2>
      <p className="form-notice" role="status">
        {note}
      </p>
      <FormError error={act.error} />
      <InviteTable
        invites={list.data}
        access={(i) => i.orgName}
        busy={act.busy}
        onResend={(i) =>
          void act.run(async () => {
            await resendInvite(i.inviteId);
            setNote(inx.resent(i.email));
            list.reload();
          })
        }
        onCancel={setCancelling}
      />
      {cancelling && (
        <CancelInvite
          invite={cancelling}
          onClose={() => setCancelling(null)}
          onDone={() => {
            setCancelling(null);
            list.reload();
          }}
        />
      )}
    </section>
  );
}

function OrgDialog({ org, others, onClose, onSaved }: { org?: Org; others: Org[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(org?.name ?? '');
  const [copyFrom, setCopyFrom] = useState('');
  const [type, setType] = useState<OrgType>(org?.type ?? 'CORPORATE');
  const [status, setStatus] = useState(org?.status ?? 'ACTIVE');
  const [touched, setTouched] = useState(false);
  const nameError = name.trim().length < 2 ? t.required : undefined;
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (nameError) return;
    if (org) await command('orgs-update', { orgId: org.id, name: name.trim(), status });
    else await command('orgs-create', { name: name.trim(), type, ...(copyFrom ? { copySettingsFrom: copyFrom } : {}) });
    onSaved();
    onClose();
  });
  return (
    <Dialog title={org ? org.name : t.orgNew} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        <TextField label={t.orgName} value={name} onChange={setName} error={touched ? nameError : undefined} />
        <SelectField
          label={t.orgType}
          value={type}
          onChange={setType}
          disabled={!!org}
          options={[
            { value: 'CORPORATE', label: t.orgCorporate },
            { value: 'FRANCHISE', label: t.orgFranchise },
          ]}
        />
        {!org && (
          <SelectField
            label={t.orgCopyFrom}
            value={copyFrom}
            onChange={setCopyFrom}
            hint={t.orgCopyHint}
            options={[{ value: '', label: t.orgCopyNone }, ...others.map((o) => ({ value: o.id, label: o.name }))]}
          />
        )}
        {org && (
          <SelectField
            label="Status"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'ACTIVE', label: t.active },
              { value: 'SUSPENDED', label: t.suspended },
            ]}
          />
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={org ? t.save : t.create} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

/** Super Admin: all organizations (corporate and franchise). */
export function OrganizationsPage() {
  const { orgs, orgsLoading, orgsError, reloadOrgs, setOrgId } = useWorkspace();
  const [editing, setEditing] = useState<Org | 'new' | null>(null);
  const [inviting, setInviting] = useState(false);
  const [invited, setInvited] = useState(0);
  return (
    <>
      <header className="page-header page-header-row">
        <h1>{t.orgsTitle}</h1>
        <div className="actions">
          <button type="button" className="btn btn-outlined" onClick={() => setInviting(true)}>
            <Icon name="mail" /> {inx.ownerInvite}
          </button>
          <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
            <Icon name="plus" /> {t.orgNew}
          </button>
        </div>
      </header>
      {orgsLoading ? (
        <SkeletonRows />
      ) : orgsError ? (
        <ErrorState message={orgsError} onRetry={reloadOrgs} />
      ) : orgs.length === 0 ? (
        <EmptyState icon="building" title={t.noOrgTitle} message={t.noOrgMessage} />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t.orgName}</th>
                <th scope="col">{t.orgType}</th>
                <th scope="col">{t.orgCreated}</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {orgs.map((o) => (
                <tr key={o.id}>
                  <td>
                    <button type="button" className="link" onClick={() => setOrgId(o.id)}>
                      {o.name}
                    </button>
                  </td>
                  <td>{o.type === 'CORPORATE' ? t.orgCorporate : t.orgFranchise}</td>
                  <td className="nowrap">{day(o.createdAt)}</td>
                  <td>
                    <StatusBadge status={o.status} />
                  </td>
                  <td className="cell-actions">
                    <button type="button" className="btn btn-text" onClick={() => setEditing(o)}>
                      {t.edit}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      <OwnerInvitations reloadKey={invited} />
      {inviting && <OwnerInviteDialog onClose={() => setInviting(false)} onSent={() => setInvited((n) => n + 1)} />}
      {editing && <OrgDialog org={editing === 'new' ? undefined : editing} others={orgs} onClose={() => setEditing(null)} onSaved={reloadOrgs} />}
    </>
  );
}
