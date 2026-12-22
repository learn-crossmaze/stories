import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { command } from '../../data/api';
import { addressLine, type Branch, branchMapLink, isMapsLink, type Weekday } from '../../data/org';
import { PageTitle } from '../../shared/pageTitle';
import { PhoneLink } from '../../shared/PhoneLink';
import { branchState, STATE_CODES, STATES, type StateCode } from '../../shared/states';
import { t } from '../../strings';
import { EmptyState, ErrorState, Icon, NoOrgState, SkeletonRows, StatusBadge, TableWrap } from '../../shared/ui';
import { MoreMenu } from '../components/ActionMenu';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, IssueAt, SelectField, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { lt } from '../../strings/library';
import { BranchArchiveDialog } from './BranchArchive';
import { BranchNumberingDialog, HeadOfficeNumberingDialog } from './NumberingDialogs';
import { PaymentGatewayDialog } from '../members/OnlinePayments';
import { useWorkspace } from '../Workspace';

const DAYS: Weekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
type Hours = Record<Weekday, { open: string; close: string; closed: boolean }>;

function initialHours(b?: Branch): Hours {
  return Object.fromEntries(
    DAYS.map((d) => {
      const h = b?.operatingHours.find((x) => x.day === d);
      return [d, h ? { open: h.open, close: h.close, closed: false } : { open: '10:00', close: '20:00', closed: !!b || d === 'MON' }];
    }),
  ) as Hours;
}

/** Client-side checks mirror the server schema so most mistakes show inline. */
function validate(f: Record<string, string>, creating: boolean) {
  const e: Record<string, string> = {};
  if (creating && !/^[A-Z0-9]{2,8}$/i.test(f.code)) e.code = t.branchCodeHint;
  if (f.name.trim().length < 2) e.name = t.required;
  if (f.line1.trim().length < 3) e.line1 = t.required;
  if (f.city.trim().length < 2) e.city = t.required;
  if (!f.stateCode) e.state = t.stateRequired;
  if (!/^\d{6}$/.test(f.postalCode.trim())) e.postalCode = 'Enter a 6-digit PIN code.';
  if (!/^\+?[0-9 ]{8,16}$/.test(f.phone.trim())) e.phone = 'Enter a valid phone number.';
  if (f.email.trim() && !/^[^@\s]+@[^\s@][^\s.@]*\.[^\s@]+$/.test(f.email.trim())) e.email = 'Enter a valid email address.';
  if (f.mapUrl.trim() && !isMapsLink(f.mapUrl.trim())) e.mapUrl = t.branchMapUrlInvalid;
  return e;
}

