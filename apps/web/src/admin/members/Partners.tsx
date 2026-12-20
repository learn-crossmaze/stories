// Operations → Members → Partners (docs/PARTNERS.md): schools, companies and housing societies with a tie-up, their
// terms, and each one's members and figures. Server: functions/src/partners/partners.ts.
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { listPlans, type Plan, planOptions } from '../../data/billing';
import { DURATION_LABELS } from '../../data/common';
import { endPartner, getPartner, listPartners, PARTNER_KINDS, type Partner, type PartnerInput, type PartnerKind, type PlanDuration, renewPartner, savePartner } from '../../data/partners';
import { day, money, toMinor } from '../../shared/format';
import { PhoneLink } from '../../shared/PhoneLink';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { pt } from '../../strings/partners';
import { paths } from '../../paths';
import { ConfirmWithReason, Dialog, Form, FormError, SelectField, TextArea, TextField, useSubmit } from '../components/Dialog';
import { Notice, Stat } from '../components/kit';
import { useWorkspace } from '../Workspace';

const PartnerBadge = makeStatusBadge<Partner['status']>({ ACTIVE: 'ok', LAPSED: 'warn', ENDED: 'muted' }, pt.status);
const today = () => new Date().toISOString().slice(0, 10);
const yearOn = (d: string) => `${Number(d.slice(0, 4)) + 1}${d.slice(4)}`;
const CODE = /^[A-Z0-9]{4,16}$/;

type PriceRow = { planId: string; duration: PlanDuration; price: string };

