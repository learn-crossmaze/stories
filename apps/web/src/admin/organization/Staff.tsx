import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { command } from '../../data/api';
import { listEmployees } from '../../data/hr';
import { listStaff, type Org, type StaffMembership } from '../../data/org';
import { type Invite, inviteStaff, listInvites, resendInvite } from '../../data/invites';
import { listRoles } from '../../data/roles';
import { paths } from '../../paths';
import { useAsync } from '../../shared/useAsync';
import { ROLES, type Role } from '../../generated/rbac';
import { t } from '../../strings';
import { EmptyState, ErrorState, Icon, NoOrgState, SkeletonRows, StatusBadge, TableWrap } from '../../shared/ui';
import { ConfirmWithReason, Dialog, DialogActions, FormError, TextField, useAction, useSubmit } from '../components/Dialog';
import { canManageMember, grantableRoles, isOrgWide } from '../grants';
import { ct } from '../../strings/control';
import { inx } from '../../strings/invites';
import { lt } from '../../strings/library';
import { useWorkspace } from '../Workspace';
import { CancelInvite, InviteTable } from './Invites';

/**
 * The roles and branches someone is to have, chosen in a form (Staff's dialog, and Hiring's "Joined" with sign-in access):
 * the roles this person may give, the organization's own roles, and the branches within their scope.
 */
export function useAccessChoice(org: Org, start: { roles?: Role[]; custom?: string[]; allBranches: boolean; picked: string[] }) {
  const { claims } = useAuth();
  const { branches } = useWorkspace();
  const scope = branchScope(claims, org.id);
  const offered = grantableRoles(claims, org.id, org.type);
  const branchChoices = branches.filter((b) => b.status === 'ACTIVE' && (scope === 'ALL' || scope.includes(b.id)));
  const [roles, setRoles] = useState<Role[]>(start.roles ?? []);
  const [custom, setCustom] = useState<string[]>(start.custom ?? []);
  // Roles of the organization's own this person may give (and any the member already holds, shown ticked).
  const own = useAsync(
    () =>
      listRoles(org.id)
        .then((r) => r.custom)
        .catch(() => []),
    [org.id],
  );
  const ownOffered = (own.data ?? []).filter((r) => r.canGive || custom.includes(r.id));
  const [allBranches, setAllBranches] = useState(start.allBranches);
  const [picked, setPicked] = useState<string[]>(start.picked);
  const orgWide = roles.some(isOrgWide) || (own.data ?? []).some((r) => r.wholeOrg && custom.includes(r.id));
  const all = orgWide || allBranches;
  const errors = {
    roles: roles.length || custom.length ? undefined : 'Choose at least one role.',
    branches: all || picked.length ? undefined : 'Choose at least one branch.',
  };
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const value = () => ({ roles, customRoles: custom, branchIds: all ? ['*'] : picked });
  const fields = (touched: boolean) => (
    <>
      <fieldset className="choices">
        <legend>{t.staffRoles}</legend>
        {offered.map((r) => (
          <label key={r} className="check">
            <input type="checkbox" checked={roles.includes(r)} onChange={() => setRoles(toggle(roles, r))} />
            {ROLES[r].label}
            {isOrgWide(r) && <span className="muted"> · {t.allBranches.toLowerCase()}</span>}
          </label>
        ))}
        {touched && errors.roles && <span className="field-error">{errors.roles}</span>}
      </fieldset>
      {ownOffered.length > 0 && (
        <fieldset className="choices">
          <legend>{ct.ownRolesPick}</legend>
          <span className="field-hint">{ct.ownRolesPickHint}</span>
          {ownOffered.map((r) => (
            <label key={r.id} className="check">
              <input type="checkbox" checked={custom.includes(r.id)} disabled={!r.canGive} onChange={() => setCustom(toggle(custom, r.id))} />
              {r.name}
              {r.wholeOrg && <span className="muted"> · {t.allBranches.toLowerCase()}</span>}
            </label>
          ))}
        </fieldset>
      )}
      <fieldset className="choices">
        <legend>{t.staffBranches}</legend>
        {scope === 'ALL' && (
          <label className="check">
            <input type="checkbox" checked={all} disabled={orgWide} onChange={(e) => setAllBranches(e.target.checked)} />
            {t.allBranches}
          </label>
        )}
        {!all &&
          branchChoices.map((b) => (
            <label key={b.id} className="check">
              <input type="checkbox" checked={picked.includes(b.id)} onChange={() => setPicked(toggle(picked, b.id))} />
              {b.name} <span className="muted mono">{b.code}</span>
            </label>
          ))}
        {touched && errors.branches && <span className="field-error">{errors.branches}</span>}
      </fieldset>
    </>
  );
  return { errors, value, fields };
}

