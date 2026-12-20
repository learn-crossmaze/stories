import { cancelInvite, type Invite } from '../../data/invites';
import { when } from '../../shared/format';
import { Badge, TableWrap } from '../../shared/ui';
import { inx } from '../../strings/invites';
import { Dialog, DialogActions, FormError, useSubmit } from '../components/Dialog';

// Invitations by email (docs/RBAC.md §4.3), as the Staff page (an organization's) and the Organizations page (new
// franchise owners) list them.

const InviteBadge = ({ invite }: { invite: Invite }) =>
  invite.expired ? (
    <Badge tone="warn">{inx.status.EXPIRED}</Badge>
  ) : (
    <Badge tone={invite.status === 'ACCEPTED' ? 'ok' : invite.status === 'PENDING' ? 'info' : 'muted'}>{inx.status[invite.status]}</Badge>
  );

/** Invitations as a table (staff here, franchise owners on the Organizations page). */
export function InviteTable({
  invites,
  access,
  busy,
  onResend,
  onCancel,
}: {
  invites: Invite[];
  access: (i: Invite) => string;
  busy: boolean;
  onResend: (i: Invite) => void;
  onCancel: (i: Invite) => void;
}) {
  return (
    <TableWrap>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{inx.colPerson}</th>
            <th scope="col">{inx.colAccess}</th>
            <th scope="col">{inx.colStatus}</th>
            <th scope="col">{inx.colExpires}</th>
            <th scope="col">
              <span className="sr-only">{inx.colPerson}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {invites.map((i) => (
            <tr key={i.inviteId}>
              <td>
                <div>{i.name}</div>
                <div className="muted small">{i.email}</div>
              </td>
              <td>{access(i)}</td>
              <td>
                <InviteBadge invite={i} />
                {i.sendError && i.status === 'PENDING' && <div className="field-error small">{inx.sendError(i.sendError)}</div>}
              </td>
              <td>{i.status === 'PENDING' ? when(new Date(i.expiresAt)) : '—'}</td>
              <td className="cell-actions">
                {i.status === 'PENDING' && (
                  <>
                    <button type="button" className="btn btn-text" disabled={busy} onClick={() => onResend(i)} aria-label={inx.resendFor(i.email)}>
                      {inx.resend}
                    </button>
                    <button type="button" className="btn btn-text" disabled={busy} onClick={() => onCancel(i)} aria-label={inx.cancelFor(i.email)}>
                      {inx.cancel}
                    </button>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

export function CancelInvite({ invite, onClose, onDone }: { invite: Invite; onClose: () => void; onDone: () => void }) {
  const { busy, error, submit } = useSubmit(async () => {
    await cancelInvite(invite.inviteId);
    onDone();
  });
  return (
    <Dialog title={inx.cancelTitle(invite.email)} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <p className="muted">{inx.cancelBody}</p>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={inx.cancelConfirm} onCancel={onClose} danger />
      </form>
    </Dialog>
  );
}
