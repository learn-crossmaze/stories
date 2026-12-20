// Staff → Circulars (docs/BRANCH_OPS.md §3): the organization's circulars, newest first, with how many of those each
// is for have acknowledged it; writing one (title, text, an optional PDF, the branches, roles and departments it is
// for, and the date to acknowledge by), saved as a draft or published. For HR and the owners. Server:
// functions/src/circulars.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { type Audience, AUDIENCE_ROLES, type Circular, type CircularRow, type CircularStatus, listCirculars, saveCircular } from '../../data/circulars';
import { listDepartments } from '../../data/org';
import { ROLES, type Role } from '../../generated/rbac';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { cc } from '../../strings/circulars';
import { Dialog, Form, FormError, MultiPick, TextArea, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords, FileField } from '../cash/parts';

export const CircularBadge = makeStatusBadge<CircularStatus>({ DRAFT: 'muted', PUBLISHED: 'ok', WITHDRAWN: 'warn' }, cc.status);

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const PDF = 'application/pdf';

/** Who a circular is for, in words. */
export function useAudienceText(orgId: string) {
  const { branchName } = useWorkspace();
  const departments = useAsync(() => listDepartments(orgId), [orgId], { cache: 'circulars.departments' });
  return (a: Audience) =>
    cc.audienceText(
      a.branchIds.map(branchName).join(', '),
      a.roles.map((r) => ROLES[r]?.label ?? r).join(', '),
      a.departmentIds.map((d) => departments.data?.find((x) => x.id === d)?.name ?? d).join(', '),
    );
}

