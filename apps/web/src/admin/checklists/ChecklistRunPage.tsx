// Branch work → Branch checklists → one checklist of one day (docs/BRANCH_OPS.md §2): filled in by the person on duty
// (each item ticked, or not with the reason; the photos asked for), submitted once and never changed after; read as
// it was submitted, or missed, by those who set them. Server: functions/src/checklists/runs.ts.
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { type Answer, fetchRunPhoto, getRun, type Item, type Run, saveRunPhoto, submitRun } from '../../data/checklists';
import { paths } from '../../paths';
import { viewFiles } from '../../shared/fileView';
import { when } from '../../shared/format';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ck } from '../../strings/checklists';
import { FormError, useAction } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords, PHOTO_ACCEPT, photoTypeOk } from '../cash/parts';
import { uk } from '../../strings/upkeep';
import { RunBadge } from './ChecklistsPage';

type Draft = Record<string, { done: boolean | null; note: string }>;

/** What still stands in the way of submitting each item (none: it may be sent). */
export function itemProblems(items: Item[], draft: Draft, photos: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of items) {
    const a = draft[item.key];
    if (!a || a.done === null) out[item.key] = ck.answerMissing;
    else if (!a.done && a.note.trim().length === 0) out[item.key] = ck.noteMissing;
    else if (a.done && item.needsPhoto && !photos[item.key]) out[item.key] = ck.photoMissing;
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
  answer: { done: boolean | null; note: string };
  problem?: string;
  editable: boolean;
  onAnswer: (a: { done: boolean | null; note: string }) => void;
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
            <label className="check">
              <input type="radio" name={name} checked={answer.done === true} onChange={() => onAnswer({ ...answer, done: true })} /> {ck.itemDone}
            </label>
            <label className="check">
              <input type="radio" name={name} checked={answer.done === false} onChange={() => onAnswer({ ...answer, done: false })} /> {ck.itemNotDone}
            </label>
          </div>
        ) : (
          <p>{answer.done === null ? '—' : answer.done ? ck.itemDone : ck.itemNotDone}</p>
        )}
        {editable ? (
          <div className="field">
            <label htmlFor={`${name}-note`}>{answer.done === false ? ck.itemNoteNeeded : ck.itemNote}</label>
            <input id={`${name}-note`} value={answer.note} maxLength={300} onChange={(e) => onAnswer({ ...answer, note: e.target.value })} />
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

export function ChecklistRunPage() {
  const { runId = '' } = useParams();
  const { org } = useWorkspace();
  const one = useAsync(() => (org ? getRun(org.id, runId) : Promise.resolve(null)), [org?.id, runId]);
  const [draft, setDraft] = useState<Draft>({});
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  if (!org) return <NoOrgState />;
  if (one.loading && !one.data) return <SkeletonRows />;
  const data = one.data;
  if (!data) return <ErrorState message={one.error ?? ck.notFound} onRetry={one.reload} />;
  const { run, canFill } = data;
  const answers: Draft = Object.fromEntries(run.items.map((i) => [i.key, draft[i.key] ?? (run.answers?.[i.key] as Answer | undefined) ?? { done: null, note: '' }]));
  const problems = itemProblems(run.items, answers, run.photos);
  const missing = Object.keys(problems).length;
  const answered = run.items.filter((i) => answers[i.key].done !== null).length;
  const submit = () => {
    setTried(true);
    if (missing) return;
    void action.run(async () => {
      const r = await submitRun(org.id, run.runId, Object.fromEntries(run.items.map((i) => [i.key, { done: answers[i.key].done === true, note: answers[i.key].note.trim() }])));
      setDone(r.late ? ck.submittedLate : ck.submitted);
      one.reload();
    });
  };
  return (
    <>
      <header className="page-header">
        <p className="muted small">
          <Link to={paths.opsChecklists}>{ck.back}</Link>
        </p>
        <h1>
          {ck.runTitle(run.name, dayWords(run.day))} <RunBadge status={run.status} />
        </h1>
        <p className="muted">
          {ck.kind[run.kind]} · {ck.dueBy(run.dueBy)}
          {canFill && ` · ${ck.answered(answered, run.items.length)}`}
        </p>
      </header>
      {done && <Notice tone="ok">{done}</Notice>}
      {run.status === 'SUBMITTED' && run.submittedBy && <p>{ck.submittedBy(run.submittedBy.name, run.submittedAt ? when(run.submittedAt) : '')}</p>}
      {run.status === 'SUBMITTED' && run.late && <Notice tone="warn">{ck.lateNote}</Notice>}
      {run.status === 'MISSED' && <Notice tone="warn">{ck.missedNote}</Notice>}
      {run.status === 'OPEN' && run.late && <Notice tone="warn">{ck.late}</Notice>}
      {!canFill && run.status === 'SUBMITTED' && <p className="muted small">{ck.readOnly}</p>}
      <ol className="checklist">
        {run.items.map((item) => (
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
      {canFill && (
        <section className="card" aria-labelledby="run-submit">
          <h2 id="run-submit" className="h3">
            {ck.submit}
          </h2>
          <p className="muted">{ck.submitBody}</p>
          {tried && missing > 0 && <Notice tone="error">{ck.someMissing(missing)}</Notice>}
          <FormError error={action.error} />
          <button type="button" className="btn btn-filled" disabled={action.busy} onClick={submit}>
            {action.busy ? t.saving : ck.submit}
          </button>
        </section>
      )}
    </>
  );
}
