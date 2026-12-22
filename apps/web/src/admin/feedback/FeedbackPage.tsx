// Members → Feedback (docs/FEEDBACK.md): the feedback forms of the branches someone manages feedback at, a form's
// editor (rating, choice and written questions), and publishing and closing. A form's results are on its own page
// (FeedbackResults.tsx). Server: functions/src/feedback/forms.ts.
import { PageTitle } from '../../shared/pageTitle';
import { useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { closeForm, type FormInput, type FormStatus, type FormSummary, formResults, listForms, publishForm, type QuestionInput, type QuestionKind, saveForm } from '../../data/feedback';
import { paths } from '../../paths';
import { confirmAsk } from '../../shared/askHost';
import { todayIST } from '../../shared/dates';
import { day } from '../../shared/format';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { fb } from '../../strings/feedback';
import { Dialog, DialogActions, Form, FormError, IssueAt, MultiPick, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

/** Limits the server keeps too (functions/src/feedback/model.ts). */
const MAX_QUESTIONS = 15;
const MAX_OPTIONS = 8;

export const FormStatusBadge = makeStatusBadge<FormStatus>({ DRAFT: 'muted', PUBLISHED: 'ok', CLOSED: 'warn' }, fb.status);

/** A question while it is being written: a choice's options as lines of text. */
interface DraftQuestion {
  kind: QuestionKind;
  label: string;
  required: boolean;
  options: string;
}

const blankQuestion = (kind: QuestionKind = 'RATING'): DraftQuestion => ({ kind, label: '', required: kind !== 'TEXT', options: '' });
const toDraft = (q: QuestionInput): DraftQuestion => ({ kind: q.kind, label: q.label, required: q.required, options: q.options.join('\n') });
const linesOf = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
const fromDraft = (q: DraftQuestion): QuestionInput => ({ kind: q.kind, label: q.label.trim(), required: q.required, options: q.kind === 'CHOICE' ? linesOf(q.options) : [] });

/** What the editor starts from: a form to change (with its id and version), a copy of one, or nothing. */
export interface EditorStart {
  form?: FormInput & { id?: string; version?: number; status?: FormStatus };
  copy?: boolean;
}

/** A form's editor. A published or closed form keeps its questions: they show, but only its other parts change. */
export function FormEditor({
  orgId,
  start,
  branches,
  onClose,
  onSaved,
}: {
  orgId: string;
  start: EditorStart;
  branches: { id: string; name: string }[];
  onClose: () => void;
  onSaved: (title: string) => void;
}) {
  const f0 = start.form;
  const editing = !!(f0?.id && !start.copy);
  const locked = editing && f0?.status !== 'DRAFT';
  const [f, setF] = useState({
    title: f0 ? (start.copy ? fb.copyTitle(f0.title) : f0.title) : '',
    intro: f0?.intro ?? '',
    audience: f0?.audience ?? 'ANYONE',
    closesOn: start.copy ? '' : (f0?.closesOn ?? ''),
    // A copy keeps only the branches the person may still choose.
    branchIds: (f0?.branchIds ?? (branches.length === 1 ? [branches[0].id] : [])).filter((b) => !start.copy || branches.some((x) => x.id === b)),
  });
  const [questions, setQuestions] = useState<DraftQuestion[]>(() => (f0?.questions.length ? f0.questions.map(toDraft) : [blankQuestion()]));
  const [touched, setTouched] = useState(false);
  const set =
    <K extends keyof typeof f>(k: K) =>
    (v: (typeof f)[K]) =>
      setF((s) => ({ ...s, [k]: v }));
  const setQ = (i: number, patch: Partial<DraftQuestion>) => setQuestions((qs) => qs.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const move = (i: number, by: number) =>
    setQuestions((qs) => {
      const out = [...qs];
      const [q] = out.splice(i, 1);
      out.splice(i + by, 0, q);
      return out;
    });
  // A last day already gone may stay as it was (the server's rule too): a finished form's title or branches can still
  // be corrected without moving its last day. Only a newly chosen one must not be in the past.
  const storedLastDay = editing ? (f0?.closesOn ?? '') : '';
  const errors = {
    title: f.title.trim().length >= 3 ? undefined : t.required,
    branchIds: f.branchIds.length ? undefined : fb.needBranch,
    closesOn: f.closesOn && f.closesOn !== storedLastDay && f.closesOn < todayIST() ? fb.lastDayPassed : undefined,
  };
  const questionError = (q: DraftQuestion) =>
    q.label.trim().length < 2
      ? { at: 'label', text: t.required }
      : q.kind === 'CHOICE' && (linesOf(q.options).length < 2 || linesOf(q.options).length > MAX_OPTIONS)
        ? { at: 'options', text: fb.optionsHint }
        : null;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean) || (!locked && questions.some(questionError))) return;
    const body: FormInput = {
      title: f.title.trim(),
      intro: f.intro.trim(),
      audience: f.audience,
      closesOn: f.closesOn || null,
      branchIds: f.branchIds,
      questions: locked && f0 ? f0.questions.map(({ kind, label, required, options }) => ({ kind, label, required, options })) : questions.map(fromDraft),
    };
    await saveForm(orgId, body, editing && f0?.id ? { formId: f0.id, version: f0.version ?? 1 } : undefined);
    onSaved(body.title);
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={editing ? fb.editorEdit : start.copy ? fb.editorCopy : fb.editorNew} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <div className="span-2">
          <TextField name="title" label={fb.title} hint={fb.titleHint} value={f.title} onChange={set('title')} error={err('title')} />
        </div>
        <div className="span-2">
          <TextArea name="intro" label={fb.introLabel} hint={fb.introHint} value={f.intro} onChange={set('intro')} rows={2} />
        </div>
        <SelectField name="audience" label={fb.who} value={f.audience} onChange={set('audience')} options={(['ANYONE', 'MEMBERS'] as const).map((a) => ({ value: a, label: fb.audience[a] }))} />
        <TextField name="closesOn" label={fb.closesOn} hint={fb.closesOnHint} type="date" value={f.closesOn} onChange={set('closesOn')} error={err('closesOn')} />
        <div className="span-2">
          <MultiPick name="branchIds" legend={fb.branches} options={branches.map((b) => ({ value: b.id, label: b.name }))} value={f.branchIds} onChange={set('branchIds')} error={err('branchIds')} />
          <p className="muted small">{fb.branchesHint}</p>
        </div>
        <fieldset className="choices span-2 feedback-questions">
          <legend>{fb.questions}</legend>
          {locked ? (
            <>
              <Notice tone="warn">{fb.locked}</Notice>
              <ol className="feedback-question-list">
                {f0?.questions.map((q, i) => (
                  <li key={i}>
                    <strong>{q.label}</strong>{' '}
                    <span className="muted small">
                      · {fb.kinds[q.kind]}
                      {q.options.length ? `: ${q.options.join(', ')}` : ''}
                    </span>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <>
              <ol className="feedback-question-list">
                {questions.map((q, i) => {
                  const problem = touched ? questionError(q) : null;
                  return (
                    <li key={i} className="feedback-question card">
                      <div className="form-grid">
                        <SelectField
                          name={`questions.${i}.kind`}
                          label={`${fb.questionN(i + 1)}: ${fb.questionKind}`}
                          value={q.kind}
                          onChange={(kind) => setQ(i, { kind, required: kind === 'TEXT' ? false : q.required })}
                          options={(['RATING', 'CHOICE', 'TEXT'] as const).map((k) => ({ value: k, label: fb.kinds[k] }))}
                        />
                        <label className="check feedback-required">
                          <input type="checkbox" checked={q.required} onChange={(e) => setQ(i, { required: e.target.checked })} /> {fb.required}
                        </label>
                        <div className="span-2">
                          <TextField
                            name={`questions.${i}.label`}
                            label={fb.questionLabel}
                            value={q.label}
                            onChange={(label) => setQ(i, { label })}
                            error={problem?.at === 'label' ? problem.text : undefined}
                          />
                        </div>
                        {q.kind === 'CHOICE' && (
                          <div className="span-2">
                            <TextArea
                              name={`questions.${i}.options`}
                              label={fb.options}
                              hint={fb.optionsHint}
                              rows={4}
                              value={q.options}
                              onChange={(options) => setQ(i, { options })}
                              error={problem?.at === 'options' ? problem.text : undefined}
                            />
                          </div>
                        )}
                      </div>
                      <div className="row">
                        <button type="button" className="btn btn-text" onClick={() => move(i, -1)} disabled={i === 0} aria-label={fb.moveUp(i + 1)}>
                          ↑
                        </button>
                        <button type="button" className="btn btn-text" onClick={() => move(i, 1)} disabled={i === questions.length - 1} aria-label={fb.moveDown(i + 1)}>
                          ↓
                        </button>
                        <button
                          type="button"
                          className="btn btn-text"
                          onClick={() => setQuestions((qs) => qs.filter((_, j) => j !== i))}
                          disabled={questions.length === 1}
                          aria-label={fb.remove(i + 1)}
                        >
                          <Icon name="close" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ol>
              {questions.length < MAX_QUESTIONS && (
                <button type="button" className="btn btn-outlined" onClick={() => setQuestions((qs) => [...qs, blankQuestion()])}>
                  <Icon name="plus" /> {fb.addQuestion}
                </button>
              )}
            </>
          )}
          <IssueAt name="questions" value={questions} />
        </fieldset>
        <div className="span-2">
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={fb.save} onCancel={onClose} />
        </div>
      </Form>
    </Dialog>
  );
}

function FormRow({
  form,
  branchName,
  onEdit,
  onCopy,
  onChanged,
}: {
  form: FormSummary;
  branchName: (id: string) => string;
  onEdit: () => void;
  onCopy: () => void;
  onChanged: (message: string) => void;
}) {
  const { org } = useWorkspace();
  const act = useAction();
  if (!org) return null;
  const move = async (to: 'publish' | 'close') => {
    const reopening = to === 'publish' && form.status === 'CLOSED';
    const yes = await confirmAsk(
      to === 'close'
        ? { title: fb.closeAsk, message: fb.closeAskMessage, confirmLabel: fb.close, danger: true }
        : reopening
          ? { title: fb.reopenAsk, message: fb.reopenAskMessage, confirmLabel: fb.reopen }
          : { title: fb.publishAsk, message: fb.publishAskMessage, confirmLabel: fb.publish },
    );
    if (!yes) return;
    const done = await act.run(() => (to === 'close' ? closeForm(org.id, form.id, form.version) : publishForm(org.id, form.id, form.version)), to);
    if (done) onChanged(to === 'close' ? fb.closed(form.title) : fb.published(form.title));
  };
  const names = form.branchIds.map(branchName);
  return (
    <tr>
      <td data-label={fb.colTitle}>
        <Link to={paths.adminFeedbackForm(form.id)}>{form.title}</Link>
        {form.closesOn && (
          <span className="muted small">
            {' '}
            · {fb.closesOn}: {day(form.closesOn)}
          </span>
        )}
      </td>
      <td data-label={fb.colStatus}>
        <FormStatusBadge status={form.status} /> {form.status === 'PUBLISHED' && !form.open && <span className="muted small">{fb.lastDayPassed}</span>}
      </td>
      <td data-label={fb.colWho}>{fb.audienceShort[form.audience]}</td>
      <td data-label={fb.colBranches}>{names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ')}</td>
      <td data-label={fb.colAnswers} className="num">
        {form.answers}
      </td>
      <td data-label={fb.colActions}>
        <div className="row" role="group" aria-label={fb.actionsFor(form.title)}>
          <Link className="btn btn-text" to={paths.adminFeedbackForm(form.id)}>
            {fb.results}
          </Link>
          {form.canEdit && (
            <button type="button" className="btn btn-text" onClick={onEdit}>
              {fb.edit}
            </button>
          )}
          <button type="button" className="btn btn-text" onClick={onCopy}>
            {fb.copy}
          </button>
          {form.canEdit && form.status !== 'PUBLISHED' && (
            <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void move('publish')}>
              {form.status === 'CLOSED' ? fb.reopen : fb.publish}
            </button>
          )}
          {form.canEdit && form.status === 'PUBLISHED' && (
            <button type="button" className="btn btn-text" disabled={act.busy} onClick={() => void move('close')}>
              {fb.close}
            </button>
          )}
        </div>
        {act.error && <span className="field-error">{act.error}</span>}
      </td>
    </tr>
  );
}

export function FeedbackPage() {
  const { claims } = useAuth();
  const { org, myBranches, branchName } = useWorkspace();
  const forms = useAsync(() => (org ? listForms(org.id) : Promise.resolve([])), [org?.id]);
  const [editor, setEditor] = useState<EditorStart | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const load = useAction();
  if (!org) return <NoOrgState />;
  const branches = myBranches.filter((b) => can(claims, 'feedback.manage', org.id, b.id)).map((b) => ({ id: b.id, name: b.name }));
  // Edit and Copy need the questions, which the list leaves out.
  const open = (form: FormSummary, copy: boolean) =>
    void load.run(async () => {
      const r = await formResults(org.id, form.id);
      setEditor({ form: { ...r.form, questions: r.form.questions }, copy });
    }, form.id);
  const changed = (text: string) => {
    setMessage(text);
    forms.reload();
  };
  return (
    <>
      <header className="page-header page-header-row">
        <div>
          <PageTitle>{fb.nav}</PageTitle>
          <p className="muted">{fb.intro}</p>
        </div>
        <div className="row">
          <Link className="btn btn-outlined" to={paths.adminPosters}>
            <Icon name="print" /> {fb.navPosters}
          </Link>
          <button type="button" className="btn btn-filled" onClick={() => setEditor({})} disabled={!branches.length}>
            <Icon name="plus" /> {fb.newForm}
          </button>
        </div>
      </header>
      {message && <Notice tone="ok">{message}</Notice>}
      {load.error && <Notice tone="error">{load.error}</Notice>}
      {forms.loading && !forms.data ? (
        <SkeletonRows />
      ) : forms.error ? (
        <ErrorState message={forms.error} onRetry={forms.reload} />
      ) : !forms.data?.length ? (
        <EmptyState icon="chat" title={fb.none} message={fb.noneHint} />
      ) : (
        <>
          <TableWrap label={fb.listLabel}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{fb.colTitle}</th>
                  <th scope="col">{fb.colStatus}</th>
                  <th scope="col">{fb.colWho}</th>
                  <th scope="col">{fb.colBranches}</th>
                  <th scope="col" className="num">
                    {fb.colAnswers}
                  </th>
                  <th scope="col">{fb.colActions}</th>
                </tr>
              </thead>
              <tbody>
                {forms.data.map((form) => (
                  <FormRow key={form.id} form={form} branchName={branchName} onEdit={() => open(form, false)} onCopy={() => open(form, true)} onChanged={changed} />
                ))}
              </tbody>
            </table>
          </TableWrap>
          {forms.data.some((f) => !f.canEdit) && <p className="muted small">{fb.onlyYours}</p>}
        </>
      )}
      {editor && <FormEditor orgId={org.id} start={editor} branches={branches} onClose={() => setEditor(null)} onSaved={(title) => changed(fb.saved(title))} />}
    </>
  );
}
