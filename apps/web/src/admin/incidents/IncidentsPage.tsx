// Operations → Incidents (docs/INCIDENTS.md): a branch's open and closed incidents, the ones the person is handling,
// recording a new one, and the report per branch and kind. Each incident opens on its own page (IncidentPage.tsx),
// where every opening is audited. Server: functions/src/incidents.
import { useId, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import { choiceWords } from '../../data/control';
import { incidentReport, type IncidentRow, listIncidents, myIncidents } from '../../data/incidents';
import { useControl } from '../useControl';
import { todayIST } from '../../shared/dates';
import { Badge, EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap, type Tone } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { inc } from '../../strings/incidents';
import { paths } from '../../paths';
import { SelectField, TextField } from '../components/Dialog';
import { BranchOrAll, Notice, OneBranchOnly, TabPanel, Tabs } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';
import { IncidentDialog } from './IncidentForm';

const TABS = ['open', 'closed', 'mine', 'report'] as const;
type Tab = (typeof TABS)[number];

export const SEVERITY_TONE: Record<IncidentRow['severity'], Tone> = { LOW: 'muted', MEDIUM: 'info', HIGH: 'warn', SERIOUS: 'danger' };
export const STATUS_TONE: Record<IncidentRow['status'], Tone> = { REPORTED: 'warn', IN_HAND: 'info', CLOSED: 'ok' };

function IncidentTable({ rows, label, branch }: { rows: IncidentRow[]; label: string; branch?: boolean }) {
  const { branchName } = useWorkspace();
  const { incidentKinds } = useControl();
  return (
    <TableWrap label={label}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{inc.colNumber}</th>
            <th scope="col">{inc.colWhen}</th>
            {branch && <th scope="col">{inc.branch}</th>}
            <th scope="col">{inc.colKind}</th>
            <th scope="col">{inc.colSeverity}</th>
            <th scope="col">{inc.colPlace}</th>
            <th scope="col">{inc.colStatus}</th>
            <th scope="col">{inc.colHandler}</th>
            <th scope="col" className="num">
              {inc.colActions}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="nowrap">
                <Link to={paths.adminIncident(r.id)}>{r.number}</Link> {r.restricted && <Badge tone="warn">{inc.restricted}</Badge>}
              </td>
              <td className="nowrap">
                {dayWords(r.occurredOn)} {r.occurredAt}
              </td>
              {branch && <td>{branchName(r.branchId)}</td>}
              <td>{choiceWords(inc.kind, incidentKinds, r.kind)}</td>
              <td>
                <Badge tone={SEVERITY_TONE[r.severity]}>{inc.severity[r.severity]}</Badge>
              </td>
              <td>{r.place}</td>
              <td>
                <Badge tone={STATUS_TONE[r.status]}>{inc.status[r.status]}</Badge>
              </td>
              <td>{r.handler?.name ?? <span className="muted">{inc.nobody}</span>}</td>
              <td className="num">{r.openActions}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function BranchList({ orgId, branchId, show, round }: { orgId: string; branchId: string | null; show: 'OPEN' | 'CLOSED'; round: number }) {
  const list = useAsync(() => listIncidents(orgId, branchId, show), [orgId, branchId, show, round]);
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  const rows = list.data?.incidents ?? [];
  if (!rows.length) return show === 'OPEN' ? <EmptyState icon="alert" title={inc.noOpen} message={inc.noOpenHint} /> : <EmptyState icon="alert" title={inc.noClosed} message={inc.noClosedHint} />;
  return <IncidentTable rows={rows} label={inc.listLabel} branch={!branchId} />;
}

function Mine({ orgId, round }: { orgId: string; round: number }) {
  const list = useAsync(() => myIncidents(orgId), [orgId, round]);
  if (list.loading && !list.data) return <SkeletonRows />;
  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  if (!list.data?.length) return <EmptyState icon="alert" title={inc.noMine} message={inc.noMineHint} />;
  return <IncidentTable rows={list.data} label={inc.mineLabel} branch />;
}

const monthsAgo = (n: number) => {
  const [y, m] = todayIST().split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 - n, 1));
  return d.toISOString().slice(0, 7);
};

function Report({ orgId }: { orgId: string }) {
  const { claims } = useAuth();
  const { branchName, myBranches } = useWorkspace();
  const everywhere = can(claims, 'incidents.view', orgId, '*');
  const branches = myBranches.filter((b) => can(claims, 'incidents.view', orgId, b.id));
  const [branchId, setBranchId] = useState(everywhere ? '' : (branches[0]?.id ?? ''));
  const [from, setFrom] = useState(monthsAgo(11));
  const [to, setTo] = useState(monthsAgo(0));
  const valid = /^\d{4}-\d{2}$/.test(from) && /^\d{4}-\d{2}$/.test(to) && from <= to;
  const report = useAsync(() => (valid ? incidentReport(orgId, branchId || null, from, to) : Promise.resolve(null)), [orgId, branchId, from, to, valid]);
  const { incidentKinds } = useControl();
  const kinds = report.data?.kinds ?? [];
  return (
    <>
      <div className="form-grid-3">
        <SelectField
          label={inc.reportBranch}
          value={branchId}
          onChange={setBranchId}
          options={[...(everywhere ? [{ value: '', label: inc.allBranches }] : []), ...branches.map((b) => ({ value: b.id, label: b.name }))]}
        />
        <TextField type="month" label={inc.reportFrom} value={from} onChange={setFrom} error={valid ? undefined : inc.monthError} />
        <TextField type="month" label={inc.reportTo} value={to} onChange={setTo} />
      </div>
      <p className="muted small">{inc.reportNote}</p>
      {!valid ? null : report.loading && !report.data ? (
        <SkeletonRows />
      ) : report.error && !report.data ? (
        <ErrorState message={report.error} onRetry={report.reload} />
      ) : !report.data?.rows.some((r) => r.total || r.open) ? (
        <EmptyState icon="insights" title={inc.noReport} message={inc.reportNote} />
      ) : (
        <TableWrap label={inc.reportLabel}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{inc.colBranch}</th>
                <th scope="col" className="num">
                  {inc.colTotal}
                </th>
                {kinds.map((k) => (
                  <th key={k} scope="col" className="num">
                    {choiceWords(inc.kind, incidentKinds, k)}
                  </th>
                ))}
                <th scope="col" className="num">
                  {inc.severity.SERIOUS}
                </th>
                <th scope="col" className="num">
                  {inc.colOpen}
                </th>
              </tr>
            </thead>
            <tbody>
              {report.data.rows.map((r) => (
                <tr key={r.branchId}>
                  <td>{branchName(r.branchId)}</td>
                  <td className="num">{r.total}</td>
                  {kinds.map((k) => (
                    <td key={k} className="num">
                      {r.kind[k] ?? 0}
                    </td>
                  ))}
                  <td className="num">{r.severity.SERIOUS ?? 0}</td>
                  <td className="num">{r.open}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </>
  );
}

/** One branch's incidents, or (`branchId` null, "All branches", D181) every branch's, each with its branch. */
function BranchIncidents({ orgId, branchId }: { orgId: string; branchId: string | null }) {
  const { claims } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const sees = (['incidents.view', 'incidents.manage', 'incidents.restricted'] as const).some((p) => can(claims, p, orgId, branchId ?? '*'));
  const reports = can(claims, 'incidents.view', orgId);
  const tabs = TABS.filter((v) => (v === 'open' || v === 'closed' ? sees : v === 'report' ? reports : true));
  const asked = params.get('tab') as Tab;
  const tab: Tab = tabs.includes(asked) ? asked : tabs[0];
  const idBase = useId();
  const [recording, setRecording] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const mayRecord = can(claims, 'incidents.record', orgId, branchId ?? '*');
  const pick = (v: Tab) => {
    setMessage(null);
    setParams(
      (p) => {
        if (v === tabs[0]) p.delete('tab');
        else p.set('tab', v);
        return p;
      },
      { replace: true },
    );
  };
  return (
    <>
      {mayRecord && (
        <p className="row">
          {branchId ? (
            <button type="button" className="btn btn-filled" onClick={() => setRecording(true)}>
              {inc.record}
            </button>
          ) : (
            <OneBranchOnly>{inc.record}</OneBranchOnly>
          )}
        </p>
      )}
      {message && <Notice tone="ok">{message}</Notice>}
      {!sees && mayRecord && <p className="muted">{inc.onlyRecord}</p>}
      <Tabs idBase={idBase} label={inc.nav} value={tab} onChange={pick} tabs={tabs.map((v) => ({ value: v, label: inc.tabs[v] }))} />
      <TabPanel idBase={idBase} value={tab}>
        {tab === 'open' ? (
          <BranchList orgId={orgId} branchId={branchId} show="OPEN" round={round} />
        ) : tab === 'closed' ? (
          <BranchList orgId={orgId} branchId={branchId} show="CLOSED" round={round} />
        ) : tab === 'mine' ? (
          <Mine orgId={orgId} round={round} />
        ) : (
          <Report orgId={orgId} />
        )}
      </TabPanel>
      {recording && branchId && (
        <IncidentDialog
          orgId={orgId}
          branchId={branchId}
          onClose={() => setRecording(false)}
          onDone={(r) => {
            setRound((n) => n + 1);
            setMessage(inc.recorded(r.number));
            // Whoever recorded it is one of the people handling it, so they see it whatever their permissions.
            void navigate(paths.adminIncident(r.incidentId));
          }}
        />
      )}
    </>
  );
}

export function IncidentsPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <h1>{inc.nav}</h1>
        <p className="muted">{inc.intro}</p>
      </header>
      <BranchOrAll>{(branchId) => <BranchIncidents key={branchId ?? '*'} orgId={org.id} branchId={branchId} />}</BranchOrAll>
    </>
  );
}