function BranchDialog({ orgId, branch, onClose, onSaved }: { orgId: string; branch?: Branch; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    code: branch?.code ?? '',
    name: branch?.name ?? '',
    line1: branch?.address.line1 ?? '',
    line2: branch?.address.line2 ?? '',
    city: branch?.address.city ?? '',
    // The state payroll goes by: the one saved, else the one the address names (branches saved before states were chosen).
    stateCode: branchState(branch),
    postalCode: branch?.address.postalCode ?? '',
    phone: branch?.contact.phone ?? '',
    email: branch?.contact.email ?? '',
    mapUrl: branch?.mapUrl ?? '',
  });
  const [hours, setHours] = useState(initialHours(branch));
  const [touched, setTouched] = useState(false);
  const errors = validate(f, !branch);
  const hoursInvalid = DAYS.some((d) => !hours[d].closed && hours[d].open >= hours[d].close);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const err = (k: string) => (touched ? errors[k] : undefined);

  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.keys(errors).length || hoursInvalid) return;
    const body = {
      name: f.name.trim(),
      address: { line1: f.line1.trim(), line2: f.line2.trim(), city: f.city.trim(), state: f.stateCode ? STATES[f.stateCode] : '', postalCode: f.postalCode.trim() },
      stateCode: f.stateCode,
      contact: { phone: f.phone.trim(), email: f.email.trim() },
      operatingHours: DAYS.filter((d) => !hours[d].closed).map((d) => ({ day: d, open: hours[d].open, close: hours[d].close })),
      weeklyOffs: DAYS.filter((d) => hours[d].closed),
      mapUrl: f.mapUrl.trim(),
    };
    if (branch) await command('branches-update', { orgId, branchId: branch.id, ...body });
    else await command('branches-create', { orgId, code: f.code.trim().toUpperCase(), ...body });
    onSaved();
    onClose();
  });

  return (
    <Dialog title={branch ? t.branchEdit : t.branchNew} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="code" label={t.branchCode} value={f.code} onChange={set('code')} hint={branch ? undefined : t.branchCodeHint} error={err('code')} disabled={!!branch} />
        <TextField name="name" label={t.branchName} value={f.name} onChange={set('name')} error={err('name')} />
        <TextField name="address.line1" label={t.addressLine1} value={f.line1} onChange={set('line1')} error={err('line1')} autoComplete="address-line1" />
        <TextField name="address.line2" label={t.addressLine2} value={f.line2} onChange={set('line2')} autoComplete="address-line2" />
        <TextField name="address.city" label={t.city} value={f.city} onChange={set('city')} error={err('city')} />
        <SelectField<StateCode | ''>
          name="stateCode"
          label={t.state}
          value={f.stateCode}
          onChange={(stateCode) => setF((s) => ({ ...s, stateCode }))}
          options={[{ value: '', label: t.stateChoose }, ...STATE_CODES.map((c) => ({ value: c, label: STATES[c] }))]}
          hint={t.stateHint}
          error={err('state')}
        />
        <TextField name="address.postalCode" label={t.postalCode} value={f.postalCode} onChange={set('postalCode')} error={err('postalCode')} />
        <TextField name="contact.phone" label={t.phone} type="tel" value={f.phone} onChange={set('phone')} error={err('phone')} />
        <TextField name="contact.email" label={t.contactEmail} type="email" value={f.email} onChange={set('email')} error={err('email')} />
        <TextField name="mapUrl" label={t.branchMapUrl} type="url" value={f.mapUrl} onChange={set('mapUrl')} hint={t.branchMapUrlHint} error={err('mapUrl')} />
        <fieldset className="hours span-2">
          <legend>{t.hoursTitle}</legend>
          {DAYS.map((d) => (
            <div key={d} className="hours-row">
              <span className="hours-day">{d}</span>
              <label className="check">
                <input type="checkbox" checked={hours[d].closed} onChange={(e) => setHours((h) => ({ ...h, [d]: { ...h[d], closed: e.target.checked } }))} />
                {t.closedDay}
              </label>
              {!hours[d].closed && (
                <>
                  <input type="time" aria-label={`${d} opens`} value={hours[d].open} onChange={(e) => setHours((h) => ({ ...h, [d]: { ...h[d], open: e.target.value } }))} />
                  <input type="time" aria-label={`${d} closes`} value={hours[d].close} onChange={(e) => setHours((h) => ({ ...h, [d]: { ...h[d], close: e.target.value } }))} />
                </>
              )}
            </div>
          ))}
          <IssueAt name="operatingHours" value={hours} error={touched && hoursInvalid ? t.hoursInvalid : undefined} />
        </fieldset>
        <div className="span-2">
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={branch ? t.save : t.create} onCancel={onClose} />
        </div>
      </Form>
    </Dialog>
  );
}

