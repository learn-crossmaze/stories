import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Org } from '../data/org';
import { ct } from '../strings/control';

// Master control → Branding (the organization's logo, colour and short name) and Library rules branch by branch:
// each branch's value says where it comes from, and "Use organisation setting" drops the branch's own. The server
// is faked at the Cloud Functions boundary, as in the other page tests.
type Sent = { action: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  org: null as unknown,
  rules: null as unknown,
  reloadOrgs: (() => undefined) as () => void,
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (data.action === 'config-libraryRules') return { data: world.rules };
    if (data.action === 'orgs-setTax') return { data: { orgId: 'o1', tax: { legalName: data.legalName, pan: data.pan, tan: data.tan } } };
    if (data.action === 'orgs-setLogo') return { data: { logoUrl: data.image ? 'https://example.test/new.png' : null } };
    return { data: {} };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: false, o: { o1: { r: ['OWN'], b: ['*'] } } }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: world.org,
    reloadOrgs: world.reloadOrgs,
    branches: [
      { id: 'b1', name: 'Central', code: 'CEN', status: 'ACTIVE' },
      { id: 'b2', name: 'North', code: 'NTH', status: 'ACTIVE' },
      { id: 'b3', name: 'Closed one', code: 'OLD', status: 'ARCHIVED' },
    ],
    branchesLoading: false,
    branchName: (id: string) => id,
  }),
}));
// Shrinking a picked image needs a real canvas; here it hands back what a shrunk PNG would be.
vi.mock('../shared/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/image')>()),
  logoForUpload: async () => 'iVBORw0KGgo=',
}));

const { BrandingPage } = await import('../admin/control/Branding');
const { LibraryRulesPage } = await import('../admin/control/LibraryRules');

const baseOrg = { id: 'o1', name: 'StoryMaze', type: 'CORPORATE', status: 'ACTIVE' } as Org;

beforeEach(() => {
  cleanup();
  calls.length = 0;
  world.org = { ...baseOrg };
  world.reloadOrgs = vi.fn();
  world.rules = {
    rules: { reservationHoldHours: 48, makerCheckerThresholdMinor: 100000 },
    defaults: { reservationHoldHours: 48, makerCheckerThresholdMinor: 100000 },
    branches: { b2: { reservationHoldHours: 72 } },
  };
});

describe('Branding', () => {
  it('checks the short name and colour code before sending, then saves them', async () => {
    const user = userEvent.setup();
    render(<BrandingPage />);
    await user.type(screen.getByLabelText(ct.brandShortName), 'A name far too long for a menu row');
    await user.click(screen.getByRole('checkbox', { name: ct.brandColorNone }));
    const code = screen.getByLabelText(ct.brandColorCode);
    await user.clear(code);
    await user.type(code, 'blue');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText(ct.brandShortNameError)).toBeInTheDocument();
    expect(screen.getByText(ct.brandColorError)).toBeInTheDocument();
    expect(sent('orgs-setBranding')).toHaveLength(0);

    await user.clear(screen.getByLabelText(ct.brandShortName));
    await user.type(screen.getByLabelText(ct.brandShortName), 'City Reads');
    await user.clear(code);
    await user.type(code, '#1F6F8B');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(ct.brandSaved);
    expect(sent('orgs-setBranding')[0]).toMatchObject({ orgId: 'o1', shortName: 'City Reads', color: '#1f6f8b' });
    expect(world.reloadOrgs).toHaveBeenCalled();
  });

  it('goes back to StoryMaze’s own colour when that is ticked', async () => {
    const user = userEvent.setup();
    world.org = { ...baseOrg, branding: { shortName: 'City Reads', color: '#1f6f8b', logoUrl: null } };
    render(<BrandingPage />);
    await user.click(screen.getByRole('checkbox', { name: ct.brandColorNone }));
    expect(screen.queryByLabelText(ct.brandColorCode)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(ct.brandSaved);
    expect(sent('orgs-setBranding')[0]).toMatchObject({ shortName: 'City Reads', color: null });
  });

  it('refuses a file that isn’t an image, sends a picked logo, and removes it', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<BrandingPage />);
    const input = screen.getByLabelText(ct.brandLogoChoose, { selector: 'input' });
    fireEvent.change(input, { target: { files: [new File(['%PDF'], 'logo.pdf', { type: 'application/pdf' })] } });
    expect(await screen.findByText(ct.brandLogoType)).toBeInTheDocument();
    expect(sent('orgs-setLogo')).toHaveLength(0);

    fireEvent.change(input, { target: { files: [new File(['png'], 'logo.png', { type: 'image/png' })] } });
    await screen.findByText(ct.brandLogoSaved);
    expect(sent('orgs-setLogo')[0]).toMatchObject({ orgId: 'o1', image: 'iVBORw0KGgo=' });

    // The organization reloads with its logo: it can be replaced or removed.
    world.org = { ...baseOrg, branding: { shortName: null, color: null, logoUrl: 'https://example.test/new.png' } };
    rerender(<BrandingPage />);
    expect(screen.getByRole('img', { name: ct.brandLogoAlt('StoryMaze') })).toHaveAttribute('src', 'https://example.test/new.png');
    await user.click(screen.getByRole('button', { name: ct.brandLogoRemove }));
    await screen.findByText(ct.brandLogoRemoved);
    expect(sent('orgs-setLogo')[1]).toMatchObject({ image: null });
  });
});

