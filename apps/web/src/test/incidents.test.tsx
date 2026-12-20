import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Incident, IncidentRights } from '../data/incidents';
import { paths } from '../paths';
import { inc } from '../strings/incidents';

// Organization → Incidents (docs/INCIDENTS.md): what each person sees of a branch's incidents, recording one, and what
// the incident's page offers to the people handling it and to an action's owner. The server is faked where the app
// calls it: `world.calls` is what was sent.
type Sent = { action: string; requestId?: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  incident: null as unknown,
  can: {} as unknown,
  claims: { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } } as unknown,
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'incidents-list' || data.action === 'incidents-mine') return { data: { incidents: [] } };
    if (data.action === 'incidents-record') return { data: { incidentId: 'i9', number: 'INC-CEN-00009' } };
    if (data.action === 'incidents-get') return { data: { incident: world.incident, files: [], can: world.can } };
    if (data.action === 'incidents-staff') return { data: { staff: [{ uid: 'me', name: 'Me' }] } };
    if (data.action === 'incidents-report') return { data: { rows: [] } };
    return { data: { ok: true } };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
// The member search reads Firestore; it has tests of its own.
vi.mock('../admin/members/Members', () => ({ MemberPicker: () => null }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'corp', name: 'Stories' },
    branch: { id: 'cen', name: 'Central' },
    branches: [{ id: 'cen', name: 'Central', status: 'ACTIVE' }],
    myBranches: [{ id: 'cen', name: 'Central' }],
    branchesLoading: false,
    setBranchId: () => {},
    branchName: () => 'Central',
    moduleState: () => 'ON',
  }),
}));

const { IncidentsPage } = await import('../admin/incidents/IncidentsPage');
const { IncidentPage } = await import('../admin/incidents/IncidentPage');

const rights = (over: Partial<IncidentRights> = {}): IncidentRights => ({ edit: false, manage: false, handle: false, restrict: false, addFile: false, ...over });
const incident = (over: Partial<Incident> = {}): Incident => ({
  id: 'i1',
  number: 'INC-CEN-00001',
  branchId: 'cen',
  occurredOn: '2026-12-01',
  occurredAt: '16:30',
  kind: 'INJURY',
  severity: 'MEDIUM',
  place: 'Children’s reading room',
  status: 'IN_HAND',
  restricted: false,
  handler: { uid: 'bm', name: 'Meera' },
  reportedBy: { uid: 'lib', name: 'Asha' },
  openActions: 1,
  createdAt: '2026-12-01T11:00:00Z',
  people: [{ kind: 'VISITOR', name: 'A visiting parent', memberId: null, employeeId: null }],
  description: 'A child slipped near the low shelves and grazed a knee.',
  actionTaken: 'First aid given at the desk.',
  outcome: '',
  actions: [{ id: 'a1', text: 'Fix the loose mat', owner: { uid: 'me', name: 'Me' }, dueOn: '2026-12-10', done: false, doneAt: null, doneBy: null }],
  closedAt: null,
  closedBy: null,
  updatedAt: null,
  ...over,
});
const list = () =>
  render(
    <MemoryRouter initialEntries={[paths.adminIncidents]}>
      <Routes>
        <Route path={paths.adminIncidents} element={<IncidentsPage />} />
        <Route path={paths.adminIncident(':incidentId')} element={<p>incident page</p>} />
      </Routes>
    </MemoryRouter>,
  );
const page = () =>
  render(
    <MemoryRouter initialEntries={[paths.adminIncident('i1')]}>
      <Routes>
        <Route path={paths.adminIncident(':incidentId')} element={<IncidentPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  calls.length = 0;
  world.claims = { v: 1, sa: false, o: { corp: { r: ['LIB'], b: ['cen'] } } };
  world.incident = incident();
  world.can = rights();
});

