// People → Org chart (docs/HRMS.md §15): who reports to whom at a branch (or head office), by department, as a tree
// from each person whose manager is not among those shown. Printable. Built from the employee records the viewer may
// read; "Reports to" on a record sets the line (the server refuses a loop).
import { useMemo, useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope } from '../../auth/claims';
import { type Employee, listEmployees } from '../../data/hr';
import { listDepartments } from '../../data/org';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { rz } from '../../strings/resignations';
import { SelectField } from '../components/Dialog';
import { useWorkspace } from '../Workspace';
import { EmployeeAvatar } from './EmployeePhoto';

const WORKING = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD', 'OFFBOARDING'];
const HEAD_OFFICE = '__ho';
const ALL = '__all';

interface Node {
  person: Employee;
  reports: Node[];
}

/**
 * The tree of those shown: each person under their manager when the manager is shown too, else at the top. A loop
 * (which the server refuses, but older records could hold) is broken where it would close, so nobody is lost.
 */
export function buildTree(people: Employee[]): Node[] {
  const byId = new Map(people.map((p) => [p.id, { person: p, reports: [] as Node[] }]));
  const roots: Node[] = [];
  for (const node of byId.values()) {
    const parent = node.person.managerId ? byId.get(node.person.managerId) : undefined;
    let loops = false;
    for (let up = parent, steps = 0; up && steps <= people.length; up = up.person.managerId ? byId.get(up.person.managerId) : undefined, steps++) {
      if (up === node) {
        loops = true;
        break;
      }
    }
    if (parent && parent !== node && !loops) parent.reports.push(node);
    else roots.push(node);
  }
  const sort = (list: Node[]) => {
    list.sort((a, b) => a.person.fullName.localeCompare(b.person.fullName));
    for (const n of list) sort(n.reports);
  };
  sort(roots);
  return roots;
}

function Branch({ node, shown }: { node: Node; shown: Set<string> }) {
  const p = node.person;
  return (
    <li>
      <div className="org-node">
        {/* The photo, or initials, beside the name (docs/HRMS.md §15): faces are how people know each other. */}
        <EmployeeAvatar employee={p} />
        <span className="org-text">
          <Link className="org-name" to={paths.adminEmployee(p.id)}>
            {p.fullName}
          </Link>
          <span className="org-meta">
            {p.designationName ?? rz.noTitle}
            {p.departmentName ? ` · ${p.departmentName}` : ''}
          </span>
          {p.managerId && !shown.has(p.managerId) && p.managerName && <span className="org-meta">{rz.managerElsewhere(p.managerName)}</span>}
          {node.reports.length > 0 && <span className="org-meta">{rz.reports(node.reports.length)}</span>}
        </span>
      </div>
      {node.reports.length > 0 && (
        <ul>
          {node.reports.map((r) => (
            <Branch key={r.person.id} node={r} shown={shown} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function OrgChartPage() {
  const { claims } = useAuth();
  const { org, myBranches, branch, branchName } = useWorkspace();
  const scope = org ? branchScope(claims, org.id) : 'ALL';
  const [where, setWhere] = useState<string>(branch?.id ?? (scope === 'ALL' ? ALL : (scope[0] ?? ALL)));
  const [dept, setDept] = useState<string>(ALL);
  const people = useAsync(() => (org ? listEmployees(org.id, scope) : Promise.resolve([])), [org?.id, JSON.stringify(scope)]);
  const departments = useAsync(() => (org ? listDepartments(org.id) : Promise.resolve([])), [org?.id]);
  const shownPeople = useMemo(
    () => (people.data ?? []).filter((p) => WORKING.includes(p.status) && (where === ALL || (where === HEAD_OFFICE ? !p.branchId : p.branchId === where)) && (dept === ALL || p.departmentId === dept)),
    [people.data, where, dept],
  );
  const tree = useMemo(() => buildTree(shownPeople), [shownPeople]);
  const shownIds = useMemo(() => new Set(shownPeople.map((p) => p.id)), [shownPeople]);
  if (!org) return <NoOrgState />;
  const branchOptions = [
    ...(scope === 'ALL'
      ? [
          { value: ALL, label: rz.allBranches },
          { value: HEAD_OFFICE, label: rz.headOffice },
        ]
      : []),
    ...myBranches.map((b) => ({ value: b.id, label: b.name })),
  ];
  const deptOptions = [
    { value: ALL, label: rz.allDepartments },
    ...(departments.data ?? []).filter((d) => d.status === 'ACTIVE' && (!d.branchId || where === ALL || d.branchId === where)).map((d) => ({ value: d.id, label: d.name })),
  ];
  const title = where === ALL ? rz.allBranches : where === HEAD_OFFICE ? rz.headOffice : branchName(where);
  return (
    <>
      <header className="page-header">
        <div className="page-header-row">
          <PageTitle>{rz.navOrgChart}</PageTitle>
          <button type="button" className="btn btn-outlined no-print" onClick={() => window.print()} disabled={!shownPeople.length}>
            {rz.print}
          </button>
        </div>
        <p className="muted no-print">{rz.chartIntro}</p>
        <p className="print-only">
          {title}
          {dept !== ALL ? ` · ${deptOptions.find((d) => d.value === dept)?.label ?? ''}` : ''}
        </p>
      </header>
      <div className="toolbar no-print">
        <SelectField label={rz.chartBranch} name="branch" value={where} onChange={setWhere} options={branchOptions} />
        <SelectField label={rz.chartDepartment} name="department" value={dept} onChange={setDept} options={deptOptions} />
      </div>
      {people.loading && !people.data ? (
        <SkeletonRows />
      ) : people.error && !people.data ? (
        <ErrorState message={people.error ?? t.errorGeneric} onRetry={people.reload} />
      ) : !tree.length ? (
        <EmptyState icon="tree" title={rz.chartEmpty} message={rz.chartEmptyHint} />
      ) : (
        <section aria-label={rz.chartLabel}>
          <p className="muted">{rz.chartCount(shownPeople.length)}</p>
          <ul className="org-tree">
            {tree.map((n) => (
              <Branch key={n.person.id} node={n} shown={shownIds} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
