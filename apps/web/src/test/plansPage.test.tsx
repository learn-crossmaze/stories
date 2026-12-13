import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Plan } from '../data/billing';
import { DURATION_LABELS } from '../data/common';
import { t } from '../strings';
import { lt } from '../strings/library';

// Plans: the list, the plan editor (checks before it sends; a change is a new version) and stopping a plan with a reason.
type Sent = { action: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  plans: [] as unknown[],
  reads: 0,
  claims: { v: 1, sa: true, o: {} } as { v: number; sa: boolean; o: Record<string, { r: string[]; b: string[]; p?: string }> },
}));
const calls = world.calls as Sent[];

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    return { data: {} };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org: { id: 'o1', name: 'Stories' }, branch: { id: 'b1', name: 'Central' }, branches: [], branchesLoading: false, branchName: () => 'Central' }),
}));
vi.mock('../data/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/billing')>()),
  listPlans: async () => {
    world.reads++;
    return world.plans;
  },
}));

const { PlansPage } = await import('../admin/members/Plans');

const plan = (over: Partial<Plan> = {}): Plan => ({
  id: 'pl1', name: 'Reader', description: '', options: [{ duration: 'MONTHLY', priceMinor: 30000 }], discount: null, depositMinor: 50000,
  maxSimultaneousBooks: 2, audiences: ['ADULTS'], deliveryEligible: false, renewalWindowDays: 30, status: 'ACTIVE', version: 1,
  ...over,
});

beforeEach(() => {
  cleanup();
  world.calls.length = 0;
  world.reads = 0;
  world.plans = [plan()];
  world.claims = { v: 1, sa: true, o: {} };
});

describe('Plans page', () => {
  it('checks a new plan before sending it, then creates it and reads the list again', async () => {
    const user = userEvent.setup();
    world.plans = [];
    render(<PlansPage />);
    expect(await screen.findByText(lt.plansEmpty)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: lt.newPlan }));
    const dialog = await screen.findByRole('dialog', { name: lt.newPlan });

    await user.click(within(dialog).getByRole('button', { name: t.create }));
    expect(within(dialog).getByText(lt.optionsPrice)).toBeTruthy();
    expect(calls).toHaveLength(0);

    await user.type(within(dialog).getByLabelText(lt.planName, { exact: false }), 'Family');
    await user.type(within(dialog).getByLabelText(lt.optionPrice(DURATION_LABELS.MONTHLY), { exact: false }), '450');
    await user.type(within(dialog).getByLabelText(lt.depositAmount, { exact: false }), '1000');
    await user.click(within(dialog).getByRole('button', { name: t.create }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.action === 'plans-create')).toMatchObject({
      orgId: 'o1', name: 'Family', options: [{ duration: 'MONTHLY', priceMinor: 45000 }], depositMinor: 100000, maxSimultaneousBooks: 2, discount: null,
    });
    await waitFor(() => expect(world.reads).toBe(2));
  });

  it('edits a plan as a new version of it', async () => {
    const user = userEvent.setup();
    render(<PlansPage />);
    await user.click(await screen.findByRole('button', { name: t.edit }));
    const dialog = await screen.findByRole('dialog', { name: lt.editPlan });
    const deposit = within(dialog).getByLabelText(lt.depositAmount, { exact: false });
    expect((deposit as HTMLInputElement).value).toBe('500');
    await user.clear(deposit);
    await user.type(deposit, '750');
    await user.click(within(dialog).getByRole('button', { name: t.save }));
    await waitFor(() => expect(calls.find((c) => c.action === 'plans-update')).toMatchObject({ orgId: 'o1', planId: 'pl1', depositMinor: 75000, options: [{ duration: 'MONTHLY', priceMinor: 30000 }] }));
  });

  it('stops selling a plan only with a reason', async () => {
    const user = userEvent.setup();
    render(<PlansPage />);
    await user.click(await screen.findByRole('button', { name: t.archive }));
    const dialog = await screen.findByRole('dialog', { name: lt.archivePlan('Reader') });
    await user.click(within(dialog).getByRole('button', { name: t.archive }));
    expect(calls).toHaveLength(0);
    await user.type(within(dialog).getByLabelText(t.reasonLabel, { exact: false }), 'Replaced by Family');
    await user.click(within(dialog).getByRole('button', { name: t.archive }));
    await waitFor(() => expect(calls.find((c) => c.action === 'plans-archive')).toMatchObject({ orgId: 'o1', planId: 'pl1', reason: 'Replaced by Family' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows plans without the editing buttons to someone who may not manage them', async () => {
    world.claims = { v: 1, sa: false, o: { o1: { r: [], b: ['*'], p: '' } } };
    render(<PlansPage />);
    expect(await screen.findByRole('heading', { name: 'Reader' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: lt.newPlan })).toBeNull();
    expect(screen.queryByRole('button', { name: t.edit })).toBeNull();
    expect(screen.queryByRole('button', { name: t.archive })).toBeNull();
  });
});
