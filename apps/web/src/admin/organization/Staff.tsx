import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { type Employee, listEmployees } from '../../data/hr';
import { listStaff, type Org, type StaffMembership } from '../../data/org';
import { type Invite, inviteStaff, listInvites, resendInvite } from '../../data/invites';
import { listRoles } from '../../data/roles';
import { deactivateAccess, linkEmployee, reactivateAccess, setAccess, unlinkEmployee } from '../../data/users';
import { paths } from '../../paths';
import { useAsync } from '../../shared/useAsync';
import { ROLES, type Role } from '../../generated/rbac';
import { t } from '../../strings';
import { PageTitle } from '../../shared/pageTitle';
import { PhoneLink } from '../../shared/PhoneLink';
import { EmptyState, ErrorState, Icon, NoOrgState, SkeletonRows, StatusBadge, TableWrap } from '../../shared/ui';
import { MoreMenu } from '../components/ActionMenu';
import { ConfirmWithReason, Dialog, DialogActions, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { canManageMember, grantableRoles, isOrgWide } from '../grants';
import { ct } from '../../strings/control';
import { inx } from '../../strings/invites';
import { ux } from '../../strings/users';
import { useWorkspace } from '../Workspace';
import { AccessCheck } from './AccessCheck';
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
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);

  const errors = {
    name: !invite || name.trim().length >= 2 ? undefined : t.required,
    // Every change to someone's access says why (D96); an invitation's reason is the invitation itself.
    reason: invite || reason.trim().length >= 3 ? undefined : ux.reasonRequired,
    email: /^[^@\s]+@[^\s@][^\s.@]*\.[^\s@]+$/.test(email.trim()) ? undefined : 'Enter a valid email address.',
    ...access.errors,
  };

  const shownIntro = intro ?? (invite ? inx.inviteIntro : undefined);
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (errors.name || errors.email || errors.reason || errors.roles || errors.branches) return;
    if (invite) await inviteStaff({ orgId: org.id, email: email.trim(), ...access.value(), name: name.trim() });
    else await setAccess(org.id, email.trim(), access.value(), reason.trim());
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
        {!invite && <TextField label={ux.reason} hint={ux.reasonHint} value={reason} onChange={setReason} error={touched ? errors.reason : undefined} />}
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

