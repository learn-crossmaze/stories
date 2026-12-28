// Members → Enquiries (docs/ENQUIRIES.md): a branch's enquiries from people who may join, the follow-ups due today
// (and left from earlier days), and the form to add or change one. One enquiry's page is EnquiryPage.tsx.
// Server: functions/src/enquiries.
import { useEffect, useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { ApiError } from '../../data/api';
import { createEnquiry, dueFollowUps, type Enquiry, enquiryForm, type EnquiryInput, type EnquiryStatus, listEnquiries, type ListView, STATUSES, updateEnquiry } from '../../data/enquiries';
import { choicesToOffer, choiceWords, startChoice } from '../../data/control';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { day } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { PhoneLink } from '../../shared/PhoneLink';
import { Badge, EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { eq } from '../../strings/enquiries';
import { Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useSubmit } from '../components/Dialog';
import { BranchOrAll, Notice, TabPanel, Tabs } from '../components/kit';
import { useControl } from '../useControl';
import { useWorkspace } from '../Workspace';

export const EnquiryStatusBadge = makeStatusBadge<EnquiryStatus>({ NEW: 'info', CONTACTED: 'muted', VISIT_BOOKED: 'warn', JOINED: 'ok', LOST: 'danger' }, eq.status);

/** A day as the page shows it (a YYYY-MM-DD string or milliseconds). */
export const shown = (v: string | number | null) => (v === null ? '—' : day(typeof v === 'number' ? new Date(v) : new Date(`${v}T00:00:00`)));

const blank = (source: string): EnquiryInput => ({ source, name: '', phone: '', email: '', interests: { children: false, adult: false, planId: null }, notes: '', ownerUid: null });

/** The form to add an enquiry at a branch, or to change one (`existing`). */
export function EnquiryDialog({
  orgId,
  branchId,
  existing,
  onClose,
  onSaved,
}: {
  orgId: string;
  branchId: string;
  existing?: Enquiry;
  onClose: () => void;
  onSaved: (enquiryId: string, name: string) => void;
}) {
  const options = useAsync(() => enquiryForm(orgId, branchId), [orgId, branchId]);
  const { sources } = useControl();
  const [f, setF] = useState<EnquiryInput>(() =>
    existing
      ? {
          source: existing.source,
          name: existing.name,
          phone: existing.phone?.replace(/^\+91/, '') ?? '',
          email: existing.email,
          interests: { children: existing.interests.children, adult: existing.interests.adult, planId: existing.interests.planId },
          notes: existing.notes,
          ownerUid: existing.owner?.uid ?? null,
        }
      : // Walk-in, unless the organisation switched it off: then its first source.
        blank(startChoice(sources, 'WALK_IN')),
  );
  // The organisation's lists arrive after the form opened: a new enquiry never starts on a source no longer offered.
  useEffect(() => {
    if (!existing) setF((s) => (sources.some((c) => c.key === s.source && !c.off) ? s : { ...s, source: startChoice(sources, 'WALK_IN') }));
  }, [existing, sources]);
  const [referrerCode, setReferrerCode] = useState('');
  const [followUpOn, setFollowUpOn] = useState('');
  const [followUpNote, setFollowUpNote] = useState('');
  const [touched, setTouched] = useState(false);
  /** The server found someone with this number: what it said, and the save waits for "anyway". */
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const set =
    <K extends keyof EnquiryInput>(k: K) =>
    (v: EnquiryInput[K]) =>
      setF((s) => ({ ...s, [k]: v }));
  const errors = {
    name: f.name.trim().length >= 2 ? undefined : t.required,
    phone: !f.phone.trim() && !f.email.trim() ? eq.phoneHint : undefined,
    followUpOn: followUpOn && followUpOn < todayIST() ? t.required : undefined,
  };
  const save = async (anyway: boolean) => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const input: EnquiryInput = { ...f, name: f.name.trim(), phone: f.phone.trim(), email: f.email.trim(), notes: f.notes.trim() };
    try {
      const r = existing
        ? await updateEnquiry(orgId, existing.id, existing.version, input, anyway)
        : await createEnquiry(orgId, branchId, input, {
            referrerCode: f.source === 'REFERRAL' ? referrerCode.trim() : '',
            followUpOn: followUpOn || null,
            followUpNote: followUpNote.trim(),
            allowDuplicate: anyway,
          });
      onSaved(r.enquiryId, input.name);
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.reason === 'DUPLICATE_ENQUIRY') {
        setDuplicate(e.message);
        return;
      }
      throw e;
    }
  };
  const { busy, error, issues, submit } = useSubmit(() => save(false));
  const anyway = useSubmit(() => save(true));
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  const owners = options.data?.owners ?? [];
  const plans = options.data?.plans ?? [];
  return (
    <Dialog title={existing ? eq.dialogEdit : eq.dialogNew} onClose={onClose} busy={busy || anyway.busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <div className="span-2">
          <TextField name="name" label={eq.name} value={f.name} onChange={set('name')} error={err('name')} autoComplete="off" />
        </div>
        <TextField
          name="phone"
          label={eq.phone}
          type="tel"
          value={f.phone}
          onChange={(v) => {
            setDuplicate(null);
            set('phone')(v);
          }}
          error={err('phone')}
          hint={eq.phoneHint}
          autoComplete="off"
        />
        <TextField name="email" label={eq.email} type="email" value={f.email} onChange={set('email')} autoComplete="off" />
        <SelectField
          name="source"
          label={eq.heardFrom}
          value={f.source}
          onChange={set('source')}
          options={choicesToOffer(sources, existing?.source).map((c) => ({ value: c.key, label: choiceWords(eq.source, sources, c.key) }))}
        />
        <SelectField
          name="interests.planId"
          label={eq.plan}
          value={f.interests.planId ?? ''}
          onChange={(planId) => set('interests')({ ...f.interests, planId: planId || null })}
          options={[{ value: '', label: eq.noPlan }, ...plans.map((p) => ({ value: p.id, label: p.name }))]}
        />
        <fieldset className="choices span-2">
          <legend>{eq.interestedIn}</legend>
          <label className="check">
            <input type="checkbox" checked={f.interests.children} onChange={(e) => set('interests')({ ...f.interests, children: e.target.checked })} /> {eq.forChildren}
          </label>
          <label className="check">
            <input type="checkbox" checked={f.interests.adult} onChange={(e) => set('interests')({ ...f.interests, adult: e.target.checked })} /> {eq.forAdults}
          </label>
        </fieldset>
        {!existing && f.source === 'REFERRAL' && (
          <div className="span-2">
            <TextField name="referrerCode" label={eq.referrerCode} hint={eq.referrerCodeHint} value={referrerCode} onChange={setReferrerCode} autoComplete="off" />
          </div>
        )}
        <div className="span-2">
          <TextArea name="notes" label={eq.notes} hint={eq.notesHint} rows={3} value={f.notes} onChange={set('notes')} />
        </div>
        <div className="span-2">
          <SelectField
            name="ownerUid"
            label={eq.owner}
            hint={eq.ownerHint}
            value={f.ownerUid ?? ''}
            onChange={(uid) => set('ownerUid')(uid || null)}
            options={[{ value: '', label: eq.anyone }, ...owners.map((o) => ({ value: o.uid, label: o.name }))]}
          />
        </div>
        {!existing && (
          <>
            <TextField name="followUpOn" label={eq.firstFollowUp} hint={eq.firstFollowUpHint} type="date" value={followUpOn} onChange={setFollowUpOn} error={err('followUpOn')} />
            <TextField name="followUpNote" label={eq.followUpNote} value={followUpNote} onChange={setFollowUpNote} />
          </>
        )}
        <div className="span-2">
          {options.error && <Notice tone="warn">{options.error}</Notice>}
          {duplicate && (
            <Notice tone="warn">
              {duplicate}{' '}
              <button type="button" className="btn btn-text" disabled={anyway.busy} onClick={() => void anyway.submit()}>
                {existing ? eq.saveAnyway : eq.addAnyway}
              </button>
            </Notice>
          )}
          <FormError error={error ?? anyway.error} />
          <DialogActions busy={busy || anyway.busy} submitLabel={existing ? eq.save : eq.add} onCancel={onClose} />
        </div>
      </Form>
    </Dialog>
  );
}

type View = 'OPEN' | 'DUE' | 'ALL';
const VIEWS: View[] = ['OPEN', 'DUE', 'ALL'];

function EnquiryList({ orgId, branchId, view, status }: { orgId: string; branchId: string | null; view: 'OPEN' | 'ALL'; status: EnquiryStatus | '' }) {
  const { branchName } = useWorkspace();
  const asked: ListView = view === 'ALL' && status ? status : view;
  const list = useAsync(() => listEnquiries(orgId, branchId, asked), [orgId, branchId, asked]);
  const { sources } = useControl();
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  const rows = list.data ?? [];
  if (!rows.length) return <EmptyState icon="chat" title={eq.none} message={eq.noneHint} />;
  return (
    <TableWrap label={eq.listLabel}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{eq.colReceived}</th>
            <th scope="col">{eq.colName}</th>
            {!branchId && <th scope="col">{t.branchColumn}</th>}
            <th scope="col">{eq.colPhone}</th>
            <th scope="col">{eq.colSource}</th>
            <th scope="col">{eq.colStatus}</th>
            <th scope="col">{eq.colOwner}</th>
            <th scope="col">{eq.colNext}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.id}>
              <td className="nowrap">{shown(e.createdAt)}</td>
              <td>
                <Link to={paths.adminEnquiry(e.id)}>{e.name}</Link>
                {e.referrer && (
                  <span className="muted small">
                    {' '}
                    · {eq.referredBy} {e.referrer.name}
                  </span>
                )}
              </td>
              {!branchId && <td>{branchName(e.branchId)}</td>}
              <td className="nowrap">{e.phone ? <PhoneLink number={e.phone} name={e.name} /> : e.email}</td>
              <td>{choiceWords(eq.source, sources, e.source)}</td>
              <td>
                <EnquiryStatusBadge status={e.status} />
              </td>
              <td>{e.owner?.name ?? <span className="muted">{eq.nobody}</span>}</td>
              <td className="nowrap">{e.nextFollowUp ? shown(e.nextFollowUp.dueOn) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function DueList({ orgId, branchId }: { orgId: string; branchId: string | null }) {
  const { branchName } = useWorkspace();
  const [mine, setMine] = useState(false);
  const due = useAsync(() => dueFollowUps(orgId, branchId, mine), [orgId, branchId, mine]);
  const items = due.data?.items ?? [];
  return (
    <>
      <div className="toolbar">
        <label className="check">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> {eq.onlyMine}
        </label>
      </div>
      {due.loading && !due.data ? (
        <SkeletonRows />
      ) : due.error && !due.data ? (
        <ErrorState message={due.error} onRetry={due.reload} />
      ) : !items.length ? (
        <EmptyState icon="check" title={eq.noneDue} message={eq.noneDueHint} />
      ) : (
        <>
          <p className="muted">
            {eq.dueSummary(items.length, items.filter((i) => i.overdue).length)}
            {due.data?.moreOverdue ? ` ${eq.dueMore}` : ''}
          </p>
          <TableWrap label={eq.views.DUE}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{eq.colDue}</th>
                  <th scope="col">{eq.colName}</th>
                  {!branchId && <th scope="col">{t.branchColumn}</th>}
                  <th scope="col">{eq.colPhone}</th>
                  <th scope="col">{eq.colNote}</th>
                  <th scope="col">{eq.colOwner}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id}>
                    <td className="nowrap">{i.overdue ? <Badge tone="danger">{`${eq.overdue}: ${shown(i.dueOn)}`}</Badge> : <Badge tone="warn">{eq.today}</Badge>}</td>
                    <td>
                      <Link to={paths.adminEnquiry(i.enquiryId)}>{i.name}</Link>
                    </td>
                    {!branchId && <td>{branchName(i.branchId)}</td>}
                    <td className="nowrap">{i.phone ? <PhoneLink number={i.phone} name={i.name} /> : '—'}</td>
                    <td className="small">{i.note}</td>
                    <td>{i.owner?.name ?? <span className="muted">{eq.nobody}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </>
      )}
    </>
  );
}

/** One branch's enquiries, or (`branchId` null, "All branches", D181) every branch's. */
function BranchEnquiries({ orgId, branchId }: { orgId: string; branchId: string | null }) {
  const { claims } = useAuth();
  const [params, setParams] = useSearchParams();
  const view: View = VIEWS.includes(params.get('view') as View) ? (params.get('view') as View) : 'OPEN';
  const [status, setStatus] = useState<EnquiryStatus | ''>('');
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<{ id: string; name: string } | null>(null);
  // A new one shows at once: the list is read again.
  const [round, setRound] = useState(0);
  const idBase = useId();
  // Adding is at one branch: with every branch shown, the button says to pick one first.
  const mayManage = can(claims, 'enquiries.manage', orgId, branchId ?? undefined);
  const pick = (v: View) =>
    setParams(
      (p) => {
        if (v === 'OPEN') p.delete('view');
        else p.set('view', v);
        return p;
      },
      { replace: true },
    );
  return (
    <>
      <div className="page-header-row">
        <Tabs idBase={idBase} label={eq.viewsLabel} value={view} onChange={pick} tabs={VIEWS.map((v) => ({ value: v, label: eq.views[v] }))} />
        {mayManage && (
          <span className="row">
            {!branchId && (
              <span id="enquiry-one-branch" className="muted small">
                {t.oneBranchHint}
              </span>
            )}
            <button type="button" className="btn btn-filled" disabled={!branchId} aria-describedby={branchId ? undefined : 'enquiry-one-branch'} onClick={() => setAdding(true)}>
              <Icon name="plus" /> {eq.add}
            </button>
          </span>
        )}
      </div>
      {added && (
        <Notice tone="ok">
          {eq.added(added.name)} <Link to={paths.adminEnquiry(added.id)}>{eq.openMadeEnquiry}</Link>
        </Notice>
      )}
      <TabPanel idBase={idBase} value={view}>
        {view === 'DUE' ? (
          <DueList key={round} orgId={orgId} branchId={branchId} />
        ) : (
          <>
            {view === 'ALL' && (
              <div className="toolbar">
                <div className="segmented" role="group" aria-label={eq.statusFilter}>
                  {(['', ...STATUSES] as const).map((s) => (
                    <button key={s || 'any'} type="button" className="chip" aria-pressed={status === s} onClick={() => setStatus(s)}>
                      {s ? eq.status[s] : eq.allStatuses}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <EnquiryList key={round} orgId={orgId} branchId={branchId} view={view} status={status} />
          </>
        )}
      </TabPanel>
      {adding && branchId && (
        <EnquiryDialog
          orgId={orgId}
          branchId={branchId}
          onClose={() => setAdding(false)}
          onSaved={(id, name) => {
            setAdded({ id, name });
            setRound((r) => r + 1);
          }}
        />
      )}
    </>
  );
}

export function EnquiriesPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{eq.nav}</PageTitle>
        <p className="muted">{eq.intro}</p>
      </header>
      <BranchOrAll>{(branchId) => <BranchEnquiries key={branchId ?? '*'} orgId={org.id} branchId={branchId} />}</BranchOrAll>
    </>
  );
}
