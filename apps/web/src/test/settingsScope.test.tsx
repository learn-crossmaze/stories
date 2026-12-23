import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ct } from '../strings/control';
import { lt } from '../strings/library';
import { rt } from '../strings/insights';

// 2026-12-22 (review of D95): Master Control's "Settings for" reaches the panels a branch can keep values of its own
// in. With a branch chosen they show and change that branch's own values only, never the organisation's form.
const calls = vi.hoisted(() => ({ rules: vi.fn(), limits: vi.fn(), targets: vi.fn() }));
const branches = [
  { id: 'cen', name: 'Central', status: 'ACTIVE' },
  { id: 'nor', name: 'North', status: 'ACTIVE' },
];

vi.mock('../data/services', () => ({ services: () => ({ db: {}, fns: {} }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org: { id: 'o1', name: 'StoryMaze' }, branches, myBranches: branches, branch: branches[0], branchName: (id: string) => id }),
}));
vi.mock('../data/roles', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/roles')>()), libraryRules: calls.rules }));
vi.mock('../data/billing', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/billing')>()), refundLimits: calls.limits }));
vi.mock('../data/insights', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/insights')>()), branchTargets: calls.targets }));

const { ScopeContext } = await import('../admin/control/scope');
const { LibraryRulesPage } = await import('../admin/control/LibraryRules');
const { TargetsPage } = await import('../admin/insights/Targets');

function at(branchId: string | null, page: ReactNode) {
  render(
    <MemoryRouter>
      <ScopeContext.Provider value={{ branchId, branchName: branchId ? 'North' : null, find: '' }}>{page}</ScopeContext.Provider>
    </MemoryRouter>,
  );
}
/** Library rules' two tables (branch by branch, refunds), once both have loaded. */
const tables = async () => {
  await waitFor(() => expect(screen.getAllByRole('table')).toHaveLength(2));
  return screen.getAllByRole('table');
};
const rowNames = (table: HTMLElement) =>
  within(table)
    .getAllByRole('row')
    .slice(1)
    .map((r) => r.querySelector('td,th')?.textContent);

beforeEach(() => {
  cleanup();
  const rules = { reservationHoldHours: 48, makerCheckerThresholdMinor: 100_000 };
  calls.rules.mockReset().mockResolvedValue({ rules, defaults: rules, branches: { nor: { reservationHoldHours: 24 } } });
  calls.limits.mockReset().mockResolvedValue({ org: 500_000, branches: {} });
  calls.targets.mockReset().mockResolvedValue({});
});

describe('Library rules at the scope chosen', () => {
  it('for the whole organisation: the organisation’s form and every branch', async () => {
    at(null, <LibraryRulesPage />);
    expect(await screen.findByLabelText(ct.holdHours)).toBeInTheDocument();
    const [byBranch, refunds] = await tables();
    expect(rowNames(byBranch)).toEqual(['Central', 'North']);
    expect(await within(refunds).findByText(lt.refundLimitOrg)).toBeInTheDocument();
  });

  it('for one branch: that branch’s own values only, and no organisation form or row', async () => {
    at('nor', <LibraryRulesPage />);
    const [byBranch, refunds] = await tables();
    expect(rowNames(byBranch)).toEqual(['North']);
    expect(within(byBranch).getByText(ct.fromBranch)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: ct.holdHours })).toBeNull();
    expect(screen.queryByRole('spinbutton', { name: ct.holdHours })).toBeNull();
    expect(within(refunds).queryByText(lt.refundLimitOrg)).toBeNull();
    expect(rowNames(refunds)).toEqual(['North']);
  });
});

describe('Branch targets at the scope chosen', () => {
  it('lists the chosen branch alone', async () => {
    at('nor', <TargetsPage />);
    const table = await screen.findByRole('table');
    expect(rowNames(table)).toEqual(['North']);
    expect(within(table).getByRole('button', { name: `${rt.change}: North` })).toBeInTheDocument();
  });
});