/**
 * Roles and branches for one person. Employee IDs belong to the employee
 * record (People), so they are not edited here.
 */
export function RolesDialog({
  org,
  member,
  email: presetEmail,
  branchIds: presetBranches,
  title,
  intro,
  cancelLabel,
  invite = false,
  onClose,
  onSaved,
}: {
  org: Org;
  member?: StaffMembership;
  email?: string;
  /** Branches to start with (a new employee's branch; [] = all branches for head office). */
  branchIds?: string[];
  title?: string;
  intro?: string;
  cancelLabel?: string;
  /** Invites them by email with these roles (invites-create) rather than giving them now. */
  invite?: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { claims } = useAuth();
  const scope = branchScope(claims, org.id);
  const active = member?.status === 'ACTIVE';
  const access = useAccessChoice(org, {
    roles: active ? member.roles : [],
    custom: active ? (member.customRoles ?? []) : [],
    allBranches: member ? member.branchIds.includes('*') : presetBranches?.length === 0 && scope === 'ALL',
    picked: member?.branchIds.filter((b) => b !== '*') ?? presetBranches ?? [],
  });

  const [email, setEmail] = useState(member?.email ?? presetEmail ?? '');
  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);

  const errors = {
    name: !invite || name.trim().length >= 2 ? undefined : t.required,
    email: /^[^@\s]+@[^\s@][^\s.@]*\.[^\s@]+$/.test(email.trim()) ? undefined : 'Enter a valid email address.',
    ...access.errors,
  };

  const shownIntro = intro ?? (invite ? inx.inviteIntro : undefined);
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.name || errors.email || errors.roles || errors.branches) return;
    const given = { orgId: org.id, email: email.trim(), ...access.value() };
    if (invite) await inviteStaff({ ...given, name: name.trim() });
    else await command('staff-setRoles', given);
    onSaved();
    onClose();
  });

  return (
    <Dialog title={title ?? (invite ? inx.inviteTitle : member ? t.staffEditRoles : t.staffAdd)} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        {shownIntro && <p className="muted">{shownIntro}</p>}
        {invite && <TextField label={inx.name} value={name} onChange={setName} error={touched ? errors.name : undefined} />}
        <TextField
          label={invite ? inx.email : t.staffEmail}
          type="email"
          value={email}
          onChange={setEmail}
          hint={member || invite ? undefined : t.staffEmailHint}
          error={touched ? errors.email : undefined}
          disabled={!!member || !!presetEmail}
        />
        {access.fields(touched)}
        <FormError error={error} />
        {cancelLabel ? (
          <div className="dialog-actions">
            <button type="button" className="btn btn-text" onClick={onClose} disabled={busy}>
              {cancelLabel}
            </button>
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {busy ? t.saving : t.staffGiveAccess}
            </button>
          </div>
        ) : (
          <DialogActions busy={busy} submitLabel={invite ? inx.send : t.save} onCancel={onClose} />
        )}
      </form>
    </Dialog>
  );
}

