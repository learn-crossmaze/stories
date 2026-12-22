// Member letters and certificates (docs/MEMBER_LETTERS.md): the register of what was issued at a branch, the dialog
// that issues one (from a member's page, or the member list's Bulk actions), a member's own list, and the templates
// (Master control). Server: functions/src/memberLetters/letters.ts.
import { PageTitle } from '../../shared/pageTitle';
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import {
  type DocTemplate,
  type IssuedLetter,
  issueLetters,
  type Layout,
  listLetters,
  listTemplates,
  MAX_BULK,
  openLetter,
  PLACEHOLDER_NAMES,
  previewLetter,
  saveTemplate,
  setTemplateStatus,
  type TemplateKind,
  withdrawLetter,
} from '../../data/memberLetters';
import { paths } from '../../paths';
import { day } from '../../shared/format';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ml } from '../../strings/memberLetters';
import { ConfirmWithReason, Dialog, Form, FormError, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

const LetterBadge = makeStatusBadge<IssuedLetter['status']>({ ISSUED: 'ok', WITHDRAWN: 'muted' }, ml.status);

/** Issues a template to one member or many (each its own number and code). */
export function IssueLettersDialog({ orgId, memberIds, onClose, onIssued }: { orgId: string; memberIds: string[]; onClose: () => void; onIssued: (message: string) => void }) {
  const templates = useAsync(() => listTemplates(orgId), [orgId]);
  const active = (templates.data?.templates ?? []).filter((x) => x.status === 'ACTIVE');
  const [chosen, setChosen] = useState('');
  const [challenge, setChallenge] = useState('');
  const [send, setSend] = useState(true);
  const preview = useAction();
  const templateId = chosen || active[0]?.id || '';
  const template = active.find((x) => x.id === templateId);
  const needsChallenge = !!template && `${template.heading}\n${template.body}`.includes('challenge_name');
  const { busy, error, issues, submit } = useSubmit(async () => {
    if (!templateId) return;
    const r = await issueLetters(orgId, { docTemplateId: templateId, memberIds, challenge: challenge.trim(), send });
    onIssued(ml.issued(r.issued.length, r.skipped));
    onClose();
  });
  return (
    <Dialog title={ml.issueTo(memberIds.length)} onClose={onClose} busy={busy || preview.busy}>
      {memberIds.length > MAX_BULK ? (
        <Notice tone="warn">{ml.tooMany(MAX_BULK)}</Notice>
      ) : templates.loading && !templates.data ? (
        <SkeletonRows rows={2} />
      ) : templates.error ? (
        <ErrorState message={templates.error} onRetry={templates.reload} />
      ) : (
        <Form onSubmit={submit} issues={issues}>
          <p className="muted">{ml.issueIntro}</p>
          <SelectField name="docTemplateId" label={ml.template} value={templateId} onChange={setChosen} options={active.map((x) => ({ value: x.id, label: x.title }))} />
          {needsChallenge && <TextField name="challenge" label={ml.challenge} hint={ml.challengeHint} value={challenge} onChange={setChallenge} />}
          <label className="check">
            <input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} /> {ml.sendToMember}
          </label>
          <FormError error={error ?? preview.error} />
          <div className="dialog-actions">
            <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
              {t.cancel}
            </button>
            <button
              type="button"
              className="btn btn-outlined"
              disabled={busy || preview.busy || !templateId}
              onClick={() => void preview.run(() => previewLetter(orgId, templateId, memberIds[0], challenge.trim()))}
            >
              {ml.preview}
            </button>
            <button type="submit" className="btn btn-filled" disabled={busy || !templateId}>
              {ml.issueButton}
            </button>
          </div>
        </Form>
      )}
    </Dialog>
  );
}