/** A new partner, or changes to one (not once it has ended). */
function PartnerDialog({ orgId, existing, plans, onClose, onSaved }: { orgId: string; existing?: Partner; plans: Plan[]; onClose: () => void; onSaved: (name: string) => void }) {
  const { branches } = useWorkspace();
  const start = existing?.startDate ?? today();
  const [f, setF] = useState({
    name: existing?.name ?? '',
    kind: (existing?.kind ?? 'SCHOOL') as PartnerKind,
    code: existing?.code ?? '',
    contactName: existing?.contact.name ?? '',
    contactPhone: existing?.contact.phone ?? '',
    contactEmail: existing?.contact.email ?? '',
    branchId: existing ? (existing.branchId ?? '*') : (branches[0]?.id ?? '*'),
    discount: String((existing?.terms.discountBps ?? 0) / 100),
    billTo: existing?.terms.billTo ?? 'MEMBER',
    startDate: start,
    renewalDate: existing?.renewalDate ?? yearOn(start),
    remindDays: String(existing?.remindDays ?? 30),
    note: existing?.note ?? '',
  });
  const [planIds, setPlanIds] = useState<string[]>(existing?.terms.planIds ?? []);
  const [prices, setPrices] = useState<PriceRow[]>((existing?.terms.specialPrices ?? []).map((s) => ({ planId: s.planId, duration: s.duration, price: String(s.priceMinor / 100) })));
  const [touched, setTouched] = useState(false);
  const set =
    <K extends keyof typeof f>(k: K) =>
    (v: (typeof f)[K]) =>
      setF((x) => ({ ...x, [k]: v }));
  const live = plans.filter((p) => p.status === 'ACTIVE' || planIds.includes(p.id) || prices.some((r) => r.planId === p.id));
  const problems = {
    name: f.name.trim().length >= 2 ? undefined : pt.nameError,
    code: CODE.test(f.code.trim().toUpperCase()) ? undefined : pt.codeError,
    contactName: f.contactName.trim().length >= 2 ? undefined : pt.nameError,
    contactPhone: f.contactPhone.replace(/\D/g, '').length >= 8 ? undefined : pt.phoneError,
    renewalDate: f.renewalDate > f.startDate ? undefined : pt.datesError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(problems).some(Boolean)) return;
    const input: PartnerInput = {
      name: f.name.trim(),
      kind: f.kind,
      code: f.code.trim().toUpperCase(),
      contact: { name: f.contactName.trim(), phone: f.contactPhone.trim(), email: f.contactEmail.trim() || null },
      branchId: f.branchId === '*' ? null : f.branchId,
      terms: {
        discountBps: Math.round(Number(f.discount || '0') * 100),
        planIds,
        specialPrices: prices.filter((r) => r.planId).map((r) => ({ planId: r.planId, duration: r.duration, priceMinor: toMinor(r.price || '0') })),
        billTo: f.billTo,
      },
      startDate: f.startDate,
      renewalDate: f.renewalDate,
      remindDays: Number(f.remindDays) || 30,
      note: f.note.trim(),
    };
    await savePartner(orgId, existing?.id ?? null, input);
    onSaved(input.name);
    onClose();
  });
  const err = (k: keyof typeof problems) => (touched ? problems[k] : undefined);
  return (
    <Dialog title={existing ? pt.editPartner(existing.name) : pt.newPartner} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="name" label={pt.name} value={f.name} onChange={set('name')} error={err('name')} />
        <SelectField<PartnerKind> name="kind" label={pt.kindLabel} value={f.kind} onChange={set('kind')} options={PARTNER_KINDS.map((k) => ({ value: k, label: pt.kind[k] }))} />
        <TextField name="code" label={pt.code} hint={pt.codeHint} value={f.code} onChange={set('code')} error={err('code')} autoComplete="off" />
        <SelectField
          name="branchId"
          label={pt.branch}
          hint={pt.branchHint}
          value={f.branchId}
          onChange={set('branchId')}
          options={[...branches.map((b) => ({ value: b.id, label: b.name })), { value: '*', label: pt.allBranches }]}
        />
        <TextField name="contact.name" label={pt.contactName} value={f.contactName} onChange={set('contactName')} error={err('contactName')} />
        <TextField name="contact.phone" label={pt.contactPhone} type="tel" value={f.contactPhone} onChange={set('contactPhone')} error={err('contactPhone')} />
        <TextField name="contact.email" label={pt.contactEmail} type="email" value={f.contactEmail} onChange={set('contactEmail')} />
        <TextField name="terms.discountBps" label={pt.discount} hint={pt.discountHint} type="number" value={f.discount} onChange={set('discount')} />
        <SelectField<'MEMBER' | 'PARTNER'>
          name="terms.billTo"
          label={pt.billTo}
          value={f.billTo}
          onChange={set('billTo')}
          options={(['MEMBER', 'PARTNER'] as const).map((v) => ({ value: v, label: pt.billToOptions[v] }))}
        />
        <fieldset className="checklist span-2">
          <legend>{pt.plans}</legend>
          <p className="muted small">{pt.plansHint}</p>
          {live.map((p) => (
            <label key={p.id} className="check">
              <input type="checkbox" checked={planIds.includes(p.id)} onChange={(e) => setPlanIds(e.target.checked ? [...planIds, p.id] : planIds.filter((x) => x !== p.id))} /> {p.name}
            </label>
          ))}
        </fieldset>
        <fieldset className="checklist span-2">
          <legend>{pt.specialPrices}</legend>
          <p className="muted small">{pt.specialPricesHint}</p>
          {prices.map((r, i) => {
            const plan = plans.find((p) => p.id === r.planId);
            const options = plan ? planOptions(plan).map((o) => o.duration) : (Object.keys(DURATION_LABELS) as PlanDuration[]);
            const put = (patch: Partial<PriceRow>) => setPrices(prices.map((x, j) => (j === i ? { ...x, ...patch } : x)));
            return (
              <div key={i} className="form-grid">
                <SelectField label={pt.plan} value={r.planId} onChange={(planId) => put({ planId })} options={[{ value: '', label: '—' }, ...live.map((p) => ({ value: p.id, label: p.name }))]} />
                <SelectField<PlanDuration>
                  label={pt.billing}
                  value={r.duration}
                  onChange={(duration) => put({ duration })}
                  options={options.map((d) => ({ value: d as PlanDuration, label: DURATION_LABELS[d as PlanDuration] }))}
                />
                <TextField label={pt.price} type="number" value={r.price} onChange={(price) => put({ price })} />
                <button type="button" className="btn btn-text danger" onClick={() => setPrices(prices.filter((_, j) => j !== i))}>
                  {pt.removePrice}
                </button>
              </div>
            );
          })}
          {prices.length < 30 && (
            <button type="button" className="btn btn-tonal" onClick={() => setPrices([...prices, { planId: '', duration: 'ANNUAL', price: '' }])}>
              {pt.addPrice}
            </button>
          )}
        </fieldset>
        <TextField name="startDate" label={pt.startDate} type="date" value={f.startDate} onChange={set('startDate')} />
        <TextField name="renewalDate" label={pt.renewalDate} type="date" value={f.renewalDate} onChange={set('renewalDate')} error={err('renewalDate')} />
        <TextField name="remindDays" label={pt.remindDays} type="number" value={f.remindDays} onChange={set('remindDays')} />
        <div className="span-2">
          <TextArea name="note" label={pt.note} value={f.note} onChange={set('note')} rows={2} />
        </div>
        <div className="span-2">
          <FormError error={error} />
          <div className="dialog-actions">
            <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
              {t.cancel}
            </button>
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {pt.save}
            </button>
          </div>
        </div>
      </Form>
    </Dialog>
  );
}

