// Facility → Tasks (docs/FACILITY.md §2): the branch's tasks as a board (open, in progress, on hold, done to attest,
// closed this week), with tiles (open, overdue, urgent, average days to close) and filters (whose, priority, category,
// overdue, words); older closed tasks a page at a time; a new task raised directly by a manager. Those who work on the
// branch's tasks see all of them, everyone else the ones they raised or were given. Server: functions/src/upkeep.
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { type Column, COLUMNS, createTask, listTasks, type UpkeepStatus, type UpkeepTask, upkeepSummary, type Urgency, URGENCIES } from '../../data/upkeep';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, Icon, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { uk } from '../../strings/upkeep';
import { Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useSubmit } from '../components/Dialog';
import { BranchOrAll, Notice, Stat } from '../components/kit';
import { useControl } from '../useControl';
import { useWorkspace } from '../Workspace';
import { dayWords, FileField, PHOTO_ACCEPT, photoTypeOk } from '../cash/parts';
import { AssetField, assigneeText, CategoryField, categoryText, isDay, PriorityField, stepLines, StepsField, TaskBadge, UrgencyBadge, useAssignee } from './parts';

/** The board column a task is in. */
const columnOf = (s: UpkeepStatus): Column | null => (s === 'OPEN' || s === 'IN_PROGRESS' || s === 'ON_HOLD' || s === 'DONE' ? s : s === 'CLOSED' || s === 'CLOSED_UNATTESTED' ? 'CLOSED' : null);

type Who = 'all' | 'mineUnassigned' | 'mine';
const WHO: Who[] = ['all', 'mineUnassigned', 'mine'];