function LetterRows({ orgId, letters, onChanged, showMember }: { orgId: string; letters: IssuedLetter[]; onChanged: () => void; showMember: boolean }) {
  const { claims } = useAuth();
  const opening = useAction();
  const [withdrawing, setWithdrawing] = useState<IssuedLetter | null>(null);
  return (
    <>
      <FormError error={opening.error} />
      <TableWrap label={ml.tableLabel}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{ml.colNumber}</th>
              <th scope="col">{ml.colTitle}</th>
              {showMember && <th scope="col">{ml.colMember}</th>}
              <th scope="col">{ml.colIssued}</th>
              <th scope="col">{ml.colStatus}</th>
              <th scope="col">
                <span className="sr-only">{ml.colActions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {letters.map((l) => (
              <tr key={l.id}>
                <td className="mono nowrap">{l.number}</td>
                <td>{l.title}</td>
                {showMember && (
                  <td>
                    <Link to={paths.adminMember(l.memberId)}>{l.memberName}</Link> <span className="mono small">{l.memberCode}</span>
                  </td>
                )}
                <td className="nowrap">{day(l.issuedOn)}</td>
                <td>
                  <LetterBadge status={l.status} />
                  {l.status === 'ISSUED' && <div className="small muted">{ml.send[l.send]}</div>}
                  {l.withdrawnReason && <div className="small muted">{l.withdrawnReason}</div>}
                </td>
                <td className="row">
                  <button type="button" className="btn btn-text" disabled={opening.busy} onClick={() => void opening.run(() => openLetter(orgId, l.id))}>
                    {ml.open}
                    <span className="sr-only"> {l.number}</span>
                  </button>
                  {l.status === 'ISSUED' && can(claims, 'memberLetters.manage', orgId, l.branchId) && (
                    <button type="button" className="btn btn-text danger" onClick={() => setWithdrawing(l)}>
                      {ml.withdraw}
                      <span className="sr-only"> {l.number}</span>
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {withdrawing && (
        <ConfirmWithReason
          title={`${ml.withdraw} ${withdrawing.number}`}
          body={ml.withdrawBody}
          confirmLabel={ml.withdraw}
          onClose={() => setWithdrawing(null)}
          onConfirm={async (reason) => {
            await withdrawLetter(orgId, withdrawing.id, reason);
            setWithdrawing(null);
            onChanged();
          }}
        />
      )}
    </>
  );
}

/** On a member's page: what they were issued, and a button to issue another. */
export function MemberLettersSection({ orgId, memberId }: { orgId: string; memberId: string }) {
  const list = useAsync(() => listLetters(orgId, { memberId }), [orgId, memberId]);
  const [issuing, setIssuing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <section className="card" aria-labelledby="member-letters">
      <h2 id="member-letters">{ml.memberLetters}</h2>
      {notice && <Notice tone="ok">{notice}</Notice>}
      {list.loading && !list.data ? (
        <SkeletonRows rows={2} />
      ) : list.error ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !list.data?.letters.length ? (
        <p className="muted">{ml.memberNone}</p>
      ) : (
        <LetterRows orgId={orgId} letters={list.data.letters} onChanged={list.reload} showMember={false} />
      )}
      <button type="button" className="btn btn-outlined" onClick={() => setIssuing(true)}>
        {ml.issue}
      </button>
      {issuing && (
        <IssueLettersDialog
          orgId={orgId}
          memberIds={[memberId]}
          onClose={() => setIssuing(false)}
          onIssued={(m) => {
            setNotice(m);
            list.reload();
          }}
        />
      )}
    </section>
  );
}

function Register({ orgId, branchId }: { orgId: string; branchId: string }) {
  const list = useAsync(() => listLetters(orgId, { branchId }), [orgId, branchId]);
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error || !list.data) return <ErrorState message={list.error ?? ''} onRetry={list.reload} />;
  if (!list.data.letters.length) return <EmptyState icon="folder" title={ml.none} message={ml.noneHint} />;
  return <LetterRows orgId={orgId} letters={list.data.letters} onChanged={list.reload} showMember />;
}

export function MemberLettersPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{ml.title}</PageTitle>
        <p className="muted">{ml.intro}</p>
      </header>
      <NeedBranch>{(branchId) => <Register key={branchId} orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}

// ------------------------------------------------------------------ templates

const KINDS: TemplateKind[] = ['WELCOME', 'CHALLENGE', 'MEMBERSHIP', 'CUSTOM'];
const LAYOUTS: Layout[] = ['LETTER', 'CERTIFICATE'];

function TemplateDialog({ orgId, existing, onClose, onSaved }: { orgId: string; existing?: DocTemplate; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    title: existing?.title ?? '',
    kind: existing?.kind ?? ('CUSTOM' as TemplateKind),
    layout: existing?.layout ?? ('LETTER' as Layout),
    heading: existing?.heading ?? '',
    body: existing?.body ?? '',
  });
  const [touched, setTouched] = useState(false);
  const set =
    <K extends keyof typeof f>(k: K) =>
    (v: (typeof f)[K]) =>
      setF((x) => ({ ...x, [k]: v }));
  const problems = {
    title: f.title.trim().length >= 3 ? undefined : ml.titleError,
    heading: f.heading.trim().length >= 3 ? undefined : ml.headingError,
    body: f.body.trim().length >= 10 ? undefined : ml.bodyError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(problems).some(Boolean)) return;
    await saveTemplate(orgId, existing?.id ?? null, { title: f.title.trim(), kind: f.kind, layout: f.layout, heading: f.heading.trim(), body: f.body.trim() });
    onSaved();
    onClose();
  });
  const err = (k: keyof typeof problems) => (touched ? problems[k] : undefined);
  return (
    <Dialog title={existing ? ml.editTemplate(existing.title) : ml.newTemplate} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="title" label={ml.titleLabel} hint={ml.titleHint} value={f.title} onChange={set('title')} error={err('title')} />
        <SelectField<TemplateKind> name="kind" label={ml.kindLabel} value={f.kind} onChange={set('kind')} options={KINDS.map((k) => ({ value: k, label: ml.kind[k] }))} />
        <SelectField<Layout> name="layout" label={ml.layoutLabel} value={f.layout} onChange={set('layout')} options={LAYOUTS.map((k) => ({ value: k, label: ml.layout[k] }))} />
        <TextField name="heading" label={ml.heading} hint={ml.headingHint} value={f.heading} onChange={set('heading')} error={err('heading')} />
        <div className="span-2">
          <TextArea name="body" label={ml.body} hint={ml.bodyHint} value={f.body} onChange={set('body')} rows={10} error={err('body')} />
        </div>
        <details className="numbering-help span-2">
          <summary>{ml.placeholders}</summary>
          <ul className="plain-list">
            {PLACEHOLDER_NAMES.map((p) => (
              <li key={p}>
                <span className="mono small">{`{{${p}}}`}</span> <span className="muted small">{ml.placeholderAbout[p]}</span>
              </li>
            ))}
          </ul>
        </details>
        <div className="span-2">
          <FormError error={error} />
          <div className="dialog-actions">
            <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
              {t.cancel}
            </button>
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {ml.save}
            </button>
          </div>
        </div>
      </Form>
    </Dialog>
  );
}

export function LetterTemplatesPage() {
  const { org } = useWorkspace();
  const list = useAsync(() => (org ? listTemplates(org.id) : Promise.resolve(null)), [org?.id]);
  const [editing, setEditing] = useState<DocTemplate | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const status = useAction();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{ml.templatesTitle}</PageTitle>
        <p className="muted">{ml.templatesIntro}</p>
      </header>
      <div className="toolbar">
        <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
          <Icon name="plus" /> {ml.newTemplate}
        </button>
      </div>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={status.error} />
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error || !list.data ? (
        <ErrorState message={list.error ?? ''} onRetry={list.reload} />
      ) : (
        <ul className="plain-list">
          {list.data.templates.map((x) => (
            <li key={x.id} className="card">
              <div>
                <strong>{x.title}</strong> <span className="muted small">{ml.kind[x.kind]}</span>
                {x.builtIn && <span className="muted small"> · {ml.builtIn}</span>}
                {x.status === 'ARCHIVED' && <span className="muted small"> · {ml.archived}</span>}
                <p className="small muted">{x.heading}</p>
              </div>
              <div className="row">
                <button type="button" className="btn btn-text" onClick={() => setEditing(x)}>
                  {ml.editTemplate(x.title)}
                </button>
                <button
                  type="button"
                  className="btn btn-text"
                  disabled={status.busy}
                  onClick={() =>
                    void status.run(async () => {
                      await setTemplateStatus(org.id, x.id, x.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE');
                      list.reload();
                    })
                  }
                >
                  {x.status === 'ACTIVE' ? ml.archive : ml.restore}
                  <span className="sr-only"> {x.title}</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <TemplateDialog
          orgId={org.id}
          existing={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setNotice(ml.saved);
            list.reload();
          }}
        />
      )}
    </>
  );
}
