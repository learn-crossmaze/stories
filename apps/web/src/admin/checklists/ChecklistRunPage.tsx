// Facility → Checklists → one checklist (docs/BRANCH_OPS.md §2, docs/FACILITY.md §8): filled in by the person on duty,
// each item under its heading answered OK, Not OK or N/A with a note (needed for Not OK and N/A) and the photos asked
// for, saved for later or sent; the Not OK items become one facility task. Where the checklist asks for it, a second
// person accepts it or sends it back to be corrected. Read as it was sent, or missed, by those who set or review them.
// Server: functions/src/checklists/runs.ts.
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { type Answer, ANSWERS, type AnswerValue, fetchRunPhoto, getRun, type Item, reviewRun, type Run, saveDraft, saveRunPhoto, submitRun } from '../../data/checklists';
import { paths } from '../../paths';
import { viewFiles } from '../../shared/fileView';
import { when } from '../../shared/format';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ck } from '../../strings/checklists';
import { uk } from '../../strings/upkeep';
import { FormError, TextArea, useAction } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords, PHOTO_ACCEPT, photoTypeOk } from '../cash/parts';
import { RunBadge } from './ChecklistsPage';

type Draft = Record<string, { answer: AnswerValue | null; note: string }>;

/** What still stands in the way of sending each item (none: it may be sent). */
export function itemProblems(items: Item[], draft: Draft, photos: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of items) {
    const a = draft[item.key];
    if (!a || a.answer === null) out[item.key] = ck.answerMissing;
    else if (a.answer !== 'OK' && a.note.trim().length === 0) out[item.key] = ck.noteMissing;
    else if (a.answer !== 'NA' && item.needsPhoto && !photos[item.key]) out[item.key] = ck.photoMissing;
  }
  return out;
}

/** The items under their headings, in the checklist's order (a run of items with the same heading shows together). */
export function sectionsOf(items: Item[]): { title: string; items: Item[] }[] {
  const out: { title: string; items: Item[] }[] = [];
  for (const item of items) {
    const title = item.section ?? '';
    const last = out[out.length - 1];
    if (last && last.title === title) last.items.push(item);
    else out.push({ title, items: [item] });
  }
  return out;
}

function ItemRow({
  orgId,
  run,
  item,
  answer,
  problem,
  editable,
  onAnswer,
  onPhoto,
}: {
  orgId: string;
  run: Run;
  item: Item;
  answer: { answer: AnswerValue | null; note: string };
  problem?: string;
  editable: boolean;
  onAnswer: (a: { answer: AnswerValue | null; note: string }) => void;
  onPhoto: () => void;
}) {
  const upload = useAction();
  const photoId = run.photos[item.key];
  const name = `item-${item.key}`;
  const choose = (file: File | null) => {
    if (!file) return;
    if (!photoTypeOk(file)) {
      upload.setError(uk.photoWrongType);
      return;
    }
    void upload.run(async () => {
      await saveRunPhoto(orgId, run.runId, item.key, file);
      onPhoto();
    });
  };
  return (
    <li className="card">
      <fieldset className="choices" aria-invalid={!!problem}>
        <legend>
          {item.label}
          {item.needsPhoto && <span className="small muted"> · {ck.needsPhoto}</span>}
        </legend>
        {editable ? (
          <div className="row">
            {ANSWERS.map((a) => (
              <label key={a} className="check">
                <input type="radio" name={name} checked={answer.answer === a} onChange={() => onAnswer({ ...answer, answer: a })} /> {ck.answer[a]}
              </label>
            ))}
          </div>
        ) : (
          <p className={answer.answer === 'NOT_OK' ? 'field-error' : undefined}>{answer.answer === null ? '—' : ck.answer[answer.answer]}</p>
        )}
        {editable ? (
          <div className="field">
            <label htmlFor={`${name}-note`}>{answer.answer === 'NOT_OK' || answer.answer === 'NA' ? ck.itemNoteNeeded : ck.itemNote}</label>
            <input id={`${name}-note`} value={answer.note} maxLength={300} aria-describedby={`${name}-hint`} onChange={(e) => onAnswer({ ...answer, note: e.target.value })} />
            <span id={`${name}-hint`} className="field-hint">
              {ck.itemNoteHint}
            </span>
          </div>
        ) : (
          answer.note && <p className="muted">{answer.note}</p>
        )}
        <div className="row">
          {photoId && (
            <button
              type="button"
              className="btn btn-text"
              aria-label={ck.openPhoto(item.label)}
              onClick={() => void viewFiles([{ key: photoId, name: `${run.name} · ${item.label}`, load: () => fetchRunPhoto(orgId, run.runId, photoId) }])}
            >
              {ck.openPhoto(item.label)}
            </button>
          )}
          {editable && (
            <label className="btn btn-outlined">
              {upload.busy ? t.saving : photoId ? ck.retakePhoto : ck.takePhoto}
              <input
                type="file"
                accept={PHOTO_ACCEPT}
                capture="environment"
                className="sr-only"
                aria-label={ck.photoChoose(item.label)}
                disabled={upload.busy}
                onChange={(e) => choose(e.target.files?.[0] ?? null)}
              />
            </label>
          )}
        </div>
        {(problem || upload.error) && <p className="field-error">{upload.error ?? problem}</p>}
      </fieldset>
    </li>
  );
}

