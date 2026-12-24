// The addresses from before Facility was one page of tabs (2026-12-24, D162): an upkeep task's old page and the old
// checklists page with its `?tab=` open their new places. Small on purpose: the console's route table loads it.
import { Navigate, useLocation, useParams } from 'react-router';

import { paths } from '../../paths';

/** `/ops/upkeep/:taskId` → the task's page under Facility. */
export function UpkeepTaskMoved() {
  const { taskId = '' } = useParams();
  return <Navigate to={paths.opsUpkeepTask(taskId)} replace />;
}

/** `/ops/upkeep` → Facility → Tasks; the old `?view=` (overdue, given to me) becomes the board's filter. */
export function UpkeepMoved() {
  const { search } = useLocation();
  const view = new URLSearchParams(search).get('view');
  const to = view === 'OVERDUE' ? `${paths.opsFacility}?overdue=1` : view === 'MINE' ? `${paths.opsFacility}?who=mine` : paths.opsFacility;
  return <Navigate to={to} replace />;
}

/** `/ops/checklists?tab=` → the Facility tab that has it now. */
export function ChecklistsMoved() {
  const { search } = useLocation();
  const tab = new URLSearchParams(search).get('tab');
  const to =
    tab === 'flagged'
      ? paths.opsFacilityCompliance
      : tab === 'templates'
        ? paths.opsChecklistSetup
        : tab === 'schedules'
          ? `${paths.opsChecklistSetup}?tab=schedules`
          : tab === 'history'
            ? `${paths.opsChecklists}?tab=history`
            : paths.opsChecklists;
  return <Navigate to={to} replace />;
}
