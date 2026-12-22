import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import type { Designation } from '../../data/hr';
import type { Org } from '../../data/org';
import { listRoles } from '../../data/roles';
import { setTitleAccess, type TitleAccess } from '../../data/users';
import { ROLES, type Role } from '../../generated/rbac';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ux } from '../../strings/users';
import { Dialog, DialogActions, FormError, TextField, useSubmit } from '../components/Dialog';
import { grantableRoles, isOrgWide } from '../grants';

// A job title's default access (LITMUS's, D96): what people with it should be able to do. Nothing is given by it on
// its own; Users → Access check lists who differs, with a fix.

/** "Librarian, Counter helper (At their own branch)", or None. */
export function titleAccessText(access: TitleAccess | null | undefined, ownNames: Map<string, string>): string {
  if (!access) return ux.titleAccessNone;
  const names = [...access.roles.map((r) => ROLES[r]?.label ?? r), ...access.customRoles.map((r) => ownNames.get(r) ?? r)].join(', ');
  return `${names} (${access.where === 'ALL' ? ux.titleWhereAll : ux.titleWhereBranch})`;
}

export function TitleAccessDialog({ org, designation, onClose, onSaved }: { org: Org; designation: Designation; onClose: () => void; onSaved: () => void }) {
  const { claims } = useAuth();
  const start = designation.access ?? null;
  const offered = grantableRoles(claims, org.id, org.type);
  const own = useAsync(() => listRoles(org.id).then((r) => r.custom.filter((c) => c.status === 'ACTIVE' || start?.customRoles.includes(c.id))), [org.id]);
  const [roles, setRoles] = useState<Role[]>(start?.roles ?? []);
  const [custom, setCustom] = useState<string[]>(start?.customRoles ?? []);
  const [where, setWhere] = useState<TitleAccess['where']>(start?.where ?? 'BRANCH');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  // HR Admin and the like count only at every branch, so with one of them the job title's access is for all branches.
  const orgWide = roles.some(isOrgWide);
  const reasonError = reason.trim().length >= 3 ? undefined : ux.reasonRequired;
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (reasonError) return;
    await setTitleAccess(org.id, designation.id, { roles, customRoles: custom, where: orgWide ? 'ALL' : where }, reason.trim());
    onSaved();
    onClose();
  });
  return (
    <Dialog title={ux.titleAccessFor(designation.name)} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        <p className="muted">{ux.titleAccessIntro}</p>
        <fieldset className="choices">
          <legend>{ux.colAccess}</legend>
          {[...new Set([...offered, ...roles])].map((r) => (
            <label key={r} className="check">
              <input type="checkbox" checked={roles.includes(r)} onChange={() => setRoles(toggle(roles, r))} />
              {ROLES[r].label}
            </label>
          ))}
          {(own.data ?? []).map((r) => (
            <label key={r.id} className="check">
              <input type="checkbox" checked={custom.includes(r.id)} onChange={() => setCustom(toggle(custom, r.id))} />
              {r.name}
            </label>
          ))}
        </fieldset>
        <fieldset className="choices">
          <legend>{ux.titleWhere}</legend>
          <label className="check">
            <input type="radio" name="where" checked={!orgWide && where === 'BRANCH'} disabled={orgWide} onChange={() => setWhere('BRANCH')} />
            {ux.titleWhereBranch}
          </label>
          <label className="check">
            <input type="radio" name="where" checked={orgWide || where === 'ALL'} onChange={() => setWhere('ALL')} />
            {ux.titleWhereAll}
          </label>
          {orgWide && <span className="field-hint">{ux.titleWhereOrgWide}</span>}
        </fieldset>
        <TextField label={ux.reason} hint={ux.reasonHint} value={reason} onChange={setReason} error={touched ? reasonError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </form>
    </Dialog>
  );
}
