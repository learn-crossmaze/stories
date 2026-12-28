// An asset's facility tasks, on its page (docs/FACILITY.md §3): those raised about it, newest first, each a link to its
// page. Shown to those who work on the branch's tasks where Facility tasks are on. Server: upkeep-assetTasks.
import { Link } from 'react-router';

import { assetTasks } from '../../data/upkeep';
import { paths } from '../../paths';
import { ErrorState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { uk } from '../../strings/upkeep';
import { dayWords } from '../cash/parts';
import { TaskBadge } from './parts';

export function AssetTasks({ orgId, assetId }: { orgId: string; assetId: string }) {
  const list = useAsync(() => assetTasks(orgId, assetId), [orgId, assetId]);
  return (
    <section className="card" aria-labelledby="asset-tasks">
      <h2 id="asset-tasks" className="h3">
        {uk.assetTasksTitle}
      </h2>
      {list.loading && !list.data ? (
        <SkeletonRows rows={2} />
      ) : !list.data ? (
        <ErrorState message={list.error ?? ''} onRetry={list.reload} />
      ) : !list.data.length ? (
        <p className="muted">{uk.assetTasksEmpty}</p>
      ) : (
        <ul className="plain-list">
          {list.data.map((task) => (
            <li key={task.taskId}>
              <Link to={paths.opsUpkeepTask(task.taskId)} aria-label={uk.open(task.number)}>
                {task.number}
              </Link>{' '}
              {task.title} <TaskBadge status={task.status} /> <span className="muted small">{task.createdAt ? dayWords(task.createdAt.slice(0, 10)) : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