/** A new task raised by a manager: open at once, given to someone (or nobody yet), with its steps. */
function NewTaskDialog({ orgId, branchId, onClose, onDone }: { orgId: string; branchId: string; onClose: () => void; onDone: (r: { taskId: string; number: string }) => void }) {
  const { facilityCategories } = useControl();
  const [title, setTitle] = useState('');
  const [where, setWhere] = useState('');
  const [details, setDetails] = useState('');
  const [urgency, setUrgency] = useState<Urgency>('NORMAL');
  const [category, setCategory] = useState('');
  const [dueOn, setDueOn] = useState('');
  const [assetId, setAssetId] = useState('');
  const [steps, setSteps] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const who = useAssignee(orgId, branchId, null, true);
  const errors = {
    title: title.trim().length >= 3 ? undefined : uk.titleError,
    where: where.trim().length >= 2 ? undefined : uk.whereError,
    dueOn: dueOn && !isDay(dueOn) ? uk.dueError : undefined,
    photo: photo && !photoTypeOk(photo) ? uk.photoWrongType : undefined,
    to: who.error,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const r = await createTask(
      orgId,
      branchId,
      {
        title: title.trim(),
        where: where.trim(),
        details: details.trim(),
        urgency,
        category: category || null,
        dueOn: dueOn || null,
        assetId: assetId || null,
        to: who.to,
        subtasks: stepLines(steps),
      },
      photo,
    );
    onDone(r);
    onClose();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Dialog title={uk.newTitle} onClose={onClose} busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField name="title" label={uk.title} hint={uk.titleHint} value={title} onChange={setTitle} error={err('title')} />
        <TextField name="where" label={uk.where} hint={uk.whereHint} value={where} onChange={setWhere} error={err('where')} />
        <TextArea name="details" label={uk.details} value={details} onChange={setDetails} />
        <PriorityField value={urgency} onChange={setUrgency} />
        <CategoryField list={facilityCategories} value={category} onChange={setCategory} />
        <TextField name="dueOn" label={uk.dueLabel} hint={uk.dueHint} type="date" value={dueOn} onChange={setDueOn} error={err('dueOn')} />
        <AssetField orgId={orgId} branchId={branchId} value={assetId} onChange={setAssetId} />
        {who.fields(touched)}
        <StepsField value={steps} onChange={setSteps} />
        <FileField name="photo.content" label={uk.photo} hint={uk.photoHint} file={photo} onChange={setPhoto} error={err('photo')} accept={PHOTO_ACCEPT} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={uk.newTask} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

/** One task on the board: its number (a link to its page), what and where, and what matters about it now. */
function TaskCard({ task, branch }: { task: UpkeepTask; branch?: string }) {
  const { facilityCategories } = useControl();
  return (
    <li className="board-card">
      <p className="board-card-head">
        <Link to={paths.opsUpkeepTask(task.taskId)} aria-label={uk.open(task.number)}>
          {task.number}
        </Link>{' '}
        <UrgencyBadge status={task.urgency} />
        {task.status === 'CLOSED_UNATTESTED' && (
          <>
            {' '}
            <TaskBadge status={task.status} />
          </>
        )}
      </p>
      <p className="board-card-title">{task.title}</p>
      <p className="small muted">
        {branch ? `${branch} · ` : ''}
        {task.where}
        {task.category ? ` · ${categoryText(facilityCategories, task.category)}` : ''}
      </p>
      <p className="small">{assigneeText(task)}</p>
      {task.status === 'ON_HOLD' && task.hold && <p className="small muted">{task.hold.reason}</p>}
      <p className="small">
        {task.status === 'DONE' && task.attestBy
          ? uk.attestBy(dayWords(task.attestBy))
          : task.closedOn && columnOf(task.status) === 'CLOSED'
            ? uk.closedOn(dayWords(task.closedOn))
            : task.dueOn
              ? uk.dueWords(dayWords(task.dueOn))
              : null}
        {task.overdue && <span className="field-error"> · {uk.overdue}</span>}
      </p>
      {(task.subtasks.length > 0 || task.commentCount > 0) && (
        <p className="small muted">
          {[task.subtasks.length ? uk.stepsDone(task.subtasksDone, task.subtasks.length) : '', task.commentCount ? uk.comments(task.commentCount) : ''].filter(Boolean).join(' · ')}
        </p>
      )}
    </li>
  );
}

/** The board; with every branch shown (D181) each card names its branch. */
function Board({ tasks, allBranches }: { tasks: UpkeepTask[]; allBranches: boolean }) {
  const { branchName } = useWorkspace();
  return (
    <div className="board" role="region" aria-label={uk.boardLabel}>
      {COLUMNS.map((col) => {
        const list = tasks.filter((task) => columnOf(task.status) === col);
        const headingId = `board-${col}`;
        return (
          <section key={col} className="board-col" aria-labelledby={headingId}>
            <h3 id={headingId} className="board-col-head">
              <span aria-hidden="true">
                {uk.column[col]} <span className="board-count">{list.length}</span>
              </span>
              <span className="sr-only">{uk.columnCount(uk.column[col], list.length)}</span>
            </h3>
            {list.length ? (
              <ul className="board-list">
                {list.map((task) => (
                  <TaskCard key={task.taskId} task={task} branch={allBranches ? branchName(task.branchId) : undefined} />
                ))}
              </ul>
            ) : (
              <p className="muted small">{uk.columnEmpty}</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** The closed and cancelled tasks, newest first, a page at a time. */
function ClosedTasks({ orgId, branchId }: { orgId: string; branchId: string | null }) {
  const { branchName } = useWorkspace();
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const list = useAsync(() => Promise.all(pages.map((after) => listTasks(orgId, branchId, 'CLOSED', after))), [orgId, branchId, pages.length]);
  const rows = (list.data ?? []).flatMap((p) => p.tasks);
  const next = list.data?.[list.data.length - 1]?.next ?? null;
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  if (!rows.length) return <p className="muted">{uk.noneMatch}</p>;
  return (
    <>
      <TableWrap label={uk.closedTitle}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{uk.colNumber}</th>
              <th scope="col">{uk.colWhat}</th>
              {!branchId && <th scope="col">{t.branchColumn}</th>}
              <th scope="col">{uk.colWho}</th>
              <th scope="col">{uk.colClosed}</th>
              <th scope="col">{uk.colStatus}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((task) => (
              <tr key={task.taskId}>
                <td className="nowrap">
                  <Link to={paths.opsUpkeepTask(task.taskId)} aria-label={uk.open(task.number)}>
                    {task.number}
                  </Link>
                </td>
                <td>
                  {task.title}
                  <div className="small muted">{task.where}</div>
                </td>
                {!branchId && <td>{branchName(task.branchId)}</td>}
                <td>{assigneeText(task)}</td>
                <td className="nowrap">{task.closedOn ? dayWords(task.closedOn) : task.updatedAt ? dayWords(task.updatedAt.slice(0, 10)) : '—'}</td>
                <td>
                  <TaskBadge status={task.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {next && (
        <p>
          <button type="button" className="btn btn-outlined" onClick={() => setPages((p) => [...p, next])} disabled={list.loading}>
            {uk.loadMore}
          </button>
        </p>
      )}
    </>
  );
}

function Tiles({ orgId, branchId }: { orgId: string; branchId: string }) {
  const sum = useAsync(() => upkeepSummary(orgId, branchId), [orgId, branchId]);
  if (!sum.data) return sum.error ? null : <SkeletonRows rows={1} />;
  const s = sum.data;
  return (
    <div className="stats">
      <Stat label={uk.tileOpen} value={s.open} note={s.toAttest ? uk.tileToAttest(s.toAttest) : undefined} />
      <Stat label={uk.tileOverdue} value={s.overdue} tone={s.overdue ? 'bad' : undefined} to={s.overdue ? `${paths.opsFacility}?overdue=1` : undefined} />
      <Stat label={uk.tileUrgent} value={s.urgent} tone={s.urgent ? 'warn' : undefined} to={s.urgent ? `${paths.opsFacility}?priority=URGENT` : undefined} />
      <Stat label={uk.tileAverage} value={s.averageDaysToClose ?? uk.tileNone} note={uk.tileAverageNote} />
    </div>
  );
}

/** One branch's tasks, or (`branchId` null, "All branches", D181) every branch's. */
function BranchBoard({ orgId, branchId }: { orgId: string; branchId: string | null }) {
  const navigate = useNavigate();
  const { claims, user } = useAuth();
  const { facilityCategories } = useControl();
  const [params, setParams] = useSearchParams();
  const askedWho = params.get('mine') === '1' ? 'mine' : params.get('who');
  const who: Who = (WHO as string[]).includes(askedWho ?? '') ? (askedWho as Who) : 'all';
  const askedPriority = params.get('priority') ?? '';
  const priority = (URGENCIES as readonly string[]).includes(askedPriority) ? (askedPriority as Urgency) : '';
  const category = params.get('category') ?? '';
  const overdueOnly = params.get('overdue') === '1';
  const closedView = params.get('view') === 'closed';
  const [words, setWords] = useState('');
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const manager = can(claims, 'upkeep.manage', orgId, branchId ?? undefined);
  const board = useAsync(() => listTasks(orgId, branchId, 'OPEN'), [orgId, branchId]);
  const worker = board.data?.worker ?? false;
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (key === 'who') next.delete('mine');
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const uid = user?.uid ?? '';
  const q = words.trim().toLowerCase();
  const shown = (board.data?.tasks ?? []).filter((task) => {
    const mine = task.assignee?.kind === 'STAFF' && task.assignee.uid === uid;
    if (who === 'mine' && !mine) return false;
    if (who === 'mineUnassigned' && !mine && task.assignee) return false;
    if (priority && task.urgency !== priority) return false;
    if (category && (task.category ?? '') !== category) return false;
    if (overdueOnly && !task.overdue) return false;
    if (q && ![task.number, task.title, task.where].some((s) => s.toLowerCase().includes(q))) return false;
    return true;
  });
  const filtered = who !== 'all' || !!priority || !!category || overdueOnly || !!q;
  return (
    <div className="section">
      <div className="page-header-row">
        {board.data && <p className="muted">{worker ? uk.intro : uk.introStaff}</p>}
        <div className="toolbar">
          {manager && !branchId && (
            <span id="task-one-branch" className="muted small">
              {t.oneBranchHint}
            </span>
          )}
          {manager && (
            <button type="button" className="btn btn-filled" disabled={!branchId} aria-describedby={branchId ? undefined : 'task-one-branch'} onClick={() => setAdding(true)}>
              <Icon name="plus" /> {uk.newTask}
            </button>
          )}
          <Link className="btn btn-outlined" to={paths.opsReportProblem}>
            {uk.reportLink}
          </Link>
        </div>
      </div>
      {done && <Notice tone="ok">{done}</Notice>}
      {worker && branchId && <Tiles orgId={orgId} branchId={branchId} />}
      {closedView ? (
        <>
          <p>
            <button type="button" className="btn btn-text" onClick={() => set('view', '')}>
              {uk.hideClosed}
            </button>
          </p>
          <h3>{uk.closedTitle}</h3>
          <ClosedTasks orgId={orgId} branchId={branchId} />
        </>
      ) : (
        <>
          <fieldset className="toolbar filters">
            <legend className="sr-only">{uk.filters}</legend>
            <SelectField
              label={uk.who}
              value={who}
              onChange={(v) => set('who', v === 'all' ? '' : v)}
              options={[
                { value: 'all', label: uk.whoAll },
                { value: 'mineUnassigned', label: uk.whoMineUnassigned },
                { value: 'mine', label: uk.whoMine },
              ]}
            />
            <SelectField
              label={uk.priority}
              value={priority}
              onChange={(v) => set('priority', v)}
              options={[{ value: '' as const, label: uk.priorityAll }, ...URGENCIES.map((u) => ({ value: u, label: uk.urgency[u] }))]}
            />
            <SelectField
              label={uk.categoryLabel}
              value={category}
              onChange={(v) => set('category', v)}
              options={[{ value: '', label: uk.categoryAll }, ...facilityCategories.map((c) => ({ value: c.key, label: categoryText(facilityCategories, c.key) }))]}
            />
            <TextField label={uk.search} hint={uk.searchHint} type="search" value={words} onChange={setWords} />
            <label className="check">
              <input type="checkbox" checked={overdueOnly} onChange={(e) => set('overdue', e.target.checked ? '1' : '')} /> {uk.overdueOnly}
            </label>
            {filtered && (
              <button
                type="button"
                className="btn btn-text"
                onClick={() => {
                  setWords('');
                  setParams({}, { replace: true });
                }}
              >
                {uk.clearFilters}
              </button>
            )}
          </fieldset>
          {board.loading && !board.data ? (
            <SkeletonRows />
          ) : board.error && !board.data ? (
            <ErrorState message={board.error} onRetry={board.reload} />
          ) : !board.data?.tasks.length ? (
            <EmptyState icon="wrench" title={uk.empty} message={uk.emptyHint} />
          ) : (
            <>
              {board.data.more && <Notice tone="warn">{uk.more}</Notice>}
              {!shown.length && <p className="muted">{uk.noneMatch}</p>}
              <Board tasks={shown} allBranches={!branchId} />
            </>
          )}
          <p>
            <button type="button" className="btn btn-text" onClick={() => set('view', 'closed')}>
              {uk.showClosed}
            </button>
          </p>
        </>
      )}
      {adding && branchId && (
        <NewTaskDialog
          orgId={orgId}
          branchId={branchId}
          onClose={() => setAdding(false)}
          onDone={(r) => {
            setDone(uk.created(r.number));
            navigate(paths.opsUpkeepTask(r.taskId));
          }}
        />
      )}
    </div>
  );
}

/** Facility → Tasks. */
export function UpkeepPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{uk.tasksTitle}</PageTitle>
      </header>
      <BranchOrAll>{(branchId) => <BranchBoard key={branchId ?? '*'} orgId={org.id} branchId={branchId} />}</BranchOrAll>
    </>
  );
}