/** Accept a sent checklist, or send it back saying what to correct (those who review the branch's checklists). */
function ReviewPanel({ orgId, run, onDone }: { orgId: string; run: Run; onDone: (message: string) => void }) {
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const action = useAction();
  const short = note.trim().length < 3;
  const decide = (decision: 'ACCEPT' | 'SEND_BACK') => {
    if (decision === 'SEND_BACK') {
      setTried(true);
      if (short) return;
    }
    void action.run(async () => {
      await reviewRun(orgId, run.runId, decision, note.trim());
      onDone(decision === 'ACCEPT' ? ck.acceptedDone : ck.sentBackDone);
    });
  };
  return (
    <section className="card" aria-labelledby="run-review">
      <h2 id="run-review" className="h3">
        {ck.reviewTitle}
      </h2>
      <p className="muted">{ck.reviewBody}</p>
      <TextArea name="note" label={ck.reviewNote} hint={ck.reviewNoteHint} value={note} onChange={setNote} error={tried && short ? ck.reviewNoteMissing : undefined} />
      <FormError error={action.error} />
      <div className="row">
        <button type="button" className="btn btn-filled" disabled={action.busy} onClick={() => decide('ACCEPT')}>
          {ck.accept}
        </button>
        <button type="button" className="btn btn-outlined" disabled={action.busy} onClick={() => decide('SEND_BACK')}>
          {ck.sendBack}
        </button>
      </div>
    </section>
  );
}

