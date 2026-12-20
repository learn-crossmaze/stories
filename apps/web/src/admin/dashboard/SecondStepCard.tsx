import { Link } from 'react-router';

import { stepStatus } from '../../data/secondStep';
import { ROLES, SECOND_STEP_ROLES } from '../../generated/rbac';
import { paths } from '../../paths';
import { useAsync } from '../../shared/useAsync';
import { vt } from '../../strings/secondStep';

/**
 * For Super Admins, while email is not set up: the second sign-in step (docs/RBAC.md §4.2) is skipped until it is,
 * so the dashboard says so, with the way to set email up. Nothing shows once email is set up, or if no role asks for
 * the step.
 */
export function SecondStepOffCard() {
  const status = useAsync(() => (SECOND_STEP_ROLES.length ? stepStatus() : Promise.resolve(null)), [], { cache: 'dash.secondStep' });
  if (status.data?.emailReady !== false) return null;
  return (
    <section className="card dash-card" aria-labelledby="dash-second-step">
      <div className="dash-card-head">
        <h2 id="dash-second-step">{vt.offTitle}</h2>
      </div>
      <p className="notice notice-warn">{vt.offWarning}</p>
      <p className="muted">{vt.offDetail(vt.holders(SECOND_STEP_ROLES.map((r) => ROLES[r].label)))}</p>
      <Link className="btn btn-outlined" to={paths.adminEmail}>
        {vt.offLink}
      </Link>
    </section>
  );
}
