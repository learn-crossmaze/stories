import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../data/api';
import { paths } from '../paths';
import { mcx } from '../strings/masterControl';

// Master Control (D95, as LITMUS's): every section in groups down the left with "Find a setting", the scope at the top
// (the whole organisation or one branch), and Master Control's own sections as rows saying where each value comes
// from, with one Save bar. It took the place of All settings and the separate settings menus.
const world = vi.hoisted(() => ({
  claims: { v: 1, sa: false, o: {} } as { v: number; sa: boolean; o: Record<string, { r: string[]; b: string[] }> },
  off: [] as string[],
}));
const api = vi.hoisted(() => ({ readControl: vi.fn(), saveControl: vi.fn() }));

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: world.claims, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'o1', name: 'StoryMaze' },
    myBranches: [
      { id: 'cen', name: 'Central' },
      { id: 'nor', name: 'North' },
    ],
    moduleState: (key: string) => (world.off.includes(key) ? 'OFF' : 'ON'),
  }),
}));
vi.mock('../data/control', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/control')>()), ...api }));

const { ControlHome, MasterControl } = await import('../admin/control/MasterControl');
const { ControlSectionPage } = await import('../admin/control/ControlSection');
const { CONTROL_SECTIONS, searchSettings, SETTINGS_AREAS } = await import('../admin/control/settingsIndex');
const { moduleOfTab, NAV } = await import('../admin/nav');

const PANEL = () => <h2>Panel</h2>;
function show(at: string) {
  const router = createMemoryRouter(
    [
      {
        element: <MasterControl />,
        children: [
          { path: paths.adminSettings, element: <ControlHome /> },
          { path: paths.adminSettingsOrganisation, element: <ControlSectionPage section="organisation" /> },
          { path: paths.adminSettingsApps, element: <ControlSectionPage section="externalApps" /> },
          { path: paths.adminSettingsIncidents, element: <ControlSectionPage section="incidents" /> },
          { path: '*', element: <PANEL /> },
        ],
      },
    ],
    { initialEntries: [at] },
  );
  render(<RouterProvider router={router} />);
  return router;
}
const sectionsNav = () => screen.getByRole('navigation', { name: mcx.sectionsLabel });
const listed = () =>
  within(sectionsNav())
    .queryAllByRole('link')
    .map((l) => l.textContent);

const section = (over: Partial<Record<string, unknown>> = {}) => ({ standard: {}, org: {}, branch: null, effective: {}, branchKeys: [], version: 0, ...over });
const organisation = section({
  standard: { legalName: '', pan: '', tan: '' },
  org: { legalName: 'StoryMaze Libraries Pvt Ltd', pan: 'AAAPL1234C' },
  version: 3,
});
const reads = (branchId: string | null) => ({
  branchId,
  sections: {
    organisation,
    security: section({ standard: { keepSignedInDays: 30, notKeptHours: 12 } }),
    externalApps: section({ standard: { links: [] }, org: { links: [{ name: 'Mail', url: 'https://mail.example.com' }] }, branch: branchId ? {} : null, branchKeys: ['links'], version: 1 }),
    incidents: section({ standard: { kinds: [{ key: 'DAMAGE', label: '', off: false }] }, effective: { kinds: [{ key: 'DAMAGE', label: '', off: false }] } }),
    enquiryLists: section(),
    gstRates: section(),
  },
});

beforeEach(() => {
  cleanup();
  world.claims = { v: 1, sa: false, o: { o1: { r: ['OWN'], b: ['*'] } } };
  world.off = [];
  api.readControl.mockReset().mockImplementation(async (_org: string, branchId: string | null) => reads(branchId));
  api.saveControl.mockReset().mockResolvedValue({ section: 'organisation', branchId: null, values: {}, version: 4 });
});

describe('the settings index', () => {
  it('finds a setting by any of the words in its name or description, accents and case aside', () => {
    const hits = searchSettings(SETTINGS_AREAS, 'PROFESSIONAL tax');
    // Payroll holds the slabs; a branch's state decides which slabs it pays.
    expect(hits.map((h) => h.area.id)).toEqual(['branches', 'payroll']);
    expect(searchSettings(SETTINGS_AREAS, 'reserved book').map((h) => h.area.id)).toContain('library');
    expect(searchSettings(SETTINGS_AREAS, 'PAN').map((h) => h.area.id)).toContain('organisation');
    expect(searchSettings(SETTINGS_AREAS, 'signed in').map((h) => h.area.id)).toContain('security');
    expect(searchSettings(SETTINGS_AREAS, 'zzzz nothing')).toEqual([]);
  });

  it('declares each section once, as a page asking the same permission, and every section in the page is Master Control’s', () => {
    expect(new Set(SETTINGS_AREAS.map((a) => a.id)).size).toBe(SETTINGS_AREAS.length);
    for (const a of SETTINGS_AREAS) {
      const page = NAV.find((i) => i.to === a.to);
      expect(page, a.id).toBeTruthy();
      expect(a.settings.length, a.id).toBeGreaterThan(0);
      // The sections shown inside Master Control are its tabs; those kept elsewhere are pages of their own.
      expect(moduleOfTab(a.to)?.id === 'control', a.id).toBe(a.kind !== 'link');
      // Shelves and catalogue lists sit on pages anyone with books.view opens; the menu shows them with the settings.
      if (a.kind !== 'link') expect([page!.requires].flat(), a.id).toEqual([a.requires].flat());
    }
    expect(CONTROL_SECTIONS.map((a) => a.id)).toEqual(expect.arrayContaining(['organisation', 'security', 'externalApps', 'incidents', 'enquiryLists', 'gstRates', 'whatsapp', 'email']));
    // 2026-12-22 (D96): Roles is a page of the Organisation menu; Master Control still finds it, as a page of its own.
    expect(CONTROL_SECTIONS.map((a) => a.id)).not.toContain('roles');
    expect(SETTINGS_AREAS.find((a) => a.id === 'roles')).toMatchObject({ kind: 'link', to: paths.adminRoles });
  });
});

describe('the Master Control page', () => {
  it('lists an Owner’s sections in groups, keeps "Master Control" as the one heading and opens the first from its start', async () => {
    const router = show(paths.adminSettings);
    await waitFor(() => expect(router.state.location.pathname).toBe(paths.adminSettingsOrganisation));
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual([mcx.title]);
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('data-page-title', mcx.pageTitle(mcx.sections.organisation.title));
    expect(within(sectionsNav()).getByRole('list', { name: mcx.groups.general })).toBeInTheDocument();
    // 2026-12-22 (D96): Roles is listed as a page of its own (Organisation → Roles).
    expect(listed()).toEqual(expect.arrayContaining(['Organisation', 'Branding', 'Library rules', 'Incident types', 'GST rates', `Roles (${mcx.ownPage})`]));
    // Super Admins only.
    expect(listed()).not.toContain('Email');
    expect(within(sectionsNav()).getByRole('link', { name: 'Organisation' })).toHaveAttribute('aria-current', 'page');
    // Settings kept on a page of their own say so.
    const branches = within(sectionsNav()).getByRole('link', { name: /^Branches/ });
    expect(branches).toHaveAttribute('href', paths.adminBranches);
    expect(branches).toHaveTextContent(mcx.ownPage);
  });

  it('finds a setting by its words and says when nothing matches', async () => {
    const user = userEvent.setup();
    show(paths.adminSettingsOrganisation);
    await user.type(screen.getByRole('searchbox', { name: mcx.find }), 'reserved hold');
    expect(listed()).toEqual(['Library rules']);
    await user.clear(screen.getByRole('searchbox', { name: mcx.find }));
    await user.type(screen.getByRole('searchbox', { name: mcx.find }), 'qwerty');
    expect(listed()).toEqual([]);
    expect(within(sectionsNav()).getByRole('status')).toHaveTextContent(mcx.noMatch('qwerty'));
  });

  it('shows HR only the sections HR may change, and leaves out those whose module is off', () => {
    world.claims = { v: 1, sa: false, o: { o1: { r: ['HR'], b: ['*'] } } };
    world.off = ['leave'];
    show(paths.adminSettingsOrganisation);
    expect(listed()).toEqual(expect.arrayContaining(['Shifts and holidays', 'Reporting lines and notice']));
    expect(listed()).not.toContain('Leave types');
    expect(listed()).not.toContain('Branding');
    expect(listed()).not.toContain('Organisation');
  });

  it('says so when the person may change nothing here', () => {
    world.claims = { v: 1, sa: false, o: { o1: { r: ['EMP'], b: ['cen'] } } };
    show(paths.adminSettings);
    expect(screen.getByText(mcx.nothing)).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: mcx.sectionsLabel })).toBeNull();
  });

  it('keeps the branch chosen in the address and lists only the sections a branch can differ in', async () => {
    const user = userEvent.setup();
    const router = show(paths.adminSettingsApps);
    await user.selectOptions(screen.getByRole('combobox', { name: mcx.settingsFor }), 'cen');
    expect(router.state.location.search).toBe('?for=cen');
    expect(listed()).toEqual(expect.arrayContaining(['External apps', 'Library rules', 'Notifications']));
    expect(listed()).not.toContain('Organisation');
    expect(within(sectionsNav()).getByRole('link', { name: 'Library rules' })).toHaveAttribute('href', `${paths.adminLibraryRules}?for=cen`);
    await waitFor(() => expect(api.readControl).toHaveBeenLastCalledWith('o1', 'cen'));
    expect(await screen.findByRole('heading', { name: mcx.branchCard('Central') })).toBeInTheDocument();
  });
  // 2026-12-22: the scope reaches the panels too (settingsScope.test.tsx for the panels themselves).
  it('says above a panel whose values it shows at a branch, or that it is the same at every branch', async () => {
    show(`${paths.adminLibraryRules}?for=nor`);
    expect(await screen.findByText(mcx.panelAtBranch('North'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: mcx.toWholeOrg })).toHaveAttribute('href', paths.adminLibraryRules);
    cleanup();
    show(`${paths.adminBranding}?for=nor`);
    expect(await screen.findByText(mcx.panelOrgOnly('Branding', 'North'))).toBeInTheDocument();
    cleanup();
    // The whole organisation: no line.
    show(paths.adminLibraryRules);
    await screen.findByRole('heading', { name: 'Panel' });
    expect(screen.queryByRole('link', { name: mcx.toWholeOrg })).toBeNull();
  });
});

