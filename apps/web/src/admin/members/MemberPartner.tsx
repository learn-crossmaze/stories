// On a member's page: the partner tie-up they are linked to, with Link and Unlink for those who manage partners at
// their home branch (docs/PARTNERS.md §3). Server: functions/src/partners/partners.ts.
import { useState } from 'react';
import { Link } from 'react-router';

import { type Member } from '../../data/members';
import { linkPartner, partnerChoices, unlinkPartner } from '../../data/partners';
import { paths } from '../../paths';
import { ErrorState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { pt } from '../../strings/partners';
import { ConfirmWithReason, Dialog, Form, FormError, SelectField, useSubmit } from '../components/Dialog';

function LinkDialog({ orgId, m, onClose, onDone }: { orgId: string; m: Member; onClose: () => void; onDone: () => void }) {
  const list = useAsync(() => partnerChoices(orgId, m.homeBranchId), [orgId, m.homeBranchId]);
  const [chosen, setChosen] = useState('');
  const partnerId = chosen || list.data?.partners[0]?.id || '';
  const { busy, error, issues, submit } = useSubmit(async () => {
    if (!partnerId) return;
    await linkPartner(orgId, partnerId, m.id);
    onDone();
    onClose();
  });
  return (
    <Dialog title={pt.linkTitle} onClose={onClose} narrow busy={busy}>
      {list.loading && !list.data ? (
        <SkeletonRows rows={2} />
      ) : list.error || !list.data ? (
        <ErrorState message={list.error ?? ''} onRetry={list.reload} />
      ) : !list.data.partners.length ? (
        <p className="muted">{pt.noChoices}</p>
      ) : (
        <Form onSubmit={submit} issues={issues}>
          <p className="muted">{pt.linkIntro}</p>
          <SelectField
            name="partnerId"
            label={pt.choosePartner}
            value={partnerId}
            onChange={setChosen}
            options={list.data.partners.map((p) => ({ value: p.id, label: `${p.name} (${pt.kind[p.kind]})` }))}
          />
          <FormError error={error} />
          <div className="dialog-actions">
            <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
              {t.cancel}
            </button>
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {pt.link}
            </button>
          </div>
        </Form>
      )}
    </Dialog>
  );
}

export function MemberPartner({ orgId, m, canManage, canView, onChanged }: { orgId: string; m: Member; canManage: boolean; canView: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState<'link' | 'unlink' | null>(null);
  const p = m.partner ?? null;
  return (
    <section className="card" aria-labelledby="member-partner">
      <h2 id="member-partner">{pt.memberPartner}</h2>
      {p ? (
        <p>{canView ? <Link to={paths.adminPartner(p.partnerId)}>{pt.linkedVia(p.name, p.via)}</Link> : pt.linkedVia(p.name, p.via)}</p>
      ) : (
        <p className="muted">{pt.memberNoPartner}</p>
      )}
      {canManage &&
        m.status !== 'CLOSED' &&
        (p ? (
          <button type="button" className="btn btn-text danger" onClick={() => setOpen('unlink')}>
            {pt.unlink}
          </button>
        ) : (
          <button type="button" className="btn btn-outlined" onClick={() => setOpen('link')}>
            {pt.link}
          </button>
        ))}
      {open === 'link' && <LinkDialog orgId={orgId} m={m} onClose={() => setOpen(null)} onDone={onChanged} />}
      {open === 'unlink' && p && (
        <ConfirmWithReason
          title={pt.unlink}
          body={pt.unlinkBody}
          confirmLabel={pt.unlink}
          onClose={() => setOpen(null)}
          onConfirm={async (reason) => {
            await unlinkPartner(orgId, p.partnerId, m.id, reason);
            setOpen(null);
            onChanged();
          }}
        />
      )}
    </section>
  );
}
