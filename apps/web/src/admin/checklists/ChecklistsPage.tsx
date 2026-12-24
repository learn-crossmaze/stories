// Facility → Checklists and Checklist setup (docs/BRANCH_OPS.md §2, docs/FACILITY.md): today's checklists for the person
// on duty and, for those who set them, the month's history; on Checklist setup the checklists (templates) and the
// branch's schedules; the late and missed ones of the last 30 days are on Compliance. Server: functions/src/checklists.
import { useId, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import {
  archiveTemplate,
  type BriefRun,
  type ChecklistKind,
  FREQUENCIES,
  type Frequency,
  type HistoryRow,
  KINDS,
  type LibraryChecklist,
  listSchedules,
  listTemplates,
  MAX_GRACE_DAYS,
  MAX_ITEMS,
  PERIOD_FREQUENCIES,
  type PeriodFrequency,
  runHistory,
  type RunStatus,
  saveSchedule,
  saveTemplate,
  type Schedule,
  STANDARD_GRACE_DAYS,
  startPeriod,
  startRun,
  type Template,
  type TodayRow,
  todayChecklists,
  WEEKDAYS,
  type Weekday,
} from '../../data/checklists';
import { paths } from '../../paths';
import { todayIST } from '../../shared/dates';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ck } from '../../strings/checklists';
import { choicesToOffer } from '../../data/control';
import { Dialog, DialogActions, Form, FormError, MultiPick, SelectField, TextArea, TextField, useAction, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice, Stat, TabPanel, Tabs } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';
import { categoryText } from '../upkeep/parts';
import { useControl } from '../useControl';

export const RunBadge = makeStatusBadge<RunStatus | 'NOT_STARTED'>({ NOT_STARTED: 'muted', OPEN: 'info', SUBMITTED: 'ok', RETURNED: 'warn', ACCEPTED: 'ok', MISSED: 'danger' }, ck.status);

type Tab = 'today' | 'history' | 'templates' | 'schedules';
/** The two tabs of Facility this page draws: the day's checklists, and setting them up. */
type Part = 'daily' | 'setup';
const PARTS: Record<Part, [Tab, Tab]> = { daily: ['today', 'history'], setup: ['templates', 'schedules'] };
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** How often a schedule has its checklist, in words. */
export function whenText(s: Pick<Schedule, 'frequency' | 'weekdays' | 'monthDay'>) {
  if (s.frequency === 'DAILY') return ck.frequency.DAILY;
  if (s.frequency === 'WEEKLY')
    return WEEKDAYS.filter((d) => s.weekdays.includes(d))
      .map((d) => ck.weekdayShort[d])
      .join(', ');
  return ck.monthDay(s.monthDay ?? 1);
}

/** When a row is due: by a time today, or on a day and accepted until its last day. */
const dueText = (r: Pick<TodayRow, 'dueBy' | 'day' | 'lastDay'>) => (r.dueBy ? ck.dueBy(r.dueBy) : ck.dueOn(dayWords(r.day)));

/** Runs sent and waiting for the caller's review, or sent back to them: who sent each, when, and how many were not OK. */
function RunList({ id, title, hint, runs, action }: { id: string; title: string; hint: string; runs: BriefRun[]; action: string }) {
  if (!runs.length) return null;
  return (
    <section className="section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <p className="muted">{hint}</p>
      <TableWrap label={title}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{ck.colChecklist}</th>
              <th scope="col">{ck.colBy}</th>
              <th scope="col">{ck.colStatus}</th>
              <th scope="col">
                <span className="sr-only">{action}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.runId}>
                <td>
                  {r.name}
                  <div className="small muted">{r.periodLabel ?? dayWords(r.day)}</div>
                </td>
                <td className="small">{r.submittedBy && r.submittedAt ? ck.sentByOn(r.submittedBy.name, dayWords(r.submittedAt.slice(0, 10))) : '—'}</td>
                <td>
                  <RunBadge status={r.status} />
                  {!!r.notOk && <div className="small field-error">{ck.notOkCount(r.notOk)}</div>}
                  {r.late && <div className="small muted">{ck.late}</div>}
                </td>
                <td>
                  <Link className="btn btn-outlined" to={paths.opsChecklistRun(r.runId)} aria-label={`${action}: ${r.name}`}>
                    {action}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </section>
  );
}

