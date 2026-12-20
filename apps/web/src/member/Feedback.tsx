// The feedback forms of a member's home branch (docs/FEEDBACK.md), on the member home page: each answered once, in a
// dialog. Shown only where the branch has Feedback on (me-overview's `modules.feedback`). Server:
// functions/src/feedback/member.ts.
import { useId, useState } from 'react';

import { answerFeedback, type AnswerableForm, type Answers, filledAnswers, missingAnswers, myFeedback, type Question } from '../data/feedback';
import type { Membership } from '../data/me';
import { Dialog, FormError, useSubmit } from '../shared/Dialog';
import { TextArea } from '../shared/fields';
import { Form, IssueAt } from '../shared/formIssues';
import { day } from '../shared/format';
import { Icon } from '../shared/ui';
import { useAsync } from '../shared/useAsync';
import { t } from '../strings';
import { mt } from '../strings/member';

/** Whether the member's home branch takes feedback in the member app. */
export const feedbackOn = (m: Membership) => m.branch.modules?.feedback === true && m.member.status !== 'CLOSED';

/** One question: a rating from 1 to 5, a choice of options, or a written answer. */
export function QuestionField({ q, value, onChange, error }: { q: Question; value: number | string | undefined; onChange: (v: number | string) => void; error?: string }) {
  const id = useId();
  const label = `${q.label}${q.required ? '' : ` ${mt.feedbackOptional}`}`;
  if (q.kind === 'TEXT') {
    return <TextArea name={`answers.${q.key}`} label={label} value={typeof value === 'string' ? value : ''} onChange={onChange} rows={3} error={error} />;
  }
  const choices =
    q.kind === 'RATING'
      ? [1, 2, 3, 4, 5].map((n) => ({ value: n as number | string, label: String(n), title: mt.feedbackRating(n) }))
      : q.options.map((o) => ({ value: o as number | string, label: o, title: o }));
  return (
    <fieldset className={`choices answer-choices answer-${q.kind.toLowerCase()}`} aria-describedby={error ? `${id}-error` : undefined}>
      <legend>{label}</legend>
      <div className="answer-options">
        {choices.map((c) => (
          <label key={String(c.value)} className="answer-option" title={c.title}>
            <input type="radio" name={`${id}-${q.key}`} checked={value === c.value} onChange={() => onChange(c.value)} aria-label={q.kind === 'RATING' ? c.title : undefined} />
            <span aria-hidden={q.kind === 'RATING' || undefined}>{c.label}</span>
          </label>
        ))}
      </div>
      {q.kind === 'RATING' && (
        <p className="answer-scale small muted" aria-hidden="true">
          <span>{mt.feedbackPoor}</span>
          <span>{mt.feedbackExcellent}</span>
        </p>
      )}
      <IssueAt name={`answers.${q.key}`} id={`${id}-error`} value={value} error={error} />
    </fieldset>
  );
}

function AnswerDialog({ m, form, onClose, onSent }: { m: Membership; form: AnswerableForm; onClose: () => void; onSent: () => void }) {
  const [answers, setAnswers] = useState<Answers>({});
  const [touched, setTouched] = useState(false);
  const missing = missingAnswers(form.questions, answers);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (missing.length) return;
    await answerFeedback(m, form.id, filledAnswers(answers));
    onSent();
    onClose();
  });
  return (
    <Dialog title={form.title} subtitle={form.intro || undefined} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues} className="answer-form">
        {form.questions.map((q) => (
          <QuestionField
            key={q.key}
            q={q}
            value={answers[q.key]}
            onChange={(v) => setAnswers((a) => ({ ...a, [q.key]: v }))}
            error={touched && missing.includes(q.key) ? mt.feedbackNeeded : undefined}
          />
        ))}
        <FormError error={error} />
        <div className="dialog-actions">
          <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={busy}>
            {t.cancel}
          </button>
          <button type="submit" className="btn btn-filled" disabled={busy}>
            {busy ? t.saving : mt.feedbackSend}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

export function FeedbackForms({ m }: { m: Membership }) {
  const forms = useAsync(() => myFeedback(m), [m.orgId, m.memberId, m.branch.id]);
  const [open, setOpen] = useState<AnswerableForm | null>(null);
  const [thanks, setThanks] = useState(false);
  // Nothing to ask (or the list could not be read): the home page carries on without it.
  if (!forms.data?.length) return null;
  return (
    <section className="section card feedback-card" aria-labelledby="fb-member">
      <h2 id="fb-member">{mt.feedbackTitle}</h2>
      <p className="muted">{mt.feedbackIntro}</p>
      {thanks && (
        <p className="notice notice-ok" role="status">
          {mt.feedbackThanks}
        </p>
      )}
      <ul className="todo-list">
        {forms.data.map((f) => (
          <li key={f.id}>
            {f.answered ? (
              <span className="todo-done">
                <Icon name="check" /> {f.title} · {mt.feedbackAnswered}
              </span>
            ) : (
              <button type="button" className="btn btn-text" onClick={() => setOpen(f)}>
                <Icon name="chat" /> {mt.feedbackAnswer(f.title)}
                {f.closesOn && <span className="muted small"> · {mt.feedbackCloses(day(f.closesOn))}</span>}
              </button>
            )}
          </li>
        ))}
      </ul>
      {open && (
        <AnswerDialog
          m={m}
          form={open}
          onClose={() => setOpen(null)}
          onSent={() => {
            setThanks(true);
            forms.reload();
          }}
        />
      )}
    </section>
  );
}
