import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TitleAccessDialog, titleAccessText } from '../admin/people/TitleAccess';
import type { StoriesClaims } from '../auth/claims';
import type { Designation } from '../data/hr';
import type { Org } from '../data/org';
import { ROLES } from '../generated/rbac';
import { t } from '../strings';
import { ux } from '../strings/users';

// A job title's default access (Master data → Job titles & checklists, 2026-12-22, D96), with the server faked at
// the Cloud Functions boundary.
type Sent = { action: string } & Record<string, unknown>;
const calls: Sent[] = [];
vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    calls.push(data);
    if (data.action === 'roles-list')
      return {
        data: {
          standard: [],
          custom: [
            { id: 'r1', name: 'Shelver', status: 'ACTIVE', permissions: [], branchIds: ['*'] },
            { id: 'r2', name: 'Old helper', status: 'OFF', permissions: [], branchIds: ['*'] },
          ],
        },
      };
    return { data: {} };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
const claims: StoriesClaims = { v: 1, sa: true, o: {} };
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims, user: { uid: 'me' } }) }));

const org = { id: 'o1', name: 'StoryMaze', type: 'CORPORATE', status: 'ACTIVE' } as unknown as Org;
const title = (over: Partial<Designation> = {}) => ({ id: 'd1', name: 'Librarian', ...over }) as unknown as Designation;

beforeEach(() => {
  calls.length = 0;
});

describe('Default access of a job title', () => {
  it('reads as the roles given and where', () => {
    const names = new Map([['r1', 'Shelver']]);
    expect(titleAccessText(null, names)).toBe(ux.titleAccessNone);
    expect(titleAccessText({ roles: ['LIBRARIAN'], customRoles: ['r1'], where: 'BRANCH' }, names)).toBe(`${ROLES.LIBRARIAN.label}, Shelver (${ux.titleWhereBranch})`);
  });

  it('is saved only with a reason, and offers roles switched off only when already chosen', async () => {
    const onSaved = vi.fn();
    render(<TitleAccessDialog org={org} designation={title()} onClose={() => undefined} onSaved={onSaved} />);
    const user = userEvent.setup();
    await screen.findByRole('checkbox', { name: 'Shelver' });
    expect(screen.queryByRole('checkbox', { name: 'Old helper' })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: ROLES.LIBRARIAN.label }));
    await user.click(screen.getByRole('checkbox', { name: 'Shelver' }));
    await user.click(screen.getByRole('button', { name: t.save }));
    expect(await screen.findByText(ux.reasonRequired)).toBeTruthy();
    expect(calls.some((c) => c.action === 'staff-setTitleAccess')).toBe(false);

    await user.type(screen.getByRole('textbox', { name: new RegExp(ux.reason) }), 'Librarians shelve too');
    await user.click(screen.getByRole('button', { name: t.save }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(calls.find((c) => c.action === 'staff-setTitleAccess')).toMatchObject({
      orgId: 'o1',
      designationId: 'd1',
      roles: ['LIBRARIAN'],
      customRoles: ['r1'],
      where: 'BRANCH',
      reason: 'Librarians shelve too',
    });
  });

  it('is for every branch when it gives an organisation-wide role', async () => {
    render(<TitleAccessDialog org={org} designation={title({ access: { roles: ['HR_ADMIN'], customRoles: ['r2'], where: 'BRANCH' } })} onClose={() => undefined} onSaved={() => undefined} />);
    const user = userEvent.setup();
    // A role switched off stays listed while the job title still names it, so it can be taken away.
    await screen.findByRole('checkbox', { name: 'Old helper' });
    expect(screen.getByRole('radio', { name: ux.titleWhereBranch })).toHaveProperty('disabled', true);
    expect(screen.getByRole('radio', { name: ux.titleWhereAll })).toHaveProperty('checked', true);
    await user.type(screen.getByRole('textbox', { name: new RegExp(ux.reason) }), 'Head office title');
    await user.click(screen.getByRole('button', { name: t.save }));
    await waitFor(() => expect(calls.find((c) => c.action === 'staff-setTitleAccess')).toMatchObject({ roles: ['HR_ADMIN'], where: 'ALL' }));
  });
});
