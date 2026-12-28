// Facility → Handymen (docs/FACILITY.md §5): the plumbers, electricians and others the branches call, with their phone
// (a link to call or message), what they do and the branches that call them; their usual rate only for those who see
// rates. Added, changed, stopped (with a reason) and called again by those who keep the list. Picked when a task is
// given out. Server: functions/src/upkeep/handymen.ts.
import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { type Handyman, HANDYMAN_TAGS, listHandymen, saveHandyman, setHandymanStatus } from '../../data/upkeep';
import { PageTitle } from '../../shared/pageTitle';
import { PhoneLink } from '../../shared/PhoneLink';
import { Badge, EmptyState, ErrorState, Icon, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { uk } from '../../strings/upkeep';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

/** A mobile number as the server takes it (members/model normalizePhone): an Indian mobile, or one with its own +code. */
const mobileOk = (typed: string) => {
  const d = typed.replace(/[^\d+]/g, '');
  if (/^\+\d{10,15}$/.test(d)) return true;
  const n = d.replace(/^\+/, '');
  return /^[6-9]\d{9}$/.test(n.length === 12 && n.startsWith('91') ? n.slice(2) : n.length === 11 && n.startsWith('0') ? n.slice(1) : n);
};

function HandymanDialog({
  orgId,
  branchId,
  existing,
  rates,
  onClose,
  onSaved,
}: {
  orgId: string;
  branchId: string;
  existing: Handyman | null;
  rates: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { claims } = useAuth();
  const { branches, branchName } = useWorkspace();
  const standard = new Set<string>(HANDYMAN_TAGS);
  const [name, setName] = useState(existing?.name ?? '');
  const [mobile, setMobile] = useState(existing?.mobile ?? '');
  const [otherPhone, setOtherPhone] = useState(existing?.otherPhone ?? '');
  const [tags, setTags] = useState<string[]>(existing?.tags.filter((tg) => standard.has(tg)) ?? []);
  const [ownTags, setOwnTags] = useState(existing?.tags.filter((tg) => !standard.has(tg)).join(', ') ?? '');
  const [branchIds, setBranchIds] = useState<string[]>(existing?.branchIds ?? [branchId]);
  const [rate, setRate] = useState(existing?.rate ?? '');
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [touched, setTouched] = useState(false);
  // Branches the person keeps the list at; "All branches" only for someone over all of them.
  const mayAll = can(claims, 'upkeep.handymen', orgId);
  const offered = branches.filter((b) => can(claims, 'upkeep.handymen', orgId, b.id) || branchIds.includes(b.id));
  const all = branchIds.includes('*');
  const errors = {
    name: name.trim().length >= 2 ? undefined : uk.hNameError,
    mobile: mobileOk(mobile) ? undefined : uk.hMobileError,
    otherPhone: otherPhone.trim() && !mobileOk(otherPhone) ? uk.hMobileError : undefined,
    branchIds: branchIds.length ? undefined : uk.hBranchesError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const own = ownTags
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    await saveHandyman(orgId, {
      handymanId: existing?.handymanId ?? null,
      name: name.trim(),
      mobile: mobile.trim(),
      otherPhone: otherPhone.trim(),
      tags: [...tags, ...own].slice(0, 12),
      branchIds,
      // Unchanged unless the person sees rates and changed it.
      rate: rates && rate.trim() !== (existing?.rate ?? '') ? rate.trim() : null,
      notes: notes.trim(),
    });
    onSaved();
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  const toggle = (list: string[], v: string, on: boolean) => (on ? [...new Set([...list, v])] : list.filter((x) => x !== v));
  return (
    <Dialog title={existing ? uk.handymanTitleEdit(existing.name) : uk.handymanTitleNew} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="name" label={uk.hName} value={name} onChange={setName} error={err('name')} />
        <TextField name="mobile" label={uk.hMobile} type="tel" value={mobile} onChange={setMobile} error={err('mobile')} />
        <TextField name="otherPhone" label={uk.hOtherPhone} type="tel" value={otherPhone} onChange={setOtherPhone} error={err('otherPhone')} />
        <fieldset className="choices">
          <legend>{uk.hTags}</legend>
          <div className="check-grid">
            {HANDYMAN_TAGS.map((tg) => (
              <label key={tg} className="check">
                <input type="checkbox" checked={tags.includes(tg)} onChange={(e) => setTags(toggle(tags, tg, e.target.checked))} /> {uk.tag[tg]}
              </label>
            ))}
          </div>
        </fieldset>
        <TextField name="tags" label={uk.hOwnTags} hint={uk.hOwnTagsHint} value={ownTags} onChange={setOwnTags} />
        <fieldset className="choices">
          <legend>{uk.hBranches}</legend>
          {mayAll && (
            <label className="check">
              <input type="checkbox" checked={all} onChange={(e) => setBranchIds(e.target.checked ? ['*'] : [branchId])} /> {uk.hAllBranches}
            </label>
          )}
          {!all && (
            <div className="check-grid">
              {offered.map((b) => (
                <label key={b.id} className="check">
                  <input type="checkbox" checked={branchIds.includes(b.id)} onChange={(e) => setBranchIds(toggle(branchIds, b.id, e.target.checked))} /> {branchName(b.id)}
                </label>
              ))}
            </div>
          )}
          {err('branchIds') && <p className="field-error">{err('branchIds')}</p>}
        </fieldset>
        {rates && <TextField name="rate" label={uk.hRate} hint={uk.hRateHint} value={rate} onChange={setRate} />}
        <TextArea name="notes" label={uk.hNotes} value={notes} onChange={setNotes} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={existing ? uk.edit : uk.addHandyman} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function BranchHandymen({ orgId, branchId }: { orgId: string; branchId: string }) {
  const { branchName } = useWorkspace();
  const [stopped, setStopped] = useState(false);
  const list = useAsync(() => listHandymen(orgId, branchId, stopped), [orgId, branchId, stopped]);
  const [editing, setEditing] = useState<Handyman | 'new' | null>(null);
  const [stopping, setStopping] = useState<Handyman | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  if (list.loading && !list.data) return <SkeletonRows />;
  if (!list.data) return <ErrorState message={list.error ?? ''} onRetry={list.reload} />;
  const { keeper, rates, handymen } = list.data;
  const resume = (h: Handyman) =>
    void action.run(async () => {
      await setHandymanStatus(orgId, h.handymanId, 'ACTIVE', null);
      setDone(uk.resumed);
      list.reload();
    }, h.handymanId);
  return (
    <>
      <div className="page-header-row">
        <p className="muted">{uk.handymenIntro}</p>
        {keeper && (
          <div className="toolbar">
            <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
              <Icon name="plus" /> {uk.addHandyman}
            </button>
          </div>
        )}
      </div>
      {done && <Notice tone="ok">{done}</Notice>}
      <FormError error={action.error} />
      <label className="check">
        <input type="checkbox" checked={stopped} onChange={(e) => setStopped(e.target.checked)} /> {uk.showStopped}
      </label>
      {!handymen.length ? (
        <EmptyState icon="wrench" title={uk.handymenEmpty} message={keeper ? uk.handymenEmptyHint : uk.handymenEmptyNoKeeper} />
      ) : (
        <TableWrap label={uk.handymenTitle}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{uk.colName}</th>
                <th scope="col">{uk.colPhone}</th>
                <th scope="col">{uk.colTags}</th>
                <th scope="col">{uk.colBranches}</th>
                {rates && <th scope="col">{uk.colRate}</th>}
                {stopped && <th scope="col">{uk.colStatusShort}</th>}
                {keeper && (
                  <th scope="col">
                    <span className="sr-only">{uk.edit}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {handymen.map((h) => (
                <tr key={h.handymanId}>
                  <td>
                    {h.name}
                    {h.notes && <div className="small muted">{h.notes}</div>}
                  </td>
                  <td>
                    <PhoneLink number={h.mobile} name={h.name} />
                    {h.otherPhone && (
                      <div>
                        <PhoneLink number={h.otherPhone} name={h.name} />
                      </div>
                    )}
                  </td>
                  <td>{h.tags.map((tg) => uk.tag[tg] ?? tg).join(', ') || '—'}</td>
                  <td>{h.branchIds.includes('*') ? uk.allBranches : h.branchIds.map(branchName).join(', ')}</td>
                  {rates && <td>{h.rate || '—'}</td>}
                  {stopped && (
                    <td>
                      <Badge tone={h.status === 'ACTIVE' ? 'ok' : 'muted'}>{h.status === 'ACTIVE' ? uk.activeBadge : uk.stoppedBadge}</Badge>
                    </td>
                  )}
                  {keeper && (
                    <td className="row-actions">
                      {h.mayEdit && (
                        <>
                          <button type="button" className="btn btn-text" onClick={() => setEditing(h)} aria-label={uk.editHandyman(h.name)}>
                            {uk.edit}
                          </button>
                          {h.status === 'ACTIVE' ? (
                            <button type="button" className="btn btn-text" onClick={() => setStopping(h)} aria-label={uk.stopHandymanLabel(h.name)}>
                              {uk.stoppedBadge}
                            </button>
                          ) : (
                            <button type="button" className="btn btn-text" onClick={() => resume(h)} disabled={action.busy} aria-label={uk.resumeHandymanLabel(h.name)}>
                              {uk.activeBadge}
                            </button>
                          )}
                        </>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && (
        <HandymanDialog
          orgId={orgId}
          branchId={branchId}
          existing={editing === 'new' ? null : editing}
          rates={rates}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setDone(uk.hSaved);
            list.reload();
          }}
        />
      )}
      {stopping && (
        <ConfirmWithReason
          title={uk.stopTitle(stopping.name)}
          body={uk.stopBody}
          confirmLabel={uk.stopHandyman(stopping.name)}
          onClose={() => setStopping(null)}
          onConfirm={async (reason) => {
            await setHandymanStatus(orgId, stopping.handymanId, 'STOPPED', reason);
            setStopping(null);
            setDone(uk.stopped);
            list.reload();
          }}
        />
      )}
    </>
  );
}

/** Facility → Handymen. */
export function HandymenPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{uk.handymenTitle}</PageTitle>
      </header>
      <NeedBranch>{(branchId) => <BranchHandymen key={branchId} orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}