describe('a section of Master Control’s own', () => {
  it('says where each value comes from, counts the changes and saves them together with the version read', async () => {
    const user = userEvent.setup();
    show(paths.adminSettingsOrganisation);
    const pan = await screen.findByRole('textbox', { name: 'PAN' });
    expect(pan).toHaveValue('AAAPL1234C');
    const row = (field: HTMLElement) => field.closest('.cfg-row') as HTMLElement;
    expect(within(row(pan)).getByText(mcx.fromLabel(mcx.fromOrg))).toBeInTheDocument();
    expect(within(row(screen.getByRole('textbox', { name: 'TAN' }))).getByText(mcx.fromLabel(mcx.fromStandard))).toBeInTheDocument();
    // Nothing changed yet: no Save bar.
    expect(screen.queryByRole('button', { name: mcx.save(1) })).toBeNull();

    await user.clear(pan);
    await user.type(pan, 'bbbpl1234d');
    await user.type(screen.getByRole('textbox', { name: 'TAN' }), 'BLRS12345C');
    expect(screen.getByText(mcx.unsaved(2))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: mcx.save(2) }));
    await waitFor(() => expect(api.saveControl).toHaveBeenCalledTimes(1));
    expect(api.saveControl).toHaveBeenCalledWith({ orgId: 'o1', section: 'organisation', branchId: null, values: { pan: 'BBBPL1234D', tan: 'BLRS12345C' }, reset: [], expectedVersion: 3 });
    expect(await screen.findByText(mcx.saved)).toBeInTheDocument();
  });

  it('sets a value back to the standard one', async () => {
    const user = userEvent.setup();
    show(paths.adminSettingsOrganisation);
    const name = await screen.findByRole('textbox', { name: 'Registered name' });
    await user.click(within(name.closest('.cfg-row') as HTMLElement).getByRole('button', { name: mcx.useStandard }));
    expect(name).toHaveValue('');
    await user.click(screen.getByRole('button', { name: mcx.save(1) }));
    await waitFor(() => expect(api.saveControl).toHaveBeenCalledWith(expect.objectContaining({ values: {}, reset: ['legalName'] })));
  });

  it('keeps the changes on screen when someone saved the section meanwhile', async () => {
    const user = userEvent.setup();
    api.saveControl.mockRejectedValueOnce(new ApiError('Someone else changed this', 'CHANGED_MEANWHILE'));
    show(paths.adminSettingsOrganisation);
    const pan = await screen.findByRole('textbox', { name: 'PAN' });
    await user.clear(pan);
    await user.type(pan, 'CCCPL1234E');
    await user.click(screen.getByRole('button', { name: mcx.save(1) }));
    expect(await screen.findByText(mcx.changedMeanwhile)).toBeInTheDocument();
    expect(pan).toHaveValue('CCCPL1234E');
    await user.click(screen.getByRole('button', { name: mcx.reload }));
    await waitFor(() => expect(api.readControl).toHaveBeenCalledTimes(2));
  });

  it('switches a choice off rather than taking it out, and adds one of the organisation’s own', async () => {
    const user = userEvent.setup();
    show(paths.adminSettingsIncidents);
    const damage = await screen.findByRole('checkbox', { name: mcx.choiceOn('Damage') });
    await user.click(damage);
    expect(screen.queryByRole('button', { name: mcx.choiceRemove('Damage') })).toBeNull();
    await user.click(screen.getByRole('button', { name: mcx.choiceAdd }));
    await user.type(screen.getByRole('textbox', { name: mcx.choiceName(2) }), 'Water leak');
    await user.click(screen.getByRole('button', { name: mcx.save(1) }));
    await waitFor(() =>
      expect(api.saveControl).toHaveBeenCalledWith(
        expect.objectContaining({
          section: 'incidents',
          values: {
            kinds: [
              { key: 'DAMAGE', label: '', off: true },
              { key: '', label: 'Water leak', off: false },
            ],
          },
        }),
      ),
    );
  });

  it('at a branch, sets its own menu links or follows the organisation’s', async () => {
    const user = userEvent.setup();
    show(`${paths.adminSettingsApps}?for=nor`);
    expect(await screen.findByRole('heading', { name: mcx.branchCard('North') })).toBeInTheDocument();
    const fieldset = screen.getByRole('group', { name: mcx.sections.externalApps.fields.links[0] });
    // Nothing of its own yet: the organisation's links, marked as such.
    expect(within(fieldset).getByRole('textbox', { name: mcx.appName(1) })).toHaveValue('Mail');
    expect(within(fieldset.closest('.cfg-row') as HTMLElement).getByText(mcx.fromLabel(mcx.fromOrg))).toBeInTheDocument();
    await user.click(within(fieldset).getByRole('button', { name: mcx.appAdd }));
    await user.type(within(fieldset).getByRole('textbox', { name: mcx.appName(2) }), 'Drive');
    await user.type(within(fieldset).getByRole('textbox', { name: mcx.appUrl(2) }), 'drive.example.com');
    expect(within(fieldset.closest('.cfg-row') as HTMLElement).getByText(mcx.fromLabel(mcx.fromBranch))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: mcx.save(1) }));
    await waitFor(() =>
      expect(api.saveControl).toHaveBeenCalledWith(
        expect.objectContaining({
          branchId: 'nor',
          section: 'externalApps',
          values: {
            links: [
              { name: 'Mail', url: 'https://mail.example.com' },
              { name: 'Drive', url: 'https://drive.example.com' },
            ],
          },
          expectedVersion: 1,
        }),
      ),
    );
  });
});