describe('the incident register', () => {
  it('a Librarian records incidents and sees only the ones they are part of', async () => {
    list();
    expect(screen.getByRole('heading', { level: 1, name: inc.nav })).toBeTruthy();
    expect(screen.getByText(inc.onlyRecord)).toBeTruthy();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([inc.tabs.mine]);
    expect(await screen.findByText(inc.noMine)).toBeTruthy();
    expect(sent('incidents-list')).toHaveLength(0);
    expect(sent('incidents-mine')).toHaveLength(1);
  });

  it('those who handle the branch’s incidents get its lists and the report', async () => {
    world.claims = { v: 1, sa: false, o: { corp: { r: ['OWN'], b: ['cen'] } } };
    list();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([inc.tabs.open, inc.tabs.closed, inc.tabs.mine, inc.tabs.report]);
    expect(await screen.findByText(inc.noOpen)).toBeTruthy();
    expect(sent('incidents-list')).toEqual([expect.objectContaining({ orgId: 'corp', branchId: 'cen', show: 'OPEN' })]);
  });

  it('records one only once the form is filled in, then opens it', async () => {
    list();
    await userEvent.click(screen.getByRole('button', { name: inc.record }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: inc.record }));
    expect(await within(dialog).findByText(inc.errors.place)).toBeTruthy();
    expect(within(dialog).getByText(inc.errors.description)).toBeTruthy();
    expect(sent('incidents-record')).toHaveLength(0);

    await userEvent.type(within(dialog).getByRole('textbox', { name: inc.place }), 'Entrance');
    await userEvent.type(within(dialog).getByRole('textbox', { name: inc.description }), 'The glass door cracked when it was shut hard.');
    await userEvent.click(within(dialog).getByRole('checkbox', { name: inc.markRestricted }));
    await userEvent.click(within(dialog).getByRole('button', { name: inc.record }));
    expect(sent('incidents-record')).toEqual([
      expect.objectContaining({ orgId: 'corp', branchId: 'cen', place: 'Entrance', kind: 'DAMAGE', restricted: true, people: [] }),
    ]);
    expect(await screen.findByText('incident page')).toBeTruthy();
  });

  it('on its page, an action’s owner marks their action done but cannot close or hand it on', async () => {
    page();
    expect(await screen.findByRole('heading', { level: 1, name: /INC-CEN-00001/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: inc.close })).toBeNull();
    expect(screen.queryByRole('button', { name: inc.reassign })).toBeNull();
    expect(screen.queryByRole('button', { name: inc.removeAction })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: inc.markDone }));
    expect(sent('incidents-setActionDone')).toEqual([expect.objectContaining({ orgId: 'corp', incidentId: 'i1', actionId: 'a1', done: true })]);
  });

  it('the people handling it close it, hand it on and follow it up', async () => {
    world.can = rights({ edit: true, manage: true, handle: true, addFile: true });
    page();
    expect(await screen.findByRole('button', { name: inc.close })).toBeTruthy();
    expect(screen.getByRole('button', { name: inc.reassign })).toBeTruthy();
    expect(screen.getByRole('button', { name: inc.addAction })).toBeTruthy();
    expect(screen.getByRole('button', { name: inc.addFile })).toBeTruthy();
    // Only owners and HR restrict.
    expect(screen.queryByRole('button', { name: inc.restrict })).toBeNull();
  });

  // 2026-12-20 (review): a handler who doesn't manage incidents chooses an action's owner from the incident's branch.
  it('its handler (a Librarian) adds an action with an owner chosen from the branch’s staff', async () => {
    world.incident = incident({ handler: { uid: 'me', name: 'Me' } });
    world.can = rights({ edit: true, handle: true, addFile: true });
    page();
    await userEvent.click(await screen.findByRole('button', { name: inc.addAction }));
    const dialog = await screen.findByRole('dialog');
    expect(sent('incidents-staff')).toEqual([expect.objectContaining({ orgId: 'corp', incidentId: 'i1' })]);
    await userEvent.type(within(dialog).getByRole('textbox', { name: inc.actionText }), 'Call the parent back');
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: inc.owner }), await within(dialog).findByRole('option', { name: 'Me' }));
    await userEvent.click(within(dialog).getByRole('button', { name: inc.addAction }));
    expect(sent('incidents-addAction')).toEqual([expect.objectContaining({ orgId: 'corp', incidentId: 'i1', text: 'Call the parent back', ownerUid: 'me' })]);
  });
});