export function StaffPage() {
  const { claims, user } = useAuth();
  const { org, branchName } = useWorkspace();
  const scope = org ? branchScope(claims, org.id) : 'ALL';
  const staff = useAsync(() => (org ? listStaff(org.id, scope) : Promise.resolve([])), [org?.id, JSON.stringify(scope)]);
  // People are added and managed from their employee record; this page reviews who can sign in.
  const records = useAsync(
    // A failed read is said (below the heading), not passed off as nobody having a record.
    async () => (org && can(claims, 'employees.view', org.id) ? new Map((await listEmployees(org.id, scope)).filter((e) => e.uid).map((e) => [e.uid!, e.id])) : new Map<string, string>()),
    [org?.id, JSON.stringify(scope)],
  );
  const [editing, setEditing] = useState<StaffMembership | null>(null);
  const [revoking, setRevoking] = useState<StaffMembership | null>(null);
  const [inviting, setInviting] = useState(false);
  const [inviteKey, setInviteKey] = useState(0);
  if (!org) return <NoOrgState />;
  const manage = can(claims, 'staff.manageRoles', org.id);

  return (
    <>
      <header className="page-header page-header-row">
        <h1>{t.staffTitle}</h1>
        {manage && (
          <button type="button" className="btn btn-filled" onClick={() => setInviting(true)}>
            <Icon name="mail" /> {inx.invite}
          </button>
        )}
      </header>
      <p className="muted">
        {t.staffIntro} {can(claims, 'employees.add', org.id) && <Link to={paths.adminPeople}>{t.staffAddVia}</Link>}
      </p>
      {records.error && (
        <p className="notice notice-warn" role="status">
          {t.staffRecordsFailed}{' '}
          <button type="button" className="btn btn-text" onClick={records.reload}>
            {t.retry}
          </button>
        </p>
      )}
      {staff.loading ? (
        <SkeletonRows />
      ) : staff.error ? (
        <ErrorState message={staff.error} onRetry={staff.reload} />
      ) : !staff.data?.length ? (
        <EmptyState icon="people" title={t.staffEmpty} message="" />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">{lt.employeeId}</th>
                <th scope="col">{t.staffRoles}</th>
                <th scope="col">{t.staffBranches}</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {staff.data.map((m) => {
                const editable = manage && canManageMember(claims, user?.uid ?? '', org.id, org.type, m);
                return (
                  <tr key={m.uid}>
                    <td>
                      <div>{m.displayName ?? m.email}</div>
                      <div className="muted small">
                        {m.email}
                        {m.uid === user?.uid && ` · ${t.staffYou}`}
                      </div>
                    </td>
                    <td className="mono nowrap">{m.employeeId ?? '—'}</td>
                    <td>{[...m.roles.map((r) => ROLES[r]?.label ?? r), ...(m.customRoleNames ?? [])].join(', ') || '—'}</td>
                    <td>{m.branchIds.includes('*') ? t.allBranches : m.branchIds.map(branchName).join(', ')}</td>
                    <td>
                      <StatusBadge status={m.status} />
                    </td>
                    <td className="cell-actions">
                      {records.data?.get(m.uid) ? (
                        <Link className="btn btn-text" to={`${paths.adminEmployee(records.data.get(m.uid)!)}?tab=access`} aria-label={`${t.staffManage} ${m.displayName ?? m.email ?? ''}`}>
                          {t.staffManage}
                        </Link>
                      ) : (
                        editable && (
                          <button type="button" className="btn btn-text" onClick={() => setEditing(m)}>
                            {t.edit}
                          </button>
                        )
                      )}
                      {editable && (
                        <>
                          {m.status === 'ACTIVE' && (
                            <button type="button" className="btn btn-text" onClick={() => setRevoking(m)}>
                              {t.staffRevoke}
                            </button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {manage && <Invitations key={inviteKey} org={org} />}
      {editing && <RolesDialog org={org} member={editing} onClose={() => setEditing(null)} onSaved={staff.reload} />}
      {inviting && <RolesDialog org={org} invite onClose={() => setInviting(false)} onSaved={() => setInviteKey((k) => k + 1)} />}
      {revoking && (
        <ConfirmWithReason
          title={t.staffRevokeTitle(revoking.displayName ?? revoking.email ?? '')}
          body={t.staffRevokeBody}
          confirmLabel={t.staffRevoke}
          onClose={() => setRevoking(null)}
          onConfirm={async (reason) => {
            await command('staff-revoke', { orgId: org.id, uid: revoking.uid, reason });
            staff.reload();
            setRevoking(null);
          }}
        />
      )}
    </>
  );
}

/** The organization's invitations by email: who was invited, to what, and whether they have accepted; sent again or cancelled. */
function Invitations({ org }: { org: Org }) {
  const { branchName } = useWorkspace();
  const list = useAsync(() => listInvites(org.id), [org.id]);
  const act = useAction();
  const [note, setNote] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<Invite | null>(null);
  if (list.loading) return <SkeletonRows rows={2} />;
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />;
  const invites = list.data ?? [];
  if (!invites.length) return null;
  return (
    <section aria-labelledby="invitations">
      <h2 id="invitations">{inx.pendingTitle}</h2>
      <p className="form-notice" role="status">
        {note}
      </p>
      <FormError error={act.error} />
      <InviteTable
        invites={invites}
        access={(i) => `${[...i.roles.map((r) => ROLES[r]?.label ?? r)].join(', ')} · ${i.branchIds.includes('*') ? t.allBranches : i.branchIds.map(branchName).join(', ')}`}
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