export function PartnersPage() {
  const { org, branchName } = useWorkspace();
  const { claims } = useAuth();
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const list = useAsync(() => (org ? listPartners(org.id) : Promise.resolve(null)), [org?.id]);
  const plans = useAsync(() => (org && adding ? listPlans(org.id) : Promise.resolve(null)), [org?.id, adding]);
  if (!org) return <NoOrgState />;
  const canManage = can(claims, 'partners.manage', org.id);
  const partners = list.data?.partners ?? [];
  return (
    <>
      <header className="page-header">
        <h1>{pt.title}</h1>
        <p className="muted">{pt.intro}</p>
      </header>
      {canManage && (
        <div className="toolbar">
          <button type="button" className="btn btn-filled" onClick={() => setAdding(true)}>
            <Icon name="plus" /> {pt.newPartner}
          </button>
        </div>
      )}
      {notice && <Notice tone="ok">{notice}</Notice>}
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !partners.length ? (
        <EmptyState icon="store" title={pt.none} message={pt.noneHint} />
      ) : (
        <TableWrap label={pt.tableLabel}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{pt.colName}</th>
                <th scope="col">{pt.colCode}</th>
                <th scope="col">{pt.colBranch}</th>
                <th scope="col">{pt.colMembers}</th>
                <th scope="col">{pt.colRenewal}</th>
                <th scope="col">{pt.colStatus}</th>
              </tr>
            </thead>
            <tbody>
              {partners.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link to={paths.adminPartner(p.id)}>{p.name}</Link>
                    <div className="small muted">{pt.kind[p.kind]}</div>
                  </td>
                  <td className="mono">{p.code}</td>
                  <td>{p.branchId ? branchName(p.branchId) : pt.allBranches}</td>
                  <td>{p.memberCount}</td>
                  <td className="nowrap">{day(p.renewalDate)}</td>
                  <td>
                    <PartnerBadge status={p.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {adding &&
        (plans.data ? (
          <PartnerDialog
            orgId={org.id}
            plans={plans.data}
            onClose={() => setAdding(false)}
            onSaved={(name) => {
              setNotice(pt.saved(name));
              list.reload();
            }}
          />
        ) : plans.error ? (
          <ErrorState message={plans.error} onRetry={plans.reload} />
        ) : null)}
    </>
  );
}

function RenewDialog({ orgId, p, onClose, onSaved }: { orgId: string; p: Partner; onClose: () => void; onSaved: () => void }) {
  const [date, setDate] = useState(yearOn(p.renewalDate > today() ? p.renewalDate : today()));
  const { busy, error, issues, submit } = useSubmit(async () => {
    await renewPartner(orgId, p.id, date);
    onSaved();
    onClose();
  });
  return (
    <Dialog title={pt.renewTitle(p.name)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <p className="muted">{pt.renewIntro}</p>
        <TextField name="renewalDate" label={pt.renewDate} type="date" value={date} onChange={setDate} />
        <FormError error={error} />
        <div className="dialog-actions">
          <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
            {t.cancel}
          </button>
          <button type="submit" className="btn btn-filled" disabled={busy}>
            {pt.renew}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

export function PartnerPage() {
  const { partnerId = '' } = useParams();
  const { org, branchName } = useWorkspace();
  const { claims } = useAuth();
  const [open, setOpen] = useState<'edit' | 'renew' | 'end' | null>(null);
  const data = useAsync(() => (org ? getPartner(org.id, partnerId) : Promise.resolve(null)), [org?.id, partnerId]);
  const plans = useAsync(() => (org && open === 'edit' ? listPlans(org.id) : Promise.resolve(null)), [org?.id, open]);
  if (!org) return <NoOrgState />;
  if (data.loading && !data.data) return <SkeletonRows rows={6} />;
  if (data.error || !data.data) return <ErrorState message={data.error ?? ''} onRetry={data.reload} />;
  const { partner: p, members, figures, plans: sold } = data.data;
  // One with every branch is head office's: changed only by someone with every branch.
  const canManage = can(claims, 'partners.manage', org.id, p.branchId ?? '*');
  return (
    <>
      <p>
        <Link to={paths.adminPartners}>{pt.back}</Link>
      </p>
      <header className="page-header">
        <h1>{p.name}</h1>
        <p className="muted">
          {pt.kind[p.kind]} · <span className="mono">{p.code}</span> · {p.branchId ? branchName(p.branchId) : pt.allBranches} · <PartnerBadge status={p.status} />
        </p>
      </header>
      {p.status === 'LAPSED' && <Notice tone="warn">{pt.lapsedNote}</Notice>}
      {p.status === 'ENDED' && <Notice tone="warn">{pt.endedNote}</Notice>}
      {canManage && p.status !== 'ENDED' && (
        <div className="toolbar">
          <button type="button" className="btn btn-outlined" onClick={() => setOpen('edit')}>
            {pt.editPartner(p.name)}
          </button>
          <button type="button" className="btn btn-filled" onClick={() => setOpen('renew')}>
            {pt.renew}
          </button>
          <button type="button" className="btn btn-text danger" onClick={() => setOpen('end')}>
            {pt.end}
          </button>
        </div>
      )}
      <section className="card" aria-labelledby="partner-terms">
        <h2 id="partner-terms">{pt.terms}</h2>
        <p>
          {pt.termsDiscount(p.terms.discountBps / 100)} · {pt.termsPlans(p.terms.planIds.length)}
          {p.terms.specialPrices.length > 0 && ` · ${pt.termsSpecial(p.terms.specialPrices.length)}`} · {pt.termsBillTo(p.terms.billTo)}
        </p>
        <p className="muted small">{pt.dates(day(p.startDate), day(p.renewalDate))}</p>
        <p className="small">
          {p.contact.name} · <PhoneLink number={p.contact.phone} name={p.contact.name} />
          {p.contact.email && ` · ${p.contact.email}`}
        </p>
        {p.note && <p className="small muted">{p.note}</p>}
      </section>
      <section aria-labelledby="partner-figures">
        <h2 id="partner-figures">{pt.figures}</h2>
        <div className="stats">
          <Stat value={figures.members} label={pt.figMembers} />
          <Stat value={figures.withPlan} label={pt.figWithPlan} />
          <Stat value={figures.plansSold} label={pt.figPlansSold} />
          <Stat value={money(figures.soldMinor)} label={pt.figSold} />
          <Stat value={money(figures.partnerOffMinor)} label={pt.figOff} />
          {p.terms.billTo === 'PARTNER' && <Stat value={money(figures.partnerPaysMinor)} label={pt.figPartnerPays} />}
        </div>
      </section>
      <section aria-labelledby="partner-members">
        <h2 id="partner-members">{pt.members}</h2>
        {!members.length ? (
          <p className="muted">{pt.noMembers}</p>
        ) : (
          <TableWrap label={pt.membersLabel}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{pt.colMember}</th>
                  <th scope="col">{pt.colBranch}</th>
                  <th scope="col">{pt.colPlan}</th>
                  <th scope="col">{pt.colEnds}</th>
                  <th scope="col">{pt.colVia}</th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.memberId}>
                    <td>
                      <Link to={paths.adminMember(m.memberId)}>{m.fullName}</Link> <span className="mono small">{m.code}</span>
                    </td>
                    <td>{branchName(m.branchId)}</td>
                    <td>{m.planName ?? '—'}</td>
                    <td className="nowrap">{m.subscriptionEndsAt ? day(m.subscriptionEndsAt) : '—'}</td>
                    <td>{pt.via[m.via]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </section>
      {sold.length > 0 && (
        <section aria-labelledby="partner-plans">
          <h2 id="partner-plans">{pt.plansSold}</h2>
          <TableWrap label={pt.plansLabel}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{pt.colDate}</th>
                  <th scope="col">{pt.colMember}</th>
                  <th scope="col">{pt.colPlan}</th>
                  <th scope="col">{pt.colAmount}</th>
                  <th scope="col">{pt.colOff}</th>
                  <th scope="col">{pt.colPays}</th>
                </tr>
              </thead>
              <tbody>
                {sold.map((s) => (
                  <tr key={s.subscriptionId}>
                    <td className="nowrap">{s.createdAt ? day(s.createdAt) : '—'}</td>
                    <td>
                      <Link to={paths.adminMember(s.memberId)}>{s.memberName}</Link>
                    </td>
                    <td>{s.planName}</td>
                    <td>{money(s.amountMinor)}</td>
                    <td>{money(s.partnerOffMinor)}</td>
                    <td>{pt.paidBy[s.billTo]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </section>
      )}
      {open === 'edit' && plans.data && <PartnerDialog orgId={org.id} existing={p} plans={plans.data} onClose={() => setOpen(null)} onSaved={() => data.reload()} />}
      {open === 'edit' && plans.error && <ErrorState message={plans.error} onRetry={plans.reload} />}
      {open === 'renew' && <RenewDialog orgId={org.id} p={p} onClose={() => setOpen(null)} onSaved={data.reload} />}
      {open === 'end' && (
        <ConfirmWithReason
          title={pt.end}
          body={pt.endBody}
          confirmLabel={pt.end}
          onClose={() => setOpen(null)}
          onConfirm={async (reason) => {
            await endPartner(org.id, p.id, reason);
            setOpen(null);
            data.reload();
          }}
        />
      )}
    </>
  );
}