export function BranchesPage() {
  const { claims } = useAuth();
  const { org, branches, branchesLoading, branchesError, reloadBranches, reloadOrgs } = useWorkspace();
  const [hoNumbering, setHoNumbering] = useState(false);
  const [editing, setEditing] = useState<Branch | 'new' | null>(null);
  const [archiving, setArchiving] = useState<Branch | null>(null);
  const [numbering, setNumbering] = useState<Branch | null>(null);
  const [gateway, setGateway] = useState<Branch | null>(null);
  const [restoring, setRestoring] = useState<Branch | null>(null);
  const [notice, setNotice] = useState('');
  if (!org) return <NoOrgState />;
  const manage = can(claims, 'branches.manage', org.id);
  // Branch staff see only the branches they work at; org-wide roles see them all.
  const scope = branchScope(claims, org.id);
  const shown = scope === 'ALL' ? branches : branches.filter((b) => scope.includes(b.id));

  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <PageTitle>{t.branchesTitle}</PageTitle>
          {scope !== 'ALL' && <p className="muted">{t.branchesMine}</p>}
        </div>
        {manage && (
          <div className="row">
            {scope === 'ALL' && (
              <button type="button" className="btn btn-outlined" onClick={() => setHoNumbering(true)}>
                {lt.hoNumberingButton}
              </button>
            )}
            <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
              <Icon name="plus" /> {t.branchNew}
            </button>
          </div>
        )}
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {branchesLoading ? (
        <SkeletonRows />
      ) : branchesError ? (
        <ErrorState message={branchesError} onRetry={reloadBranches} />
      ) : shown.length === 0 ? (
        <EmptyState icon="store" title={t.branchesEmpty} message={manage ? t.todoCreateBranch : ''} />
      ) : (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t.branchCode}</th>
                <th scope="col">{t.branchName}</th>
                <th scope="col">{t.branchAddress}</th>
                <th scope="col">{t.phone}</th>
                <th scope="col">Type</th>
                <th scope="col">Status</th>
                {manage && (
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {shown.map((b) => (
                <tr key={b.id}>
                  <td className="mono">{b.code}</td>
                  <td>{b.name}</td>
                  <td>
                    <div>{addressLine(b.address)}</div>
                    <a className="small" href={branchMapLink(b)} target="_blank" rel="noopener noreferrer" aria-label={t.branchMapFor(b.name)}>
                      {t.branchMap} <Icon name="external" />
                    </a>
                  </td>
                  <td className="nowrap">
                    <PhoneLink number={b.contact.phone} name={b.name} />
                  </td>
                  <td>{b.type === 'FRANCHISE' ? t.franchise : t.companyOwned}</td>
                  <td>
                    <StatusBadge status={b.status} />
                  </td>
                  {manage && (
                    <td className="cell-actions">
                      {b.status === 'ACTIVE' ? (
                        <>
                          <button type="button" className="btn btn-text" onClick={() => setEditing(b)}>
                            {t.edit}
                          </button>
                          {/* Done once or rarely (D96): under More, as in LITMUS. */}
                          <MoreMenu
                            what={b.name}
                            actions={[
                              { key: 'numbering', label: lt.numbering, onSelect: () => setNumbering(b) },
                              {
                                key: 'payments',
                                label: b.payments?.razorpay?.enabled ? `${lt.payments} · ${b.payments.razorpay.mode}` : lt.payments,
                                onSelect: () => setGateway(b),
                              },
                              { key: 'archive', label: t.archive, danger: true, onSelect: () => setArchiving(b) },
                            ]}
                          />
                        </>
                      ) : (
                        <button type="button" className="btn btn-text" onClick={() => setRestoring(b)}>
                          {t.branchRestore}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && <BranchDialog orgId={org.id} branch={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={reloadBranches} />}
      {gateway && <PaymentGatewayDialog orgId={org.id} branch={gateway} onClose={() => setGateway(null)} onSaved={reloadBranches} />}
      {hoNumbering && <HeadOfficeNumberingDialog org={org} onClose={() => setHoNumbering(false)} onSaved={reloadOrgs} />}
      {numbering && <BranchNumberingDialog orgId={org.id} branch={numbering} onClose={() => setNumbering(null)} onSaved={reloadBranches} />}
      {restoring && (
        <ConfirmWithReason
          title={t.branchRestoreTitle(restoring.name)}
          body={t.branchRestoreBody}
          confirmLabel={t.branchRestore}
          onClose={() => setRestoring(null)}
          onConfirm={async (reason) => {
            await command('branches-restore', { orgId: org.id, branchId: restoring.id, reason });
            setNotice(t.branchRestored(restoring.name));
            setRestoring(null);
            reloadBranches();
          }}
        />
      )}
      {archiving && (
        <BranchArchiveDialog
          orgId={org.id}
          branch={archiving}
          onClose={() => setArchiving(null)}
          onArchived={() => {
            reloadBranches();
            setArchiving(null);
          }}
        />
      )}
    </>
  );
}