describe('Tax registration', () => {
  it('shows what is kept, checks the PAN and TAN before sending, and sends them in capitals', async () => {
    const user = userEvent.setup();
    world.org = { ...baseOrg, tax: { legalName: 'StoryMaze Libraries Pvt Ltd', pan: '', tan: '' } };
    render(<BrandingPage />);
    expect(screen.getByRole('heading', { level: 2, name: ct.taxTitle })).toBeInTheDocument();
    expect(screen.getByLabelText(ct.taxLegalName)).toHaveValue('StoryMaze Libraries Pvt Ltd');
    await user.type(screen.getByLabelText(ct.taxPan), 'AABC1234F');
    await user.type(screen.getByLabelText(ct.taxTan), 'BLR12345C');
    await user.click(screen.getByRole('button', { name: ct.taxSave }));
    expect(screen.getByText(ct.taxPanError)).toBeInTheDocument();
    expect(screen.getByText(ct.taxTanError)).toBeInTheDocument();
    expect(sent('orgs-setTax')).toHaveLength(0);

    await user.clear(screen.getByLabelText(ct.taxPan));
    await user.type(screen.getByLabelText(ct.taxPan), ' aabcs1234f ');
    await user.clear(screen.getByLabelText(ct.taxTan));
    await user.type(screen.getByLabelText(ct.taxTan), 'blrs12345c');
    await user.click(screen.getByRole('button', { name: ct.taxSave }));
    await screen.findByText(ct.taxSaved);
    expect(sent('orgs-setTax')).toEqual([expect.objectContaining({ orgId: 'o1', legalName: 'StoryMaze Libraries Pvt Ltd', pan: 'AABCS1234F', tan: 'BLRS12345C' })]);
    expect(world.reloadOrgs).toHaveBeenCalled();
  });
});

describe('Library rules branch by branch', () => {
  it('shows where each branch’s value comes from', async () => {
    render(<LibraryRulesPage />);
    const table = await screen.findByRole('table');
    const central = within(table).getByText('Central').closest('tr')!;
    const north = within(table).getByText('North').closest('tr')!;
    expect(within(central).getAllByText(ct.fromOrg)).toHaveLength(2);
    expect(within(north).getByText(ct.hours(72))).toBeInTheDocument();
    expect(within(north).getByText(ct.fromBranch)).toBeInTheDocument();
    expect(within(north).getByText(ct.fromOrg)).toBeInTheDocument();
    // Archived branches have nothing to set.
    expect(within(table).queryByText('Closed one')).toBeNull();
  });

  it('gives a branch its own value, and goes back to the organization’s with “Use organisation setting”', async () => {
    const user = userEvent.setup();
    render(<LibraryRulesPage />);
    const table = await screen.findByRole('table');

    await user.click(within(table).getByRole('button', { name: `${ct.change}: Central` }));
    let dialog = await screen.findByRole('dialog', { name: ct.rulesAt('Central') });
    const hold = within(dialog).getByRole('group', { name: ct.holdHours });
    expect(within(hold).getByText(ct.fromOrg)).toBeInTheDocument();
    expect(within(hold).getByText(ct.orgValue(ct.hours(48)))).toBeInTheDocument();
    await user.click(within(hold).getByRole('button', { name: ct.setForBranch }));
    expect(within(hold).getByText(ct.fromBranch)).toBeInTheDocument();
    const field = within(hold).getByRole('spinbutton', { name: ct.holdHours });
    await user.clear(field);
    await user.type(field, '500');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText(ct.holdHoursError)).toBeInTheDocument();
    expect(sent('config-setBranchLibraryRules')).toHaveLength(0);
    await user.clear(field);
    await user.type(field, '24');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await screen.findByText(ct.savedFor('Central'));
    expect(sent('config-setBranchLibraryRules')[0]).toMatchObject({ orgId: 'o1', branchId: 'b1', reservationHoldHours: 24, makerCheckerThresholdMinor: null });

    await user.click(within(table).getByRole('button', { name: `${ct.change}: North` }));
    dialog = await screen.findByRole('dialog', { name: ct.rulesAt('North') });
    const northHold = within(dialog).getByRole('group', { name: ct.holdHours });
    expect(within(northHold).getByRole('spinbutton', { name: ct.holdHours })).toHaveValue(72);
    await user.click(within(northHold).getByRole('button', { name: ct.useOrg }));
    expect(within(northHold).getByText(ct.fromOrg)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent('config-setBranchLibraryRules')).toHaveLength(2));
    expect(sent('config-setBranchLibraryRules')[1]).toMatchObject({ branchId: 'b2', reservationHoldHours: null, makerCheckerThresholdMinor: null });
  });
});