/** Picks the employee record a sign-in belongs to, from those with none linked that the person may edit. */
function LinkDialog({ org, member, choices, onClose, onDone }: { org: Org; member: StaffMembership; choices: Employee[]; onClose: () => void; onDone: (name: string) => void }) {
  const [employeeId, setEmployeeId] = useState('');
  const [touched, setTouched] = useState(false);
  const name = member.displayName ?? member.email ?? '';
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (!employeeId || !member.email) return;
    await linkEmployee(org.id, employeeId, member.email);
    onDone(choices.find((e) => e.id === employeeId)?.fullName ?? '');
  });
  return (
    <Dialog title={ux.linkTitle(name)} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <p className="muted">{ux.linkIntro}</p>
        {choices.length ? (
          <SelectField
            label={ux.linkPick}
            value={employeeId}
            onChange={setEmployeeId}
            options={[{ value: '', label: ux.linkChoose }, ...choices.map((e) => ({ value: e.id, label: `${e.fullName} (${e.code})` }))]}
            error={touched && !employeeId ? ux.linkRequired : undefined}
          />
        ) : (
          <p>{ux.linkNone}</p>
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={ux.link} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

type Pending = { kind: 'deactivate' | 'reactivate' | 'unlink'; member: StaffMembership; employee?: Employee };

/**
 * Organisation → Users (LITMUS's Users; was "Staff access", D96): everyone who can sign in here, with their mobile,
 * roles and branches and the employee record their sign-in is linked to. Access is edited in a dialog, every change
 * with a reason; access is deactivated and reactivated (with the roles and branches it had); a sign-in is linked to an
 * employee record or unlinked from the wrong one. The access check below lists who differs from their job title.
 */
export function StaffPage() {
  const { claims, user } = useAuth();
  const { org, branchName } = useWorkspace();
  const scope = org ? branchScope(claims, org.id) : 'ALL';
  const staff = useAsync(() => (org ? listStaff(org.id, scope) : Promise.resolve([])), [org?.id, JSON.stringify(scope)]);
  // People are added from their employee record; the records give each sign-in its mobile and employee ID.
  const records = useAsync(
    // A failed read is said (below the heading), not passed off as nobody having a record.
    async () => (org && can(claims, 'employees.view', org.id) ? listEmployees(org.id, scope) : []),
    [org?.id, JSON.stringify(scope)],
  );
  const [editing, setEditing] = useState<StaffMembership | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [linking, setLinking] = useState<StaffMembership | null>(null);
  const [inviting, setInviting] = useState(false);
  const [inviteKey, setInviteKey] = useState(0);
  const [notice, setNotice] = useState('');
  if (!org) return <NoOrgState />;
  const manage = can(claims, 'staff.manageRoles', org.id);
  const byUid = new Map((records.data ?? []).filter((e) => e.uid).map((e) => [e.uid!, e]));
  const nameOf = (m: StaffMembership) => m.displayName ?? m.email ?? '';
  // Linking and unlinking change the employee record: the right to edit it, at its branch (the server checks again).
  const editsRecord = (e: Employee | undefined) => !!e && can(claims, 'employees.edit', org.id, e.branchId ?? undefined);
  const unlinkedRecords = (records.data ?? []).filter((e) => !e.uid && e.status !== 'OFFBOARDED' && can(claims, 'employees.edit', org.id, e.branchId ?? undefined));
  const reload = () => {
    staff.reload();
    records.reload();
  };
  const done = (message: string) => {
    setNotice(message);
    reload();
  };

  return (
    <>
      <header className="page-header page-header-row">
        <PageTitle>{ux.title}</PageTitle>
        {manage && (
          <button type="button" className="btn btn-filled" onClick={() => setInviting(true)}>
            <Icon name="mail" /> {inx.invite}
          </button>
        )}
      </header>
      <p className="muted">
        {ux.intro} {can(claims, 'employees.add', org.id) && <Link to={paths.adminPeople}>{t.staffAddVia}</Link>}
      </p>
      {notice && <Notice tone="ok">{notice}</Notice>}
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
                <th scope="col">{ux.colName}</th>
                <th scope="col">{ux.colMobile}</th>
                <th scope="col">{ux.colAccess}</th>
                <th scope="col">{ux.colEmployee}</th>
                <th scope="col">{ux.colStatus}</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {staff.data.map((m) => {
                const editable = manage && canManageMember(claims, user?.uid ?? '', org.id, org.type, m);
                const employee = byUid.get(m.uid);
                const active = m.status === 'ACTIVE';
                const roles = [...m.roles.map((r) => ROLES[r]?.label ?? r), ...(m.customRoleNames ?? [])].join(', ');
                return (
                  <tr key={m.uid}>
                    <td>
                      <div>{nameOf(m)}</div>
                      <div className="muted small">
                        {m.email}
                        {m.uid === user?.uid && ` · ${t.staffYou}`}
                      </div>
                    </td>
                    <td className="nowrap">
                      <PhoneLink number={employee?.phone} name={nameOf(m)} empty="—" />
                    </td>
                    <td>
                      <div>{roles || '—'}</div>
                      <div className="muted small">{m.branchIds.includes('*') ? t.allBranches : m.branchIds.map(branchName).join(', ')}</div>
                    </td>
                    <td className="nowrap">
                      {employee ? (
                        <Link className="mono" to={paths.adminEmployee(employee.id)} aria-label={ux.openEmployee(employee.code, employee.fullName)}>
                          {employee.code}
                        </Link>
                      ) : m.employeeId ? (
                        <span className="mono">{m.employeeId}</span>
                      ) : (
                        <span className="muted">{ux.notLinked}</span>
                      )}
                    </td>
                    <td>
                      <StatusBadge status={m.status} />
                    </td>
                    <td className="cell-actions">
                      {editable && (
                        <button type="button" className="btn btn-text" onClick={() => setEditing(m)} aria-label={ux.editAccessFor(nameOf(m))}>
                          {ux.editAccess}
                        </button>
                      )}
                      <MoreMenu
                        what={nameOf(m)}
                        actions={[
                          ...(editable && active ? [{ key: 'deactivate', label: ux.deactivate, danger: true, onSelect: () => setPending({ kind: 'deactivate', member: m }) }] : []),
                          ...(editable && !active
                            ? [
                                {
                                  key: 'reactivate',
                                  label: ux.reactivate,
                                  disabledReason: m.lastAccess?.roles?.length || m.lastAccess?.customRoles?.length ? null : ux.reactivateNothing,
                                  onSelect: () => setPending({ kind: 'reactivate', member: m }),
                                },
                              ]
                            : []),
                          ...(employee && editsRecord(employee)
                            ? [{ key: 'unlink', label: ux.unlink, disabledReason: active ? ux.unlinkActive : null, onSelect: () => setPending({ kind: 'unlink', member: m, employee }) }]
                            : []),
                          ...(!employee && !m.employeeId && m.email && records.data && can(claims, 'employees.edit', org.id) ? [{ key: 'link', label: ux.link, onSelect: () => setLinking(m) }] : []),
                        ]}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {manage && <AccessCheck org={org} onFixed={done} />}
      {manage && <Invitations key={inviteKey} org={org} />}
      {editing && <RolesDialog org={org} member={editing} title={ux.editAccessFor(nameOf(editing))} onClose={() => setEditing(null)} onSaved={reload} />}
      {inviting && <RolesDialog org={org} invite onClose={() => setInviting(false)} onSaved={() => setInviteKey((k) => k + 1)} />}
      {linking && (
        <LinkDialog
          org={org}
          member={linking}
          choices={unlinkedRecords}
          onClose={() => setLinking(null)}
          onDone={(name) => {
            setLinking(null);
            done(ux.linked(name));
          }}
        />
      )}
      {pending && (
        <ConfirmWithReason
          title={
            pending.kind === 'deactivate'
              ? ux.deactivateTitle(nameOf(pending.member))
              : pending.kind === 'reactivate'
                ? ux.reactivateTitle(nameOf(pending.member))
                : ux.unlinkTitle(nameOf(pending.member))
          }
          body={pending.kind === 'deactivate' ? ux.deactivateBody : pending.kind === 'reactivate' ? ux.reactivateBody : ux.unlinkBody}
          confirmLabel={pending.kind === 'deactivate' ? ux.deactivate : pending.kind === 'reactivate' ? ux.reactivate : ux.unlink}
          onClose={() => setPending(null)}
          onConfirm={async (reason) => {
            const { kind, member, employee } = pending;
            if (kind === 'deactivate') await deactivateAccess(org.id, member.uid, reason);
            else if (kind === 'reactivate') await reactivateAccess(org.id, member.uid, reason);
            else await unlinkEmployee(org.id, employee!.id, reason);
            setPending(null);
            done(kind === 'deactivate' ? ux.deactivated(nameOf(member)) : kind === 'reactivate' ? ux.reactivated(nameOf(member)) : ux.unlinked);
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
