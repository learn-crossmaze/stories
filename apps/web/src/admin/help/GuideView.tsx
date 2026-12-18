import { ROLES, type Role } from '../../generated/rbac';
import { HELP_INDEX } from '../../generated/help';
import type { Guide } from '../../help/kit';
import { Badge } from '../../shared/ui';
import { hp } from '../../strings/help';
import { FlowChart } from './FlowChart';

// One Help guide, as the Help page and "Help for this page" show it: what it is for, the steps of each job, its flow
// charts, what is good to know, and the pictures that have been taken (help/kit.ts).

export const roleName = (r: string) => (r in ROLES ? ROLES[r as Role].label : r);

/** `level` is the heading level of the guide's sections (2 on the Help page, under its <h1>; 3 inside a dialog). */
export function GuideView({ guide, level = 2 }: { guide: Guide; level?: 2 | 3 }) {
  const H = `h${level}` as 'h2' | 'h3';
  const captured = new Set(HELP_INDEX.find((e) => e.key === guide.key)?.captured ?? []);
  const shots = (guide.shots ?? []).filter((s) => captured.has(s.file));
  return (
    <div className="guide">
      <p className="guide-summary">{guide.summary}</p>
      <dl className="guide-facts">
        <div>
          <dt>{hp.whereLabel}</dt>
          <dd>{guide.where}</dd>
        </div>
        <div>
          <dt>{hp.forRoles}</dt>
          <dd className="guide-roles">
            {guide.roles.map((r) => (
              <Badge key={r} tone="info">
                {roleName(r)}
              </Badge>
            ))}
          </dd>
        </div>
      </dl>
      {guide.tasks.map((task) => (
        <section key={task.title} className="guide-task">
          <H>{task.title}</H>
          <ol aria-label={hp.stepsOf(task.title)}>
            {task.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </section>
      ))}
      {guide.flows.length > 0 && (
        <section className="guide-flows">
          <H>{hp.flowHeading}</H>
          {guide.flows.map((f) => (
            <FlowChart key={f.title} flow={f} />
          ))}
        </section>
      )}
      {guide.tips.length > 0 && (
        <section className="guide-tips">
          <H>{hp.tipsHeading}</H>
          <ul>
            {guide.tips.map((tip) => (
              <li key={tip}>{tip}</li>
            ))}
          </ul>
        </section>
      )}
      {shots.length > 0 && (
        <section className="guide-shots">
          <H>{hp.shotsHeading}</H>
          {shots.map((s) => (
            <figure key={s.file}>
              <img src={`/help/${s.file}`} alt={s.caption} loading="lazy" />
              <figcaption>{s.caption}</figcaption>
            </figure>
          ))}
        </section>
      )}
    </div>
  );
}
