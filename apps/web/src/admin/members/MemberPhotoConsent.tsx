// A member's answer about appearing in event photos (docs/ALBUMS.md, D76), shown on the member's page with the way
// to record what they (or their parent) told staff. Server: albums-setConsent.
import { useState } from 'react';

import { setMemberConsent } from '../../data/albums';
import { Badge } from '../../shared/ui';
import { al } from '../../strings/albums';
import { Dialog, DialogActions, FormError, TextField, useSubmit } from '../components/Dialog';

export function MemberPhotoConsent({ orgId, memberId, allowed, canRecord, onChanged }: { orgId: string; memberId: string; allowed: boolean; canRecord: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const { busy, error, submit } = useSubmit(async () => {
    await setMemberConsent(orgId, memberId, !allowed, reason.trim());
    setOpen(false);
    setReason('');
    onChanged();
  });
  return (
    <section className="section" aria-labelledby="photo-consent">
      <div className="page-header-row">
        <h2 id="photo-consent">{al.consentLabel}</h2>
        {canRecord && (
          <button type="button" className="btn btn-outlined" onClick={() => setOpen(true)}>
            {allowed ? al.consentSetNo : al.consentSetYes}
          </button>
        )}
      </div>
      <p>{allowed ? <Badge tone="ok">{al.consentYes}</Badge> : <Badge tone="warn">{al.consentNo}</Badge>}</p>
      {open && (
        <Dialog title={al.consentRecordTitle(!allowed)} onClose={() => setOpen(false)} busy={busy} narrow>
          <form onSubmit={submit} noValidate>
            <p className="muted">{al.consentRecordBody(!allowed)}</p>
            <TextField name="reason" label={al.consentReason} hint={al.consentReasonHint} value={reason} onChange={setReason} />
            <FormError error={error} />
            <DialogActions busy={busy} submitLabel={al.save} onCancel={() => setOpen(false)} />
          </form>
        </Dialog>
      )}
    </section>
  );
}