export function ChecklistRunPage() {
  const { runId = '' } = useParams();
  const { org } = useWorkspace();
  const one = useAsync(() => (org ? getRun(org.id, runId) : Promise.resolve(null)), [org?.id, runId]);
  const [draft, setDraft] = useState<Draft>({});
  const [notes, setNotes] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  if (!org) return <NoOrgState />;
  if (one.loading && !one.data) return <SkeletonRows />;
  const data = one.data;
  if (!data) return <ErrorState message={one.error ?? ck.notFound} onRetry={one.reload} />;
  const { run, canFill, canReview } = data;
  // One being filled in starts from what was saved; one sent back from what was sent.
  const stored = run.status === 'OPEN' ? (run.draft ?? run.answers) : (run.answers ?? run.draft);
  const answers: Draft = Object.fromEntries(run.items.map((i) => [i.key, draft[i.key] ?? (stored?.[i.key] as Answer | undefined) ?? { answer: null, note: '' }]));
  const observations = notes ?? run.observations;
  const problems = itemProblems(run.items, answers, run.photos);
  const missing = Object.keys(problems).length;
  const answered = run.items.filter((i) => answers[i.key].answer !== null).length;
  const chosen = (): Record<string, Answer> =>
    Object.fromEntries(
      run.items.flatMap((i) => {
        const a = answers[i.key];
        return a.answer === null ? [] : [[i.key, { answer: a.answer, note: a.note.trim() }]];
      }),
    );
  const save = () =>
    void action.run(async () => {
      await saveDraft(org.id, run.runId, chosen(), observations.trim());
      setDone(ck.draftSaved);
    }, 'save');
  const submit = () => {
    setTried(true);
    if (missing) return;
    void action.run(async () => {
      const r = await submitRun(org.id, run.runId, chosen(), observations.trim());
      setDone([r.late ? ck.submittedLate : ck.submitted, r.task && r.notOk ? ck.taskRaised(r.task.number) : ''].filter(Boolean).join(' '));
      setDraft({});
      setNotes(null);
      one.reload();
    }, 'send');
  };
  const reviewed = run.reviewed;
  const parts = sectionsOf(run.items);
  return (
    <>
      <header className="page-header">
        <p className="muted small">
          <Link to={paths.opsChecklists}>{ck.back}</Link>
        </p>
        <h1>
          {ck.runTitle(run.name, run.periodLabel ?? dayWords(run.day))} <RunBadge status={run.status} />
        </h1>
        <p className="muted">
          {run.frequency ? ck.period[run.frequency] : ck.kind[run.kind]} · {run.dueBy ? ck.dueBy(run.dueBy) : ck.dueOn(dayWords(run.day))}
          {run.lastDay && run.lastDay !== run.day && ` · ${ck.lastDayOn(dayWords(run.lastDay))}`}
          {canFill && ` · ${ck.answered(answered, run.items.length)}`}
        </p>
      </header>
      {done && <Notice tone="ok">{done}</Notice>}
      {run.submittedBy && run.status !== 'OPEN' && <p>{ck.submittedBy(run.submittedBy.name, run.submittedAt ? when(run.submittedAt) : '')}</p>}
      {run.late && run.status !== 'OPEN' && run.status !== 'MISSED' && <Notice tone="warn">{ck.lateNote}</Notice>}
      {run.status === 'MISSED' && <Notice tone="warn">{ck.missedNote}</Notice>}
      {run.status === 'OPEN' && run.late && <Notice tone="warn">{ck.late}</Notice>}
      {reviewed?.decision === 'RETURNED' && run.status === 'RETURNED' && <Notice tone="warn">{ck.sentBackNote(reviewed.note)}</Notice>}
      {reviewed && <p className="muted small">{ck.reviewedBy(reviewed.by.name, ck.status[reviewed.decision])}</p>}
      {run.taskId && run.taskNumber && (
        <p>
          <Link to={paths.opsUpkeepTask(run.taskId)}>{ck.taskLink(run.taskNumber)}</Link>
        </p>
      )}
      {!canFill && (run.status === 'SUBMITTED' || run.status === 'ACCEPTED') && <p className="muted small">{ck.readOnly}</p>}
      {canFill && run.review && <p className="muted small">{ck.willReview}</p>}
      {parts.map((part, at) => (
        <section key={`${part.title}-${at}`} className="section">
          {(part.title || parts.length > 1) && <h2 className="h3">{part.title || ck.general}</h2>}
          <ol className="checklist">
            {part.items.map((item) => (
              <ItemRow
                key={item.key}
                orgId={org.id}
                run={run}
                item={item}
                answer={answers[item.key]}
                problem={tried ? problems[item.key] : undefined}
                editable={canFill}
                onAnswer={(a) => setDraft({ ...draft, [item.key]: a })}
                onPhoto={one.reload}
              />
            ))}
          </ol>
        </section>
      ))}
      {canFill ? (
        <TextArea name="observations" label={ck.observations} hint={ck.observationsHint} value={observations} onChange={setNotes} />
      ) : (
        run.observations && (
          <section className="section" aria-labelledby="run-observations">
            <h2 id="run-observations" className="h3">
              {ck.observations}
            </h2>
            <p>{run.observations}</p>
          </section>
        )
      )}
      {canFill && (
        <section className="card" aria-labelledby="run-submit">
          <h2 id="run-submit" className="h3">
            {ck.submit}
          </h2>
          <p className="muted">{ck.submitBody}</p>
          {tried && missing > 0 && <Notice tone="error">{ck.someMissing(missing)}</Notice>}
          <FormError error={action.error} />
          <div className="row">
            <button type="button" className="btn btn-filled" disabled={action.busy} onClick={submit}>
              {action.pending === 'send' ? t.saving : ck.submit}
            </button>
            {run.status === 'OPEN' && (
              <button type="button" className="btn btn-outlined" disabled={action.busy} onClick={save}>
                {action.pending === 'save' ? t.saving : ck.saveDraft}
              </button>
            )}
          </div>
        </section>
      )}
      {canReview && (
        <ReviewPanel
          orgId={org.id}
          run={run}
          onDone={(message) => {
            setDone(message);
            one.reload();
          }}
        />
      )}
    </>
  );
}
