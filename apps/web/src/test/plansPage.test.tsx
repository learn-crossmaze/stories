import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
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
  /** The server's answer to a command: its data, or an error it fails with. */
  respond: (() => ({})) as (data: never) => unknown,
  claims: { v: 1, sa: true, o: {} } as { v: number; sa: boolean; o: Record<string, { r: string[]; b: string[]; p?: string }> },
}));
const calls = world.calls as Sent[];

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    const answer = world.respond(data as never);
    if (answer instanceof Error) throw answer;
    return { data: answer };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({ org: { id: 'o1', name: 'StoryMaze' }, branch: { id: 'b1', name: 'Central' }, branches: [], branchesLoading: false, branchName: () => 'Central' }),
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
  id: 'pl1',
  name: 'Reader',
  description: '',
  options: [{ duration: 'MONTHLY', priceMinor: 30000 }],
  discount: null,
  depositMinor: 50000,
  maxSimultaneousBooks: 2,
  audiences: ['ADULTS'],
  deliveryEligible: false,
  renewalWindowDays: 30,
  status: 'ACTIVE',
  version: 1,
  ...over,
});

beforeEach(() => {
  cleanup();
  world.calls.length = 0;
  world.reads = 0;
  world.respond = () => ({});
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
      orgId: 'o1',
      name: 'Family',
      options: [{ duration: 'MONTHLY', priceMinor: 45000 }],
      depositMinor: 100000,
      maxSimultaneousBooks: 2,
      discount: null,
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
    await waitFor(() =>
      expect(calls.find((c) => c.action === 'plans-update')).toMatchObject({ orgId: 'o1', planId: 'pl1', depositMinor: 75000, options: [{ duration: 'MONTHLY', priceMinor: 30000 }] }),
    );
  });

  it('shows what the server found wrong at each field, and the rest above the buttons', async () => {
    const user = userEvent.setup();
    world.respond = () =>
      Object.assign(new FirebaseError('functions/invalid-argument', 'Please correct 3 fields. [400]'), {
        details: {
          reason: 'INVALID_INPUT',
          issues: [
            { path: 'options.0.priceMinor', label: 'Option 1 price', message: 'Enter ₹1 or more.' },
            { path: 'maxSimultaneousBooks', label: 'Books at a time', message: 'Enter 20 or less.' },
            { path: 'discount.durations', label: 'Discount durations', message: 'The discount names a billing period this plan does not offer.' },
          ],
        },
      });
    render(<PlansPage />);
    await user.click(await screen.findByRole('button', { name: t.edit }));
    const dialog = await screen.findByRole('dialog', { name: lt.editPlan });
    await user.click(within(dialog).getByRole('button', { name: t.save }));

    const price = within(dialog).getByLabelText(lt.optionPrice(DURATION_LABELS.MONTHLY), { exact: false });
    await waitFor(() => expect(price.getAttribute('aria-invalid')).toBe('true'));
    expect(within(dialog).getByText('Enter ₹1 or more.').id).toBe(price.getAttribute('aria-describedby'));
    expect(within(dialog).getByLabelText(lt.maxBooks, { exact: false }).getAttribute('aria-invalid')).toBe('true');
    // No discount on screen to mark: said in words, with the field's name.
    expect(within(dialog).getByRole('alert').textContent).toBe(`${t.fixFieldsAndThese} Discount durations: The discount names a billing period this plan does not offer.`);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('lets a price’s problem go when the periods offered change, rather than show it under another price', async () => {
    const user = userEvent.setup();
    world.respond = () =>
      Object.assign(new FirebaseError('functions/invalid-argument', 'Option 2 price: Enter ₹1 or more. [400]'), {
        details: { reason: 'INVALID_INPUT', issues: [{ path: 'options.1.priceMinor', label: 'Option 2 price', message: 'Enter ₹1 or more.' }] },
      });
    render(<PlansPage />);
    await user.click(await screen.findByRole('button', { name: t.edit }));
    const dialog = await screen.findByRole('dialog', { name: lt.editPlan });
    await user.click(within(dialog).getByRole('checkbox', { name: DURATION_LABELS.ANNUAL }));
    const yearly = within(dialog).getByLabelText(lt.optionPrice(DURATION_LABELS.ANNUAL));
    await user.type(yearly, '0.5');
    await user.click(within(dialog).getByRole('button', { name: t.save }));
    // Sent second (Monthly, then Yearly): the server's options.1 is the yearly price.
    await waitFor(() => expect(yearly.getAttribute('aria-invalid')).toBe('true'));

    // Quarterly now comes second in the list sent: the yearly price's problem must not move under it.
    await user.click(within(dialog).getByRole('checkbox', { name: DURATION_LABELS.QUARTERLY }));
    expect(within(dialog).queryByText('Enter ₹1 or more.')).toBeNull();
    expect(within(dialog).getByLabelText(lt.optionPrice(DURATION_LABELS.QUARTERLY), { exact: false }).getAttribute('aria-invalid')).toBe('false');
    expect(yearly.getAttribute('aria-invalid')).toBe('false');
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

  it('marks a plan as the recommended plan on the website from its form, and says which plan loses the ribbon', async () => {
    const user = userEvent.setup();
    world.plans = [plan({ id: 'pl0', name: 'Family', recommended: true }), plan()];
    render(<PlansPage />);
    const family = (await screen.findByRole('heading', { name: 'Family' })).closest('article')!;
    const reader = screen.getByRole('heading', { name: 'Reader' }).closest('article')!;
    // The list shows which plan is recommended.
    expect(within(family).getByText(lt.recommendedBadge)).toBeTruthy();
    expect(within(reader).queryByText(lt.recommendedBadge)).toBeNull();

    await user.click(within(reader).getByRole('button', { name: t.edit }));
    const dialog = await screen.findByRole('dialog', { name: lt.editPlan });
    const toggle = within(dialog).getByRole('switch', { name: lt.recommended });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    expect(toggle.getAttribute('aria-describedby')).toBe('plan-recommended-hint');
    expect(within(dialog).getByText(lt.recommendedHint)).toBeTruthy();
    await user.click(toggle);
    expect(within(dialog).getByText(`${lt.recommendedHint} ${lt.recommendedMoves('Family')}`)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: t.save }));
    await waitFor(() => expect(calls.find((c) => c.action === 'plans-update')).toMatchObject({ orgId: 'o1', planId: 'pl1', recommended: true }));
  });

  it('takes the ribbon off the recommended plan, and starts a new plan unticked', async () => {
    const user = userEvent.setup();
    world.plans = [plan({ recommended: true })];
    render(<PlansPage />);
    await user.click(await screen.findByRole('button', { name: t.edit }));
    const dialog = await screen.findByRole('dialog', { name: lt.editPlan });
    const toggle = within(dialog).getByRole('switch', { name: lt.recommended });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    await user.click(toggle);
    await user.click(within(dialog).getByRole('button', { name: t.save }));
    await waitFor(() => expect(calls.find((c) => c.action === 'plans-update')).toMatchObject({ planId: 'pl1', recommended: false }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: lt.newPlan }));
    const create = await screen.findByRole('dialog', { name: lt.newPlan });
    expect((within(create).getByRole('switch', { name: lt.recommended }) as HTMLInputElement).checked).toBe(false);
  });

  it('leaves the ribbon alone when a save does not move the switch', async () => {
    const user = userEvent.setup();
    world.plans = [plan({ recommended: true })];
    render(<PlansPage />);
    await user.click(await screen.findByRole('button', { name: t.edit }));
    const dialog = await screen.findByRole('dialog', { name: lt.editPlan });
    const deposit = within(dialog).getByLabelText(lt.depositAmount, { exact: false });
    await user.clear(deposit);
    await user.type(deposit, '750');
    await user.click(within(dialog).getByRole('button', { name: t.save }));
    await waitFor(() => expect(calls.find((c) => c.action === 'plans-update')).toMatchObject({ planId: 'pl1', depositMinor: 75000 }));
    expect(calls.find((c) => c.action === 'plans-update')).not.toHaveProperty('recommended');
  });

  it('shows no Recommended badge on a stopped plan', async () => {
    world.plans = [plan({ status: 'ARCHIVED', recommended: true })];
    render(<PlansPage />);
    expect(await screen.findByRole('heading', { name: 'Reader' })).toBeTruthy();
    expect(screen.queryByText(lt.recommendedBadge)).toBeNull();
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
