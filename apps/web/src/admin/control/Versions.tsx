import { type Role, ROLES } from '../../generated/rbac';
import { build, versionOf } from '../../shared/buildInfo';
import { when } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { Badge } from '../../shared/ui';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { type Audience, type Release, RELEASES, releasesByDay } from '../changelog';

// Master control → Versions (Super Admins, as in LITMUS): which build this console runs, and every release with who
// it affects (admin/changelog.ts). Each site shows its own build: open it on staging and production to compare.

const longDay = new Intl.DateTimeFormat('en-IN', { dateStyle: 'long', timeZone: 'UTC' });
/** "17 December 2026" for a YYYY-MM-DD day, the same everywhere. */
export const dayName = (date: string) => longDay.format(new Date(`${date}T00:00:00Z`));

const isRole = (a: Audience): a is Role => a in ROLES;
export const audienceName = (a: Audience) => (isRole(a) ? ROLES[a].label : (ct.audience[a] ?? a));

export function ReleaseEntry({ release }: { release: Release }) {
  return (
    <article className="release">
      <h4>{release.title}</h4>
      <p className="release-for">
        <span className="muted">{ct.releaseFor}</span>
        {release.for.map((a) => (
          <Badge key={a} tone="info">
            {audienceName(a)}
          </Badge>
        ))}
      </p>
      <ul>
        {release.lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </article>
  );
}

export function VersionsPage({ releases = RELEASES }: { releases?: Release[] }) {
  return (
    <>
      <header className="page-header">
        <PageTitle>{ct.versionsTitle}</PageTitle>
        <p className="muted">{ct.versionsIntro}</p>
      </header>
      <section className="card" aria-labelledby="this-build">
        <h2 id="this-build" className="h3">
          {ct.thisBuild}
        </h2>
        <dl className="version-facts">
          <div>
            <dt>{ct.buildVersion}</dt>
            <dd>{versionOf()}</dd>
          </div>
          <div>
            <dt>{ct.buildBuiltAt}</dt>
            <dd>{build.builtAt ? when(build.builtAt) : ct.buildUnknown}</dd>
          </div>
          <div>
            <dt>{ct.buildCommit}</dt>
            <dd>
              <code>{build.commit || t.localBuild}</code>
            </dd>
          </div>
          <div>
            <dt>{ct.buildSite}</dt>
            <dd>{window.location.host}</dd>
          </div>
        </dl>
      </section>
      <section className="section" aria-labelledby="releases">
        <h2 id="releases">{ct.releasesHeading}</h2>
        {releasesByDay(releases).map((d) => (
          <section key={d.date} className="card release-day" aria-labelledby={`release-${d.date}`}>
            <h3 id={`release-${d.date}`}>{dayName(d.date)}</h3>
            {d.releases.map((r) => (
              <ReleaseEntry key={r.title} release={r} />
            ))}
          </section>
        ))}
      </section>
    </>
  );
}
