// Members → Feedback → a form's results (docs/FEEDBACK.md): how many answered at the branches the viewer manages
// feedback at, each rating's average and spread, each choice's count, the latest written answers, the link and QR
// code that share it, and every answer as a spreadsheet. Nobody is named: answers are kept without who gave them.
// Server: feedback-results and feedback-responses (functions/src/feedback/forms.ts).
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { env } from '../../config/env';
import { addTallies, average, feedbackPageUrl, formResults, type Question, type ResponseRow, responsesPage, type Results, type Tally } from '../../data/feedback';
import { paths } from '../../paths';
import { day } from '../../shared/format';
import { EmptyState, ErrorState, Icon, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { fb } from '../../strings/feedback';
import { SelectField, useAction } from '../components/Dialog';
import { ExportMenu, type ExportData } from '../components/ExportMenu';
import { QrCode } from '../components/kit';
import { collectPages, EXPORT_CAP, exportName } from '../exports';
import { useWorkspace } from '../Workspace';
import { FormStatusBadge } from './FeedbackPage';

const share = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);

function RatingResult({ q, tally }: { q: Question; tally: Tally }) {
  const r = tally.ratings[q.key];
  const avg = average(r);
  const counts = [5, 4, 3, 2, 1].map((s) => ({ s, n: r?.[`c${s}`] ?? 0 }));
  return (
    <>
      <p className="feedback-average">
        <strong>{avg === null ? fb.noRatings : fb.average(avg)}</strong> {r?.n ? <span className="muted small">· {fb.rated(r.n)}</span> : null}
      </p>
      {r?.n ? (
        <table className="table feedback-spread">
          <caption className="sr-only">{q.label}</caption>
          <tbody>
            {counts.map(({ s, n }) => (
              <tr key={s}>
                <th scope="row">{fb.stars(s)}</th>
                <td className="feedback-bar-cell">
                  <span className="feedback-bar" style={{ width: `${share(n, r.n)}%` }} />
                </td>
                <td className="num">{n}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </>
  );
}

function ChoiceResult({ q, tally }: { q: Question; tally: Tally }) {
  const c = tally.choices[q.key] ?? {};
  const counts = q.options.map((o, i) => ({ o, n: c[`o${i}`] ?? 0 }));
  const total = counts.reduce((s, x) => s + x.n, 0);
  return (
    <table className="table feedback-spread">
      <caption className="sr-only">{q.label}</caption>
      <thead>
        <tr>
          <th scope="col">{fb.colOption}</th>
          <th scope="col" className="num">
            {fb.colCount}
          </th>
          <th scope="col" className="num">
            {fb.colShare}
          </th>
        </tr>
      </thead>
      <tbody>
        {counts.map(({ o, n }) => (
          <tr key={o}>
            <th scope="row">{o}</th>
            <td className="num">{n}</td>
            <td className="num">{share(n, total)}%</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ShareBox({ orgId, results }: { orgId: string; results: Results }) {
  const { branchName } = useWorkspace();
  const copy = useAction();
  const [copied, setCopied] = useState<string | null>(null);
  const { form, branches } = results;
  return (
    <section className="card feedback-share" aria-labelledby="fb-share">
      <h2 id="fb-share">{fb.share}</h2>
      {form.audience !== 'ANYONE' ? (
        <p className="muted">{fb.shareMembersOnly}</p>
      ) : form.status !== 'PUBLISHED' ? (
        <p className="muted">{fb.shareNotPublished}</p>
      ) : (
        <>
          <p className="muted">{fb.shareIntro}</p>
          <ul className="feedback-links">
            {branches.map(({ branchId }) => {
              const url = feedbackPageUrl(env.siteUrl, orgId, branchId);
              return (
                <li key={branchId} className="feedback-link">
                  <QrCode value={url} className="feedback-link-qr" />
                  <div>
                    <strong>{fb.linkFor(branchName(branchId))}</strong>
                    <p className="small feedback-url">{url}</p>
                    <div className="row">
                      <a className="btn btn-text" href={url} target="_blank" rel="noopener noreferrer">
                        <Icon name="external" /> {fb.openLink}
                      </a>
                      <button
                        type="button"
                        className="btn btn-text"
                        onClick={() =>
                          void copy.run(async () => {
                            await navigator.clipboard.writeText(url);
                            setCopied(branchId);
                          })
                        }
                      >
                        {copied === branchId ? fb.linkCopied : fb.copyLink}
                      </button>
                      <Link className="btn btn-text" to={`${paths.adminPosters}?kind=feedback&branch=${encodeURIComponent(branchId)}`}>
                        <Icon name="print" /> {fb.makePoster}
                      </Link>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          {copy.error && <span className="field-error">{copy.error}</span>}
        </>
      )}
    </section>
  );
}

/** Every answer at the branches shown, one row each, the questions as columns. */
export async function buildExport(orgId: string, results: Results, branchName: (id: string) => string): Promise<ExportData> {
  const rows: ResponseRow[] = [];
  let capped = false;
  for (const { branchId } of results.branches) {
    const left = EXPORT_CAP - rows.length;
    if (left <= 0) {
      capped = true;
      break;
    }
    const got = await collectPages<ResponseRow, string>((after) => responsesPage(orgId, results.form.id, branchId, after ?? null).then((p) => ({ items: p.rows, cursor: p.next ?? undefined })), left);
    rows.push(...got.items);
    capped ||= got.capped;
  }
  const qs = results.form.questions;
  return {
    baseName: exportName('feedback', results.form.title),
    capped,
    sheet: {
      name: fb.exportWhat,
      rows: [
        [fb.colBranch, fb.colDate, fb.colFrom, ...qs.map((q) => q.label)],
        ...rows.map((r) => [branchName(r.branchId), r.day, r.source === 'MEMBER' ? fb.fromMember : fb.fromVisitor, ...qs.map((q) => r.answers[q.key] ?? '')]),
      ],
    },
  };
}

function ResultsView({ orgId, results, branch, setBranch }: { orgId: string; results: Results; branch: string; setBranch: (b: string) => void }) {
  const { claims } = useAuth();
  const { branchName } = useWorkspace();
  const { form } = results;
  const tally = addTallies(results.branches.map((b) => b.tally));
  const label = (key: string) => form.questions.find((q) => q.key === key)?.label ?? key;
  return (
    <>
      <p className="breadcrumb">
        <Link to={paths.adminFeedback}>{fb.nav}</Link> / <span>{form.title}</span>
      </p>
      <header className="page-header">
        <h1>{form.title}</h1>
        <p className="row">
          <FormStatusBadge status={form.status} /> <span className="muted">{fb.audience[form.audience]}</span>
        </p>
        <p className="muted">{fb.resultsIntro}</p>
      </header>
      <div className="row feedback-controls">
        <SelectField
          label={fb.showFor}
          value={branch}
          onChange={setBranch}
          options={[{ value: '', label: fb.allMyBranches }, ...form.branchIds.filter((b) => can(claims, 'feedback.manage', orgId, b)).map((b) => ({ value: b, label: branchName(b) }))]}
        />
        <p className="feedback-total">
          <strong>{fb.answers(tally.responses)}</strong>
        </p>
        {tally.responses > 0 && <ExportMenu what={fb.exportWhat} build={() => buildExport(orgId, results, branchName)} />}
      </div>
      {!tally.responses ? (
        <EmptyState icon="chat" title={fb.noAnswers} message="" />
      ) : (
        <ol className="feedback-results">
          {form.questions.map((q, i) => (
            <li key={q.key} className="card">
              <h2 className="feedback-q">
                <span className="muted">{fb.questionN(i + 1)}.</span> {q.label}
              </h2>
              {q.kind === 'RATING' ? <RatingResult q={q} tally={tally} /> : q.kind === 'CHOICE' ? <ChoiceResult q={q} tally={tally} /> : <p>{fb.written(tally.texts[q.key] ?? 0)}</p>}
            </li>
          ))}
        </ol>
      )}
      {form.questions.some((q) => q.kind === 'TEXT') && (
        <section aria-labelledby="fb-comments" className="feedback-comments">
          <h2 id="fb-comments">{fb.comments}</h2>
          {results.comments.length ? (
            <ul>
              {results.comments.map((c, i) => (
                <li key={i} className="card">
                  {c.texts.map((x) => (
                    <figure key={x.key}>
                      <figcaption className="muted small">{label(x.key)}</figcaption>
                      <blockquote>{x.text}</blockquote>
                    </figure>
                  ))}
                  <p className="muted small">
                    {branchName(c.branchId)} · {c.source === 'MEMBER' ? fb.fromMember : fb.fromVisitor} · {day(c.day)}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{fb.noComments}</p>
          )}
        </section>
      )}
      <ShareBox orgId={orgId} results={results} />
    </>
  );
}

export function FeedbackResultsPage() {
  const { formId = '' } = useParams();
  const { org } = useWorkspace();
  const [branch, setBranch] = useState('');
  const data = useAsync(() => (org ? formResults(org.id, formId, branch || undefined) : Promise.resolve(null)), [org?.id, formId, branch]);
  if (!org) return <NoOrgState />;
  if (data.loading && !data.data) return <SkeletonRows rows={8} />;
  if (data.error || !data.data) return <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />;
  return <ResultsView orgId={org.id} results={data.data} branch={branch} setBranch={setBranch} />;
}
