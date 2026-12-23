// Hiring → Job openings (docs/HIRING.md §1–2; docs/DECISIONS.md D66): the openings at the viewer's branches, and an
// opening's page with its applications. Those who see hiring at a branch (hiring.view) see its openings and
// candidates; those who manage it (hiring.manage) open, change and close openings and add candidates.
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { uploadOf } from '../../data/cash';
import {
  addApplication,
  type Application,
  applicationsFor,
  getOpening,
  listOpenings,
  type Opening,
  OPENING_STATUSES,
  type OpeningStatus,
  saveOpening,
  setOpeningStatus,
  type Stage,
} from '../../data/hiring';
import { listDesignations } from '../../data/hr';
import { listDepartments } from '../../data/org';
import { listSite } from '../../data/site';
import { paths } from '../../paths';
import { day } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap, type Tone } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { hg } from '../../strings/hiring';
import { FileField, fileTypeOk } from '../cash/parts';
import { Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

const STATUS_TONES: Record<OpeningStatus, Tone> = { OPEN: 'ok', ON_HOLD: 'warn', CLOSED: 'muted' };
export const OpeningBadge = ({ status }: { status: OpeningStatus }) => <Badge tone={STATUS_TONES[status]}>{hg.status[status]}</Badge>;

const STAGE_TONES: Record<Stage, Tone> = { NEW: 'info', SHORTLISTED: 'info', INTERVIEW_BOOKED: 'warn', INTERVIEWED: 'warn', OFFERED: 'ok', JOINED: 'ok', REJECTED: 'muted' };
export const StageBadge = ({ stage }: { stage: Stage }) => <Badge tone={STAGE_TONES[stage]}>{hg.stage[stage]}</Badge>;

function OpeningDialog({ orgId, opening, onClose, onSaved }: { orgId: string; opening: Opening | null; onClose: () => void; onSaved: (id: string) => void }) {
  const { claims } = useAuth();
  const { myBranches, branch } = useWorkspace();
  const mayAt = myBranches.filter((b) => can(claims, 'hiring.manage', orgId, b.id));
  const [branchId, setBranchId] = useState(opening?.branchId ?? (branch && mayAt.some((b) => b.id === branch.id) ? branch.id : (mayAt[0]?.id ?? '')));
  const [title, setTitle] = useState(opening?.title ?? '');
  const [departmentId, setDepartmentId] = useState(opening?.departmentId ?? '');
  const [designationId, setDesignationId] = useState(opening?.designationId ?? '');
  const [positions, setPositions] = useState(String(opening?.positions ?? 1));
  const [notes, setNotes] = useState(opening?.notes ?? '');
  const [siteJobId, setSiteJobId] = useState(opening?.siteJobId ?? '');
  const [touched, setTouched] = useState(false);
  const lists = useAsync(async () => {
    // The website's jobs are listed only to those who manage the website; others keep the link as it is.
    const [departments, titles, jobs] = await Promise.all([listDepartments(orgId), listDesignations(orgId), listSite('job').catch(() => null)]);
    return { departments, titles, jobs };
  }, [orgId]);
  const departments = (lists.data?.departments ?? []).filter((d) => (d.status === 'ACTIVE' && (!d.branchId || d.branchId === branchId)) || d.id === opening?.departmentId);
  const titles = (lists.data?.titles ?? []).filter((d) => d.status === 'ACTIVE' || d.id === opening?.designationId);
  const jobs = lists.data?.jobs ?? null;
  const p = Number(positions);
  const errors = {
    title: title.trim().length < 2 ? t.required : undefined,
    positions: !Number.isInteger(p) || p < 1 || p > 50 ? hg.positionsError : undefined,
    branchId: !branchId ? t.required : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const r = await saveOpening(orgId, {
      ...(opening ? { openingId: opening.id } : {}),
      branchId,
      title: title.trim(),
      departmentId: departmentId || null,
      designationId: designationId || null,
      positions: p,
      notes: notes.trim(),
      siteJobId,
    });
    onSaved(r.openingId);
  });
  return (
    <Dialog title={opening ? hg.editOpening : hg.newOpening} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField label={hg.openingTitle} name="title" value={title} onChange={setTitle} hint={hg.openingTitleHint} error={touched ? errors.title : undefined} />
        <SelectField
          label={hg.branch}
          name="branchId"
          value={branchId}
          onChange={setBranchId}
          options={mayAt.map((b) => ({ value: b.id, label: b.name }))}
          disabled={!!opening && opening.applications > 0}
          hint={opening && opening.applications > 0 ? hg.branchKept : undefined}
          error={touched ? errors.branchId : undefined}
        />
        <SelectField
          label={hg.department}
          name="departmentId"
          value={departmentId}
          onChange={setDepartmentId}
          options={[{ value: '', label: hg.none }, ...departments.map((d) => ({ value: d.id, label: d.name }))]}
        />
        <SelectField
          label={hg.designation}
          name="designationId"
          value={designationId}
          onChange={setDesignationId}
          options={[{ value: '', label: hg.none }, ...titles.map((d) => ({ value: d.id, label: d.name }))]}
        />
        <TextField label={hg.positions} name="positions" type="number" value={positions} onChange={setPositions} error={touched ? errors.positions : undefined} />
        {jobs ? (
          <SelectField
            label={hg.siteJob}
            name="siteJobId"
            value={siteJobId}
            onChange={setSiteJobId}
            hint={hg.siteJobHint}
            options={[
              { value: '', label: hg.none },
              ...(siteJobId && !jobs.some((j) => j.id === siteJobId) ? [{ value: siteJobId, label: hg.siteJobLinked }] : []),
              ...jobs.map((j) => ({ value: j.id, label: j.title })),
            ]}
          />
        ) : (
          siteJobId && <p className="muted small">{hg.siteJobKept}</p>
        )}
        <TextArea label={hg.notes} name="notes" value={notes} onChange={setNotes} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={hg.saveOpening} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function StatusDialog({ orgId, opening, to, onClose, onDone }: { orgId: string; opening: Opening; to: OpeningStatus; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const what = to === 'OPEN' ? hg.reopen : to === 'ON_HOLD' ? hg.hold : hg.close;
  const { busy, error, issues, submit } = useSubmit(async () => {
    await setOpeningStatus(orgId, opening.id, to, reason.trim());
    onDone();
  });
  return (
    <Dialog title={hg.statusTitle(what, opening.title)} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextArea label={hg.statusReason} name="reason" value={reason} onChange={setReason} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={what} onCancel={onClose} danger={to === 'CLOSED'} />
      </Form>
    </Dialog>
  );
}

/** Hiring → Job openings. */
export function OpeningsPage() {
  const { claims } = useAuth();
  const { org, branchName, myBranches } = useWorkspace();
  const scope = org ? branchScope(claims, org.id) : 'ALL';
  const list = useAsync(() => (org ? listOpenings(org.id, scope) : Promise.resolve([])), [org?.id, JSON.stringify(scope)]);
  const [show, setShow] = useState<OpeningStatus | 'ALL'>('OPEN');
  const [where, setWhere] = useState('');
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  if (!org) return <NoOrgState />;
  const mayAdd = myBranches.some((b) => can(claims, 'hiring.manage', org.id, b.id));
  const rows = (list.data ?? []).filter((o) => (show === 'ALL' || o.status === show) && (!where || o.branchId === where));
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <PageTitle>{hg.navOpenings}</PageTitle>
          <p className="muted">{hg.openingsIntro}</p>
        </div>
        {mayAdd && (
          <button type="button" className="btn btn-filled" onClick={() => setAdding(true)}>
            {hg.newOpening}
          </button>
        )}
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <div className="toolbar">
        <SelectField
          label={hg.showLabel}
          name="show"
          value={show}
          onChange={setShow}
          options={[...OPENING_STATUSES.map((s) => ({ value: s, label: hg.status[s] })), { value: 'ALL' as const, label: hg.showAll }]}
        />
        {myBranches.length > 1 && (
          <SelectField label={hg.branch} name="branch" value={where} onChange={setWhere} options={[{ value: '', label: hg.allBranches }, ...myBranches.map((b) => ({ value: b.id, label: b.name }))]} />
        )}
      </div>
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !rows.length ? (
        <EmptyState icon="badge" title={hg.noOpenings} message={hg.noOpeningsHint} />
      ) : (
        <TableWrap label={hg.navOpenings}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{hg.colTitle}</th>
                <th scope="col">{hg.colBranch}</th>
                <th scope="col">{hg.colPlaces}</th>
                <th scope="col">{hg.colApplications}</th>
                <th scope="col">{hg.colStatus}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.id}>
                  <td data-label={hg.colTitle}>
                    <Link to={paths.adminOpening(o.id)}>{o.title}</Link>
                    {(o.departmentName || o.designationName) && <div className="muted small">{[o.departmentName, o.designationName].filter(Boolean).join(' · ')}</div>}
                  </td>
                  <td data-label={hg.colBranch}>{o.branchName || branchName(o.branchId)}</td>
                  <td data-label={hg.colPlaces}>{hg.places(o.filled, o.positions)}</td>
                  <td data-label={hg.colApplications}>{o.applications}</td>
                  <td data-label={hg.colStatus}>
                    <OpeningBadge status={o.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {adding && (
        <OpeningDialog
          orgId={org.id}
          opening={null}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            setNotice(hg.openingSaved);
            list.reload();
          }}
        />
      )}
    </>
  );
}

function AddApplicationDialog({ orgId, opening, onClose, onDone }: { orgId: string; opening: Opening; onClose: () => void; onDone: (seen: number) => void }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [cv, setCv] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const errors = {
    name: name.trim().length < 2 ? t.required : undefined,
    phone: !phone.trim() && !email.trim() ? hg.phoneOrEmail : undefined,
    cv: cv && !fileTypeOk(cv) ? hg.cvError : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const r = await addApplication(orgId, { openingId: opening.id, name: name.trim(), phone: phone.trim(), email: email.trim(), note: note.trim(), cv: cv ? await uploadOf(cv) : null });
    onDone(r.seenBefore);
  });
  return (
    <Dialog title={hg.addApplication} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField label={hg.name} name="name" value={name} onChange={setName} autoComplete="off" error={touched ? errors.name : undefined} />
        <TextField label={hg.phone} name="phone" type="tel" value={phone} onChange={setPhone} autoComplete="off" error={touched ? errors.phone : undefined} />
        <TextField label={hg.email} name="email" type="email" value={email} onChange={setEmail} autoComplete="off" />
        <FileField label={hg.cv} hint={hg.cvHint} file={cv} onChange={setCv} name="cv" error={touched ? errors.cv : undefined} />
        <TextArea label={hg.note} name="note" value={note} onChange={setNote} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={hg.addApplication} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function ApplicationsTable({ apps }: { apps: Application[] }) {
  return (
    <TableWrap label={hg.applications}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{hg.colCandidate}</th>
            <th scope="col">{hg.colApplied}</th>
            <th scope="col">{hg.colStage}</th>
            <th scope="col">{hg.colRating}</th>
          </tr>
        </thead>
        <tbody>
          {apps.map((a) => (
            <tr key={a.id}>
              <td data-label={hg.colCandidate}>
                <Link to={paths.adminApplication(a.id)}>{a.name}</Link>
                <div className="muted small">{[a.phone, a.email].filter(Boolean).join(' · ')}</div>
                {a.source === 'WEBSITE' && <Badge tone="info">{hg.fromWebsite}</Badge>} {a.seenBefore.length > 0 && <Badge tone="warn">{hg.seenBeforeBadge}</Badge>}
              </td>
              <td data-label={hg.colApplied}>{day(a.createdAt)}</td>
              <td data-label={hg.colStage}>
                <StageBadge stage={a.stage} />
              </td>
              <td data-label={hg.colRating}>{a.lastRating !== undefined ? hg.ratingLabel(a.lastRating) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

/** One opening: its details and its candidates by stage. */
export function OpeningPage() {
  const { openingId = '' } = useParams();
  const { claims } = useAuth();
  const { org, branchName } = useWorkspace();
  const data = useAsync(async () => {
    if (!org) return null;
    const opening = await getOpening(org.id, openingId);
    return opening ? { opening, apps: await applicationsFor(org.id, opening) } : null;
  }, [org?.id, openingId]);
  const [dialog, setDialog] = useState<'edit' | 'add' | OpeningStatus | null>(null);
  const [stage, setStage] = useState<Stage | 'ACTIVE' | 'ALL'>('ACTIVE');
  const [notice, setNotice] = useState<string | null>(null);
  const apps = data.data?.apps;
  const counts = useMemo(() => Object.fromEntries((apps ?? []).reduce((m, a) => m.set(a.stage, (m.get(a.stage) ?? 0) + 1), new Map<Stage, number>())), [apps]);
  if (!org) return <NoOrgState />;
  if (data.loading && !data.data) return <SkeletonRows />;
  if (!data.data) return <ErrorState message={data.error ?? hg.openingMissing} onRetry={data.reload} />;
  const { opening } = data.data;
  const mayManage = can(claims, 'hiring.manage', org.id, opening.branchId);
  const shown = (apps ?? []).filter((a) => stage === 'ALL' || (stage === 'ACTIVE' ? a.stage !== 'REJECTED' && a.stage !== 'JOINED' : a.stage === stage));
  const done = (text: string) => {
    setDialog(null);
    setNotice(text);
    data.reload();
  };
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <p className="muted small">
            <Link to={paths.adminHiring}>{hg.back}</Link>
          </p>
          <PageTitle>{opening.title}</PageTitle>
          <p className="muted">
            {[opening.branchName || branchName(opening.branchId), opening.departmentName, opening.designationName, hg.places(opening.filled, opening.positions)].filter(Boolean).join(' · ')}{' '}
            <OpeningBadge status={opening.status} />
          </p>
          {opening.statusReason && <p className="muted small">{opening.statusReason}</p>}
        </div>
        {mayManage && (
          <div className="row-actions">
            {opening.status === 'OPEN' && (
              <button type="button" className="btn btn-filled" onClick={() => setDialog('add')}>
                {hg.addApplication}
              </button>
            )}
            <button type="button" className="btn btn-outlined" onClick={() => setDialog('edit')}>
              {hg.editOpening}
            </button>
            {opening.status !== 'OPEN' && (
              <button type="button" className="btn btn-outlined" onClick={() => setDialog('OPEN')}>
                {hg.reopen}
              </button>
            )}
            {opening.status === 'OPEN' && (
              <button type="button" className="btn btn-text" onClick={() => setDialog('ON_HOLD')}>
                {hg.hold}
              </button>
            )}
            {opening.status !== 'CLOSED' && (
              <button type="button" className="btn btn-text" onClick={() => setDialog('CLOSED')}>
                {hg.close}
              </button>
            )}
          </div>
        )}
      </header>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {opening.notes && <p>{opening.notes}</p>}
      <section className="section" aria-labelledby="apps-h">
        <h2 id="apps-h">{hg.applications}</h2>
        <div className="toolbar">
          <SelectField
            label={hg.showLabel}
            name="stage"
            value={stage}
            onChange={setStage}
            options={[
              { value: 'ACTIVE' as const, label: hg.inProgress },
              ...(['NEW', 'SHORTLISTED', 'INTERVIEW_BOOKED', 'INTERVIEWED', 'OFFERED', 'JOINED', 'REJECTED'] as const).map((s) => ({ value: s, label: `${hg.stage[s]} (${counts[s] ?? 0})` })),
              { value: 'ALL' as const, label: hg.showAll },
            ]}
          />
        </div>
        {!shown.length ? <EmptyState icon="people" title={hg.noApplications} message={hg.noApplicationsHint} /> : <ApplicationsTable apps={shown} />}
      </section>
      {dialog === 'edit' && <OpeningDialog orgId={org.id} opening={opening} onClose={() => setDialog(null)} onSaved={() => done(hg.openingSaved)} />}
      {dialog === 'add' && <AddApplicationDialog orgId={org.id} opening={opening} onClose={() => setDialog(null)} onDone={(seen) => done(hg.added(seen))} />}
      {(dialog === 'OPEN' || dialog === 'ON_HOLD' || dialog === 'CLOSED') && (
        <StatusDialog orgId={org.id} opening={opening} to={dialog} onClose={() => setDialog(null)} onDone={() => done(hg.statusChanged(hg.status[dialog]))} />
      )}
    </>
  );
}
