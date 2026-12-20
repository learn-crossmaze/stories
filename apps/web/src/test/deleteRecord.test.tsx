import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoriesClaims } from '../auth/claims';
import { t } from '../strings';
import { ct } from '../strings/control';

// Delete on a member's, an employee's and a copy's page (Super Admins): the dialog shows what would go or why the
// record is kept, and deletes only with the number typed and a reason. The server is faked at the Cloud Functions
// boundary, as in the other page tests.
type Sent = { action: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  plan: null as unknown,
  refuse: null as unknown,
  claims: null as unknown,
}));
const sent = (action: string) => (world.calls as Sent[]).filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action.endsWith('-deletePlan')) return { data: world.plan };
    if (data.action.endsWith('-delete')) {
      if (world.refuse) throw world.refuse;
      return { data: { number: 'CEN-M000012', numberReused: true, files: [], folders: [] } };
    }
    return { data: {} };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));

const { DeleteRecordButton } = await import('../admin/components/DeleteRecord');
const { sameNumber } = await import('../data/recordDelete');

const superAdmin: StoriesClaims = { v: 1, sa: true, o: {} };
const owner: StoriesClaims = { v: 1, sa: false, o: { o1: { r: ['BRANCH_OWNER'], b: ['*'] } } };
const PLAN = {
  number: 'CEN-M000012',
  name: 'Asha Rao',
  branchId: 'b1',
  removes: [
    { key: 'member', count: 1 },
    { key: 'subscriptions', count: 2 },
  ],
  files: [],
  numberReused: true,
  blockers: [],
};

beforeEach(() => {
  world.calls.length = 0;
  world.plan = PLAN;
  world.refuse = null;
  world.claims = superAdmin;
});

function open(onDeleted = vi.fn()) {
  render(<DeleteRecordButton kind="member" orgId="o1" recordId="m1" branchId="b1" onDeleted={onDeleted} />);
  return { user: userEvent.setup(), onDeleted };
}
const button = () => screen.getByRole('button', { name: ct.recordDeleteRecordLabel('member') });

describe('Delete a record added by mistake', () => {
  it('is shown to Super Admins only', () => {
    world.claims = owner;
    const { unmount } = render(<DeleteRecordButton kind="member" orgId="o1" recordId="m1" branchId="b1" onDeleted={vi.fn()} />);
    expect(screen.queryByRole('button', { name: ct.recordDeleteRecordLabel('member') })).not.toBeInTheDocument();
    unmount();
    world.claims = superAdmin;
    open();
    expect(button()).toBeInTheDocument();
  });

  it('shows what goes, and deletes only with the number typed and a reason', async () => {
    const { user, onDeleted } = open();
    await user.click(button());
    const dialog = await screen.findByRole('dialog', { name: ct.recordDeleteTitle('Asha Rao', 'CEN-M000012') });
    expect(sent('members-deletePlan')).toEqual([{ action: 'members-deletePlan', orgId: 'o1', memberId: 'm1' }]);
    expect(within(dialog).getByText(ct.recordDeleteParts.member)).toBeInTheDocument();
    expect(within(dialog).getByText(ct.recordDeleteCount(ct.recordDeleteParts.subscriptions, 2))).toBeInTheDocument();
    expect(within(dialog).getByText(ct.recordDeleteNumberReused('CEN-M000012'))).toBeInTheDocument();

    // A wrong number deletes nothing.
    await user.type(within(dialog).getByLabelText(ct.recordDeleteConfirmLabel('CEN-M000012')), 'CEN-M000013');
    await user.type(within(dialog).getByLabelText(new RegExp(t.reasonLabel)), 'Registered twice');
    await user.click(within(dialog).getByRole('button', { name: ct.recordDeleteYes }));
    expect(await within(dialog).findByText(ct.recordDeleteConfirmMismatch)).toBeInTheDocument();
    expect(sent('members-delete')).toEqual([]);

    const typed = within(dialog).getByLabelText(ct.recordDeleteConfirmLabel('CEN-M000012'));
    await user.clear(typed);
    await user.type(typed, 'cen-m000012');
    await user.click(within(dialog).getByRole('button', { name: ct.recordDeleteYes }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith('CEN-M000012'));
    expect(sent('members-delete')).toEqual([expect.objectContaining({ orgId: 'o1', memberId: 'm1', confirm: 'cen-m000012', reason: 'Registered twice' })]);
  });

  it('says why a record is kept, and offers nothing to delete', async () => {
    world.plan = {
      ...PLAN,
      blockers: [{ reason: 'MONEY_MOVED', key: 'payments', count: 1, message: 'Payments were received from this member, so the record is kept. Close the membership instead.' }],
    };
    const { user } = open();
    await user.click(button());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(ct.recordDeleteBlockedTitle)).toBeInTheDocument();
    expect(within(dialog).getByText(/Payments were received from this member/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: ct.recordDeleteYes })).not.toBeInTheDocument();
  });

  it('shows the server’s refusal in its words', async () => {
    world.refuse = new FirebaseError('functions/failed-precondition', 'Books were lent to this member, so the record is kept. Close the membership instead.');
    Object.assign(world.refuse as object, { details: { reason: 'RECORD_IN_USE' } });
    const { user, onDeleted } = open();
    await user.click(button());
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(ct.recordDeleteConfirmLabel('CEN-M000012')), 'CEN-M000012');
    await user.type(within(dialog).getByLabelText(new RegExp(t.reasonLabel)), 'Registered twice');
    await user.click(within(dialog).getByRole('button', { name: ct.recordDeleteYes }));
    expect(await within(dialog).findByText(/Books were lent to this member/)).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('names in words everything a delete can list', () => {
    // The kinds of thing each delete lists (`remove`, `removeFound`, `update` and the employee's LINKED records).
    const keys = new Set<string>();
    for (const file of ['members/delete.ts', 'hr/delete.ts', 'inventory/delete.ts']) {
      const src = readFileSync(resolve(import.meta.dirname, '../../../../functions/src', file), 'utf8');
      for (const m of src.matchAll(/\.(?:remove|removeFound|update)\('(\w+)'/g)) keys.add(m[1]);
      const linked = /const LINKED = \[([^\]]*)\]/.exec(src);
      for (const m of linked?.[1].matchAll(/'(\w+)'/g) ?? []) keys.add(m[1]);
    }
    expect(keys.size).toBeGreaterThan(20);
    expect([...keys].filter((k) => !ct.recordDeleteParts[k])).toEqual([]);
  });

  it('compares the number as the server does', () => {
    expect(sameNumber(' cen-m000012 ', 'CEN-M000012')).toBe(true);
    expect(sameNumber('CEN M000012', 'CEN-M000012')).toBe(false);
    expect(sameNumber('', '')).toBe(false);
  });
});