/** A new circular, or changes to one (a published one is replaced by a new version). */
export function CircularDialog({
  orgId,
  existing,
  onClose,
  onSaved,
}: {
  orgId: string;
  existing?: Circular;
  onClose: () => void;
  onSaved: (r: { circularId: string; version: number; status: CircularStatus }) => void;
}) {
  const { branches } = useWorkspace();
  const departments = useAsync(() => listDepartments(orgId), [orgId], { cache: 'circulars.departments' });
  const [title, setTitle] = useState(existing?.title ?? '');
  const [body, setBody] = useState(existing?.body ?? '');
  const [branchIds, setBranchIds] = useState<string[]>(existing?.audience.branchIds ?? []);
  const [roles, setRoles] = useState<string[]>(existing?.audience.roles ?? []);
  const [departmentIds, setDepartmentIds] = useState<string[]>(existing?.audience.departmentIds ?? []);
  const [ackBy, setAckBy] = useState(existing?.ackBy ?? '');
  const [pdf, setPdf] = useState<File | null>(null);
  const [dropPdf, setDropPdf] = useState(false);
  const [touched, setTouched] = useState(false);
  const published = existing?.status === 'PUBLISHED';
  const problems = (publish: boolean) => ({
    title: title.trim().length >= 3 ? undefined : cc.titleError,
    body: body.trim().length >= 10 ? undefined : cc.bodyError,
    ackBy: publish && ackBy && !(isDay(ackBy) && ackBy >= todayIST()) ? cc.ackByError : undefined,
    pdf: pdf && pdf.type !== PDF ? cc.pdfWrongType : undefined,
  });
  const [publishing, setPublishing] = useState(true);
  const errors = problems(publishing);
  const send = (publish: boolean) => async () => {
    setPublishing(publish);
    setTouched(true);
    if (Object.values(problems(publish)).some(Boolean)) return;
    const r = await saveCircular(
      orgId,
      existing?.circularId ?? null,
      { title: title.trim(), body: body.trim(), audience: { branchIds, roles: roles as Role[], departmentIds }, ackBy: ackBy || null, publish },
      { pdf, dropPdf: !pdf && dropPdf },
    );
    onSaved(r);
    onClose();
  };
  const draft = useSubmit(send(false));
  const live = useSubmit(send(true));
  const busy = draft.busy || live.busy;
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={existing ? cc.editTitle(existing.title) : cc.newTitle} onClose={onClose} busy={busy} wide>
      <Form onSubmit={live.submit} issues={live.issues.length ? live.issues : draft.issues}>
        {published && <Notice tone="warn">{cc.replaceNote}</Notice>}
        <TextField name="title" label={cc.title} value={title} onChange={setTitle} error={err('title')} />
        <TextArea name="body" label={cc.body} value={body} onChange={setBody} rows={10} error={err('body')} />
        <FileField name="pdf.content" label={cc.pdf} hint={existing?.pdf && !dropPdf ? cc.pdfKept(existing.pdf.fileName) : cc.pdfHint} file={pdf} onChange={setPdf} error={err('pdf')} accept={PDF} />
        {existing?.pdf && !pdf && (
          <label className="check">
            <input type="checkbox" checked={dropPdf} onChange={(e) => setDropPdf(e.target.checked)} /> {cc.dropPdf}
          </label>
        )}
        <MultiPick
          name="audience.branchIds"
          legend={`${cc.branchesLegend} (${cc.branchesHint})`}
          options={branches.map((b) => ({ value: b.id, label: b.name }))}
          value={branchIds}
          onChange={setBranchIds}
        />
        <MultiPick name="audience.roles" legend={`${cc.rolesLegend} (${cc.rolesHint})`} options={AUDIENCE_ROLES.map((r) => ({ value: r, label: ROLES[r].label }))} value={roles} onChange={setRoles} />
        <MultiPick
          name="audience.departmentIds"
          legend={`${cc.departmentsLegend} (${cc.departmentsHint})`}
          options={(departments.data ?? []).map((d) => ({ value: d.id, label: d.name }))}
          value={departmentIds}
          onChange={setDepartmentIds}
        />
        <TextField name="ackBy" label={cc.ackBy} hint={cc.ackByHint} type="date" value={ackBy} onChange={setAckBy} error={err('ackBy')} />
        <FormError error={live.error ?? draft.error} />
        <div className="dialog-actions">
          <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
            {t.cancel}
          </button>
          {!published && (
            <button type="button" className="btn btn-outlined" disabled={busy} onClick={() => void draft.submit()}>
              {draft.busy ? t.saving : cc.saveDraft}
            </button>
          )}
          <button type="submit" className="btn btn-filled" disabled={busy}>
            {live.busy ? t.saving : published ? cc.publishNew : cc.publish}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function CircularTable({ list, audienceText }: { list: CircularRow[]; audienceText: (a: Audience) => string }) {
  return (
    <TableWrap label={cc.listLabel}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{cc.colTitle}</th>
            <th scope="col">{cc.colFor}</th>
            <th scope="col">{cc.colAckBy}</th>
            <th scope="col">{cc.colAcknowledged}</th>
            <th scope="col">{cc.colStatus}</th>
          </tr>
        </thead>
        <tbody>
          {list.map((c) => (
            <tr key={c.circularId}>
              <td>
                <Link to={paths.adminCircular(c.circularId)} aria-label={cc.open(c.title)}>
                  {c.title}
                </Link>
                {c.version > 1 && <div className="small muted">{cc.version(c.version)}</div>}
              </td>
              <td className="small">{audienceText(c.audience)}</td>
              <td className="nowrap">
                {c.ackBy ? dayWords(c.ackBy) : '—'}
                {c.overdue && <div className="small field-error">{cc.overdue}</div>}
              </td>
              <td>{c.readers === null ? '—' : cc.acknowledgedOf(c.acknowledged ?? 0, c.readers)}</td>
              <td>
                <CircularBadge status={c.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

export function CircularsPage() {
  const { org } = useWorkspace();
  const navigate = useNavigate();
  const orgId = org?.id ?? '';
  const list = useAsync(() => (orgId ? listCirculars(orgId) : Promise.resolve([])), [orgId]);
  const audienceText = useAudienceText(orgId);
  const [adding, setAdding] = useState(false);
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <h1>{cc.nav}</h1>
          <p className="muted">{cc.intro}</p>
        </div>
        <button type="button" className="btn btn-filled" onClick={() => setAdding(true)}>
          <Icon name="plus" /> {cc.newCircular}
        </button>
      </header>
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !list.data?.length ? (
        <EmptyState icon="megaphone" title={cc.empty} message={cc.emptyHint} />
      ) : (
        <CircularTable list={list.data} audienceText={audienceText} />
      )}
      {adding && <CircularDialog orgId={org.id} onClose={() => setAdding(false)} onSaved={(r) => navigate(paths.adminCircular(r.circularId))} />}
    </>
  );
}