function TodayTab({ orgId, branchId }: { orgId: string; branchId: string }) {
  const navigate = useNavigate();
  const today = useAsync(() => todayChecklists(orgId, branchId), [orgId, branchId]);
  const action = useAction();
  if (today.loading && !today.data) return <SkeletonRows />;
  if (!today.data) return <ErrorState message={today.error ?? ''} onRetry={today.reload} />;
  const { checklists, counts, manager, day, toReview, returned } = today.data;
  const open = (c: TodayRow) =>
    void action.run(async () => {
      const r = c.scheduleId ? await startRun(orgId, c.scheduleId) : await startPeriod(orgId, branchId, c.checklistId, c.periodKey ?? '');
      navigate(paths.opsChecklistRun(r.runId));
    }, c.runId);
  return (
    <>
      <div className="stats">
        <Stat label={ck.countsDue} value={counts.due} />
        <Stat label={ck.countsSubmitted} value={counts.submitted} tone="good" />
        <Stat label={ck.countsLate} value={counts.late} tone={counts.late ? 'warn' : undefined} />
        {manager && <Stat label={ck.countsFlagged} value={counts.flagged} tone={counts.flagged ? 'bad' : undefined} to={paths.opsFacilityCompliance} />}
      </div>
      <RunList id="checklists-returned" title={ck.returnedTitle} hint={ck.returnedHint} runs={returned} action={ck.correct} />
      <RunList id="checklists-review" title={ck.toReviewTitle} hint={ck.toReviewHint} runs={toReview} action={ck.review} />
      <h2>{ck.todayTitle(dayWords(day))}</h2>
      {action.error && <Notice tone="error">{action.error}</Notice>}
      {!checklists.length ? (
        <EmptyState icon="checklist" title={ck.noneToday} message={manager ? ck.noneTodayManager : ck.noneTodayHint} />
      ) : (
        <TableWrap label={ck.todayTitle(dayWords(day))}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ck.colChecklist}</th>
                <th scope="col">{ck.colDueBy}</th>
                <th scope="col">{ck.colStatus}</th>
                <th scope="col">
                  <span className="sr-only">{ck.start}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {checklists.map((c) => (
                <tr key={c.runId}>
                  <td>
                    {c.name}
                    <div className="small muted">{c.frequency ? `${ck.period[c.frequency]} · ${c.periodLabel ?? ''}` : ck.kind[c.kind]}</div>
                  </td>
                  <td className="nowrap">
                    {dueText(c)}
                    {c.lastDay !== c.day && <div className="small muted">{ck.lastDayOn(dayWords(c.lastDay))}</div>}
                    {c.late && (c.status === 'NOT_STARTED' || c.status === 'OPEN') && <div className="small field-error">{ck.late}</div>}
                  </td>
                  <td>
                    <RunBadge status={c.status} />
                    {c.late && c.status !== 'NOT_STARTED' && c.status !== 'OPEN' && <div className="small muted">{ck.late}</div>}
                  </td>
                  <td>
                    {c.status === 'NOT_STARTED' ? (
                      c.mine ? (
                        <button type="button" className="btn btn-filled" disabled={action.busy} onClick={() => open(c)} aria-label={`${ck.start}: ${c.name}`}>
                          {action.pending === c.runId ? t.saving : ck.start}
                        </button>
                      ) : (
                        <span className="small muted">{ck.notYours}</span>
                      )
                    ) : (
                      <Link className="btn btn-outlined" to={paths.opsChecklistRun(c.runId)} aria-label={`${c.status === 'OPEN' && c.mine ? ck.continueFilling : ck.view}: ${c.name}`}>
                        {c.status === 'OPEN' && c.mine ? ck.continueFilling : ck.view}
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </>
  );
}

function HistoryTable({ rows, label }: { rows: HistoryRow[]; label: string }) {
  return (
    <TableWrap label={label}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{ck.colDay}</th>
            <th scope="col">{ck.colChecklist}</th>
            <th scope="col">{ck.colStatus}</th>
            <th scope="col">{ck.colBy}</th>
            <th scope="col" className="num">
              {ck.colNotDone}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.runId}>
              <td className="nowrap">
                <Link to={paths.opsChecklistRun(r.runId)} aria-label={ck.openRun(r.name, dayWords(r.day))}>
                  {dayWords(r.day)}
                </Link>
              </td>
              <td>
                {r.name}
                <div className="small muted">{r.dueBy ? ck.dueBy(r.dueBy) : (r.periodLabel ?? '')}</div>
              </td>
              <td>
                <RunBadge status={r.status} />
                {r.late && r.status !== 'MISSED' && <div className="small field-error">{ck.late}</div>}
              </td>
              <td className="small">{r.submittedBy?.name ?? r.startedBy?.name ?? '—'}</td>
              <td className="num">{r.notDone === null ? '—' : ck.notDone(r.notDone, r.items)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function HistoryTab({ orgId, branchId, flagged }: { orgId: string; branchId: string; flagged: boolean }) {
  const [month, setMonth] = useState(todayIST().slice(0, 7));
  const list = useAsync(() => runHistory(orgId, branchId, { month: flagged ? null : month, flagged }), [orgId, branchId, month, flagged]);
  return (
    <>
      {flagged ? (
        <p className="muted">{ck.flaggedHint}</p>
      ) : (
        <div className="toolbar">
          <TextField label={ck.month} type="month" value={month} onChange={(v) => v && setMonth(v)} />
        </div>
      )}
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : !list.data ? (
        <ErrorState message={list.error ?? ''} onRetry={list.reload} />
      ) : !list.data.runs.length ? (
        <p className="muted">{flagged ? ck.flaggedEmpty : ck.historyEmpty}</p>
      ) : (
        <HistoryTable rows={list.data.runs} label={flagged ? ck.tabFlagged : ck.tabHistory} />
      )}
    </>
  );
}

interface DraftItem {
  key?: string;
  label: string;
  needsPhoto: boolean;
  section: string;
}

const ALL = '*';

/** Roles to tick: who fills a checklist in, or who reviews it (none ticked: everyone with the right). */
function RolePick({ legend, hint, roles, value, onChange }: { legend: string; hint: string; roles: { id: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  const hintId = useId();
  return (
    <fieldset className="choices" aria-describedby={hintId}>
      <legend>{legend}</legend>
      <span id={hintId} className="field-hint">
        {hint}
      </span>
      <div className="row">
        {roles.map((r) => (
          <label key={r.id} className="check">
            <input type="checkbox" checked={value.includes(r.id)} onChange={(e) => onChange(e.target.checked ? [...value, r.id] : value.filter((v) => v !== r.id))} /> {r.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function TemplateDialog({
  orgId,
  branchId,
  everywhere,
  standard,
  library,
  roles,
  existing,
  onClose,
  onSaved,
}: {
  orgId: string;
  branchId: string;
  everywhere: boolean;
  standard: Record<ChecklistKind, { label: string; needsPhoto: boolean }[]>;
  library: LibraryChecklist[];
  roles: { id: string; label: string }[];
  existing?: Template;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { branches: allBranches } = useWorkspace();
  const { facilityCategories } = useControl();
  const fromStandard = (k: ChecklistKind) => standard[k].map((i) => ({ ...i, section: '' }));
  const [from, setFrom] = useState('');
  const [name, setName] = useState(existing?.name ?? '');
  const [kind, setKind] = useState<ChecklistKind>(existing?.kind ?? 'OPENING');
  const [about, setAbout] = useState(existing?.about ?? '');
  const [often, setOften] = useState<PeriodFrequency | ''>(existing?.frequency ?? '');
  const [grace, setGrace] = useState(String(existing?.graceDays ?? 0));
  const [review, setReview] = useState(existing?.review ?? false);
  const [fillRoles, setFillRoles] = useState<string[]>(existing?.fillRoles ?? []);
  const [reviewRoles, setReviewRoles] = useState<string[]>(existing?.reviewRoles ?? []);
  const [where, setWhere] = useState<string[]>(existing?.branches ?? [ALL]);
  const [category, setCategory] = useState(existing?.category ?? '');
  const [forAll, setForAll] = useState(existing ? existing.branchId === null : false);
  const [items, setItems] = useState<DraftItem[]>(existing?.items.map((i) => ({ ...i, section: i.section ?? '' })) ?? fromStandard('OPENING'));
  const [touched, setTouched] = useState(false);
  const legend = useId();
  const orgWide = forAll || existing?.branchId === null;
  const graceDays = Number(grace);
  const errors = {
    name: name.trim().length >= 2 ? undefined : ck.nameError,
    items: items.length ? undefined : ck.itemsError,
    grace: often && !(Number.isInteger(graceDays) && graceDays >= 0 && graceDays <= MAX_GRACE_DAYS) ? ck.graceError(MAX_GRACE_DAYS) : undefined,
    where: often && orgWide && !where.length ? ck.whereError : undefined,
  };
  const itemError = (i: DraftItem) => (i.label.trim().length >= 2 ? undefined : ck.itemError);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean) || items.some((i) => itemError(i))) return;
    await saveTemplate(orgId, {
      checklistId: existing?.checklistId ?? null,
      branchId: forAll ? null : existing ? existing.branchId : branchId,
      name: name.trim(),
      kind,
      about: about.trim(),
      frequency: often || null,
      graceDays: often ? graceDays : 0,
      review,
      fillRoles,
      reviewRoles: review ? reviewRoles : [],
      branches: often && orgWide ? where : [],
      category: category || null,
      items: items.map((i) => ({ ...(i.key ? { key: i.key } : {}), label: i.label.trim(), needsPhoto: i.needsPhoto, section: i.section.trim() })),
    });
    onSaved();
    onClose();
  });
  const set = (at: number, change: Partial<DraftItem>) => setItems(items.map((i, k) => (k === at ? { ...i, ...change } : i)));
  const move = (at: number) => setItems(items.map((i, k) => (k === at - 1 ? items[at] : k === at ? items[at - 1] : i)));
  const startFrom = (key: string) => {
    setFrom(key);
    const pick = library.find((l) => l.key === key);
    if (!pick) {
      setItems(fromStandard(kind));
      return;
    }
    setName(pick.name);
    setAbout(pick.about);
    setKind('CUSTOM');
    setOften(pick.frequency);
    setGrace(String(STANDARD_GRACE_DAYS[pick.frequency]));
    setReview(pick.review);
    setCategory(facilityCategories.some((c) => c.key === pick.category) ? pick.category : '');
    setItems(pick.items.map((i) => ({ ...i })));
  };
  const categories = [{ value: '', label: ck.categoryNone }, ...choicesToOffer(facilityCategories, category || null).map((c) => ({ value: c.key, label: categoryText(facilityCategories, c.key) }))];
  const branchOptions = allBranches.filter((b) => b.status === 'ACTIVE').map((b) => ({ value: b.id, label: b.name }));
  return (
    <Dialog title={existing ? ck.templateTitleEdit(existing.name) : ck.templateTitleNew} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues}>
        {!existing && library.length > 0 && (
          <SelectField
            label={ck.startFrom}
            hint={ck.startFromHint}
            value={from}
            onChange={startFrom}
            options={[{ value: '', label: ck.startBlank }, ...library.map((l) => ({ value: l.key, label: `${l.name} (${ck.period[l.frequency]})` }))]}
          />
        )}
        <TextField name="name" label={ck.name} value={name} onChange={setName} error={touched ? errors.name : undefined} />
        <TextArea name="about" label={ck.about} hint={ck.aboutHint} value={about} onChange={setAbout} rows={2} />
        <SelectField
          name="frequency"
          label={ck.howOften}
          hint={ck.howOftenHint}
          value={often}
          onChange={(v) => {
            setOften(v);
            if (v) setGrace(String(STANDARD_GRACE_DAYS[v]));
          }}
          options={[{ value: '' as const, label: ck.howOftenSchedule }, ...PERIOD_FREQUENCIES.map((f) => ({ value: f, label: ck.period[f] }))]}
        />
        {often ? (
          <TextField name="graceDays" type="number" label={ck.graceDays} hint={ck.graceHint(MAX_GRACE_DAYS)} value={grace} onChange={setGrace} error={touched ? errors.grace : undefined} />
        ) : (
          <SelectField
            name="kind"
            label={ck.kindLabel}
            value={kind}
            onChange={(k) => {
              setKind(k);
              // A new checklist starts from the ready-made items of its kind until someone types their own.
              if (!existing && items.every((i) => KINDS.some((kk) => standard[kk].some((s) => s.label === i.label)))) setItems(fromStandard(k));
            }}
            options={KINDS.map((k) => ({ value: k, label: ck.kind[k] }))}
          />
        )}
        {everywhere && !existing && (
          <SelectField
            name="branchId"
            label={ck.forLabel}
            value={forAll ? 'ALL' : 'BRANCH'}
            onChange={(v) => setForAll(v === 'ALL')}
            options={[
              { value: 'BRANCH', label: ck.forBranch },
              { value: 'ALL', label: ck.forAll },
            ]}
          />
        )}
        {often && orgWide && (
          <>
            <label className="check">
              <input type="checkbox" checked={where.includes(ALL)} onChange={(e) => setWhere(e.target.checked ? [ALL] : [])} /> {ck.everyBranch}
            </label>
            {!where.includes(ALL) && <MultiPick name="branches" legend={ck.whereLegend} options={branchOptions} value={where} onChange={setWhere} error={touched ? errors.where : undefined} />}
          </>
        )}
        <RolePick legend={ck.fillRolesLegend} hint={ck.fillRolesHint} roles={roles} value={fillRoles} onChange={setFillRoles} />
        <label className="check">
          <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} aria-describedby={`${legend}-review`} /> {ck.reviewLabel}
        </label>
        <p id={`${legend}-review`} className="field-hint">
          {ck.reviewHint}
        </p>
        {review && <RolePick legend={ck.reviewRolesLegend} hint={ck.reviewRolesHint} roles={roles} value={reviewRoles} onChange={setReviewRoles} />}
        <SelectField name="category" label={ck.categoryLabel} hint={ck.categoryHint} value={category} onChange={setCategory} options={categories} />
        <fieldset className="checklist-editor" aria-describedby={touched && errors.items ? legend : undefined}>
          <legend>{ck.itemsLegend}</legend>
          <p className="field-hint">{ck.sectionHint}</p>
          {items.map((item, at) => (
            <div key={item.key ?? `new-${at}`} className="row">
              <TextField name={`items.${at}.section`} label={ck.sectionLabel(at + 1)} value={item.section} onChange={(v) => set(at, { section: v })} />
              <TextField name={`items.${at}.label`} label={ck.itemLabel(at + 1)} value={item.label} onChange={(v) => set(at, { label: v })} error={touched ? itemError(item) : undefined} />
              <label className="check">
                <input type="checkbox" checked={item.needsPhoto} onChange={(e) => set(at, { needsPhoto: e.target.checked })} /> {ck.itemNeedsPhoto}
              </label>
              {at > 0 && (
                <button type="button" className="btn btn-text" onClick={() => move(at)} aria-label={ck.moveUp(at + 1)}>
                  ↑
                </button>
              )}
              <button type="button" className="btn btn-text" onClick={() => setItems(items.filter((_, k) => k !== at))} aria-label={ck.removeItem(at + 1)}>
                <Icon name="close" />
              </button>
            </div>
          ))}
          {touched && errors.items && (
            <p id={legend} className="field-error">
              {errors.items}
            </p>
          )}
          <div className="toolbar">
            <button
              type="button"
              className="btn btn-outlined"
              disabled={items.length >= MAX_ITEMS}
              onClick={() => setItems([...items, { label: '', needsPhoto: false, section: items[items.length - 1]?.section ?? '' }])}
            >
              <Icon name="plus" /> {ck.addItem}
            </button>
            {!existing && !often && standard[kind].length > 0 && (
              <button type="button" className="btn btn-text" onClick={() => setItems(fromStandard(kind))}>
                {ck.useStandard}
              </button>
            )}
          </div>
        </fieldset>
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function TemplatesTab({ orgId, branchId }: { orgId: string; branchId: string }) {
  const list = useAsync(() => listTemplates(orgId, branchId), [orgId, branchId]);
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const [archiving, setArchiving] = useState<Template | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  if (list.loading && !list.data) return <SkeletonRows />;
  if (!list.data) return <ErrorState message={list.error ?? ''} onRetry={list.reload} />;
  const { templates, everywhere, standard, library, roles } = list.data;
  // Those who set checklists only at this branch change its own, not the organization's.
  const mayChange = (tpl: Template) => tpl.branchId !== null || everywhere;
  return (
    <>
      <div className="page-header-row">
        <p className="muted">{ck.templatesIntro}</p>
        <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
          <Icon name="plus" /> {ck.newTemplate}
        </button>
      </div>
      {done && <Notice tone="ok">{done}</Notice>}
      {!templates.length ? (
        <EmptyState icon="checklist" title={ck.templatesEmpty} message={ck.templatesEmptyHint} />
      ) : (
        <TableWrap label={ck.tabTemplates}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ck.colName}</th>
                <th scope="col">{ck.colHowOften}</th>
                <th scope="col">{ck.colItems}</th>
                <th scope="col">{ck.colFor}</th>
                <th scope="col">
                  <span className="sr-only">{ck.edit}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {templates.map((tpl) => (
                <tr key={tpl.checklistId}>
                  <td>
                    {tpl.name}
                    {tpl.review && <div className="small muted">{ck.withReview}</div>}
                  </td>
                  <td>{tpl.frequency ? ck.everyGrace(ck.period[tpl.frequency], tpl.graceDays) : `${ck.onSchedule} · ${ck.kind[tpl.kind]}`}</td>
                  <td>{ck.items(tpl.items.length)}</td>
                  <td>{tpl.branchId === null ? ck.forAll : ck.forBranch}</td>
                  <td className="nowrap">
                    {mayChange(tpl) && (
                      <>
                        <button type="button" className="btn btn-text" onClick={() => setEditing(tpl)}>
                          {ck.editTemplate}
                        </button>
                        <button type="button" className="btn btn-text" onClick={() => setArchiving(tpl)}>
                          {ck.archive}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && (
        <TemplateDialog
          orgId={orgId}
          branchId={branchId}
          everywhere={everywhere}
          standard={standard}
          library={library}
          roles={roles}
          existing={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setDone(ck.templateSaved);
            list.reload();
          }}
        />
      )}
      {archiving && (
        <Dialog title={ck.archiveTitle(archiving.name)} onClose={() => setArchiving(null)} narrow busy={action.busy}>
          <p className="muted">{ck.archiveBody}</p>
          <FormError error={action.error} />
          <div className="dialog-actions">
            <button type="button" className="btn btn-outlined btn-secondary" onClick={() => setArchiving(null)} disabled={action.busy}>
              {t.cancel}
            </button>
            <button
              type="button"
              className="btn btn-filled"
              disabled={action.busy}
              onClick={async () => {
                if (await action.run(() => archiveTemplate(orgId, archiving.checklistId))) {
                  setArchiving(null);
                  setDone(ck.archived);
                  list.reload();
                }
              }}
            >
              {ck.archive}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function ScheduleDialog({
  orgId,
  branchId,
  templates,
  existing,
  onClose,
  onSaved,
}: {
  orgId: string;
  branchId: string;
  templates: Template[];
  existing?: Schedule;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [checklistId, setChecklistId] = useState(existing?.checklistId ?? templates[0]?.checklistId ?? '');
  const [frequency, setFrequency] = useState<Frequency>(existing?.frequency ?? 'DAILY');
  const [weekdays, setWeekdays] = useState<Weekday[]>(existing?.weekdays ?? []);
  const [monthDay, setMonthDay] = useState(String(existing?.monthDay ?? 1));
  const [dueBy, setDueBy] = useState(existing?.dueBy ?? '10:30');
  const [status, setStatus] = useState<'ACTIVE' | 'PAUSED'>(existing?.status ?? 'ACTIVE');
  const [touched, setTouched] = useState(false);
  const day = Number(monthDay);
  const errors = {
    checklistId: checklistId ? undefined : ck.checklistNone,
    weekdays: frequency === 'WEEKLY' && !weekdays.length ? ck.weekdaysError : undefined,
    monthDay: frequency === 'MONTHLY' && !(Number.isInteger(day) && day >= 1 && day <= 28) ? ck.monthDayError : undefined,
    dueBy: TIME.test(dueBy) ? undefined : ck.dueByError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    await saveSchedule(orgId, { scheduleId: existing?.scheduleId ?? null, branchId, checklistId, frequency, weekdays, monthDay: frequency === 'MONTHLY' ? day : null, dueBy, status });
    onSaved();
    onClose();
  });
  const options = templates.map((tpl) => ({ value: tpl.checklistId, label: tpl.name }));
  // One archived since stays chosen on the schedule that has it.
  if (existing && !options.some((o) => o.value === existing.checklistId)) options.push({ value: existing.checklistId, label: existing.checklistId });
  return (
    <Dialog title={existing ? ck.scheduleTitleEdit : ck.scheduleTitleNew} onClose={onClose} busy={busy} narrow>
      <Form onSubmit={submit} issues={issues}>
        <SelectField name="checklistId" label={ck.checklistLabel} value={checklistId} onChange={setChecklistId} options={options} error={touched ? errors.checklistId : undefined} />
        <SelectField name="frequency" label={ck.frequencyLabel} value={frequency} onChange={setFrequency} options={FREQUENCIES.map((f) => ({ value: f, label: ck.frequency[f] }))} />
        {frequency === 'WEEKLY' && (
          <fieldset className="choices">
            <legend>{ck.weekdaysLegend}</legend>
            {WEEKDAYS.map((d) => (
              <label key={d} className="check">
                <input type="checkbox" checked={weekdays.includes(d)} onChange={(e) => setWeekdays(e.target.checked ? [...weekdays, d] : weekdays.filter((w) => w !== d))} /> {ck.weekday[d]}
              </label>
            ))}
            {touched && errors.weekdays && <p className="field-error">{errors.weekdays}</p>}
          </fieldset>
        )}
        {frequency === 'MONTHLY' && (
          <TextField name="monthDay" label={ck.monthDayLabel} hint={ck.monthDayHint} type="number" value={monthDay} onChange={setMonthDay} error={touched ? errors.monthDay : undefined} />
        )}
        <TextField name="dueBy" label={ck.dueByLabel} hint={ck.dueByHint} type="time" value={dueBy} onChange={setDueBy} error={touched ? errors.dueBy : undefined} />
        <SelectField
          name="status"
          label={ck.statusLabel}
          value={status}
          onChange={setStatus}
          options={[
            { value: 'ACTIVE', label: ck.statusOn },
            { value: 'PAUSED', label: ck.statusPaused },
          ]}
        />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

function SchedulesTab({ orgId, branchId }: { orgId: string; branchId: string }) {
  const schedules = useAsync(() => listSchedules(orgId, branchId), [orgId, branchId]);
  const templates = useAsync(() => listTemplates(orgId, branchId, true), [orgId, branchId]);
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if ((schedules.loading && !schedules.data) || (templates.loading && !templates.data)) return <SkeletonRows />;
  if (!schedules.data || !templates.data) return <ErrorState message={schedules.error ?? templates.error ?? ''} onRetry={() => (schedules.reload(), templates.reload())} />;
  const all = templates.data.templates;
  const nameOf = (id: string) => all.find((tpl) => tpl.checklistId === id)?.name ?? id;
  return (
    <>
      <div className="page-header-row">
        <p className="muted">{ck.schedulesIntro}</p>
        <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
          <Icon name="plus" /> {ck.newSchedule}
        </button>
      </div>
      {done && <Notice tone="ok">{done}</Notice>}
      {!schedules.data.length ? (
        <EmptyState icon="calendar" title={ck.schedulesEmpty} message={ck.schedulesEmptyHint} />
      ) : (
        <TableWrap label={ck.tabSchedules}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ck.colChecklist}</th>
                <th scope="col">{ck.colWhen}</th>
                <th scope="col">{ck.colDueBy}</th>
                <th scope="col">{ck.colActive}</th>
                <th scope="col">
                  <span className="sr-only">{ck.edit}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {schedules.data.map((s) => (
                <tr key={s.scheduleId}>
                  <td>{nameOf(s.checklistId)}</td>
                  <td>{whenText(s)}</td>
                  <td>{s.dueBy}</td>
                  <td>{s.status === 'ACTIVE' ? ck.active : ck.paused}</td>
                  <td>
                    <button type="button" className="btn btn-text" onClick={() => setEditing(s)}>
                      {ck.edit}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && (
        <ScheduleDialog
          orgId={orgId}
          branchId={branchId}
          templates={all.filter((tpl) => tpl.status === 'ACTIVE' && !tpl.frequency)}
          existing={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setDone(ck.scheduleSaved);
            schedules.reload();
          }}
        />
      )}
    </>
  );
}

function BranchChecklists({ orgId, branchId, part }: { orgId: string; branchId: string; part: Part }) {
  const { claims } = useAuth();
  const [params, setParams] = useSearchParams();
  const idBase = useId();
  // Only the tabs the person may use (the server decides again).
  const manager = can(claims, 'checklists.manage', orgId, branchId);
  const [first, second] = PARTS[part];
  const asked = params.get('tab') as Tab | null;
  const tab: Tab = asked === second && manager ? second : first;
  const label: Record<Tab, string> = { today: ck.tabToday, history: ck.tabHistory, templates: ck.tabTemplates, schedules: ck.tabSchedules };
  const tabs = [{ value: first, label: label[first] }, ...(manager ? [{ value: second, label: label[second] }] : [])];
  return (
    <>
      {tabs.length > 1 && <Tabs idBase={idBase} label={ck.tabsLabel} value={tab} onChange={(v) => setParams(v === first ? {} : { tab: v })} tabs={tabs} />}
      <TabPanel idBase={idBase} value={tab}>
        {tab === 'today' && <TodayTab orgId={orgId} branchId={branchId} />}
        {tab === 'history' && <HistoryTab orgId={orgId} branchId={branchId} flagged={false} />}
        {tab === 'templates' && <TemplatesTab orgId={orgId} branchId={branchId} />}
        {tab === 'schedules' && <SchedulesTab orgId={orgId} branchId={branchId} />}
      </TabPanel>
    </>
  );
}

/** The branch's checklists late or missed in the last 30 days (Facility → Compliance, for those who set them). */
export function FlaggedChecklists({ orgId, branchId }: { orgId: string; branchId: string }) {
  return <HistoryTab orgId={orgId} branchId={branchId} flagged />;
}

/** Facility → Checklists: the day's checklists, and (for those who set them) their history. */
export function ChecklistsPage() {
  return <ChecklistsOf part="daily" title={ck.nav} intro={ck.intro} />;
}

/** Facility → Checklist setup: the branch's checklists and their schedules (those who set them). */
export function ChecklistSetupPage() {
  return <ChecklistsOf part="setup" title={ck.setupTitle} intro={ck.setupIntro} />;
}

function ChecklistsOf({ part, title, intro }: { part: Part; title: string; intro: string }) {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{title}</PageTitle>
        <p className="muted">{intro}</p>
      </header>
      <NeedBranch>{(branchId) => <BranchChecklists key={branchId} orgId={org.id} branchId={branchId} part={part} />}</NeedBranch>
    </>
  );
}
