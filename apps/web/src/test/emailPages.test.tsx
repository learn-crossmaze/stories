import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ct } from '../strings/control';
import { et } from '../strings/email';

// Master control → Email (the one sender, its key never shown) and Master control → Notifications (each
// notification's channels for the organization and per branch, and each email's wording). The server is faked at the
// Cloud Functions boundary, as in the other page tests.
type Sent = { action: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  email: null as unknown,
  overview: null as unknown,
  log: { emails: [] } as unknown,
  fail: null as null | { action: string; error: unknown },
}));
const calls = world.calls as Sent[];
const sent = (action: string) => calls.filter((c) => c.action === action);

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    if (world.fail?.action === data.action) throw world.fail.error;
    if (data.action === 'email-settings') return { data: world.email };
    if (data.action === 'email-saveSettings') return { data: { enabled: data.enabled, hasApiKey: true } };
    if (data.action === 'email-sendTest') return { data: { sentTo: data.to ?? 'me@stories.test', messageId: 'm1', provider: 'log' } };
    if (data.action === 'notifications-overview') return { data: world.overview };
    if (data.action === 'notifications-emailLog') return { data: world.log };
    if (data.action === 'notifications-set') return { data: { changed: Object.keys(data.events as object) } };
    return { data: {} };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'o1', name: 'Stories for All', type: 'CORPORATE', status: 'ACTIVE' },
    branches: [
      { id: 'b1', name: 'Central', code: 'CEN', status: 'ACTIVE' },
      { id: 'b2', name: 'North', code: 'NTH', status: 'ACTIVE' },
    ],
    branchesLoading: false,
    branchName: (id: string) => ({ b1: 'Central', b2: 'North' })[id] ?? id,
  }),
}));

const { EmailPage } = await import('../admin/control/Email');
const { NotificationsPage } = await import('../admin/control/Notifications');

const variables = [
  { key: 'member_name', label: 'Member name', sample: 'Asha' },
  { key: 'amount', label: 'Amount', sample: '₹500' },
  { key: 'organization_name', label: 'Organization name', sample: 'Stories for All' },
];

const receipt = {
  key: 'payment_receipt',
  label: 'Payment receipt',
  group: 'PAYMENTS',
  audience: 'MEMBER',
  when: 'A payment is received.',
  who: 'The member',
  planned: false,
  channels: { email: { standard: false, required: false } },
  email: {
    subject: 'Receipt for {{amount}}',
    body: 'Hello {{member_name}},\n\nThank you.',
    reworded: false,
    standardSubject: 'Receipt for {{amount}}',
    standardBody: 'Hello {{member_name}},\n\nThank you.',
    variables,
  },
  org: {},
};
const leave = {
  key: 'leave_decided',
  label: 'Leave decided',
  group: 'STAFF',
  audience: 'STAFF',
  when: 'A leave request is approved or rejected.',
  who: 'The employee',
  planned: false,
  channels: { inApp: { standard: true, required: false }, whatsapp: { standard: true, required: false }, email: { standard: false, required: false } },
  email: { subject: 'Leave', body: 'Hello', reworded: false, standardSubject: 'Leave', standardBody: 'Hello', variables },
  org: { whatsapp: false },
};
const failing = {
  key: 'email_failing',
  label: 'Emails failing',
  group: 'ALERTS',
  audience: 'STAFF',
  when: 'Emails keep failing.',
  who: 'Those who manage settings',
  planned: false,
  channels: { inApp: { standard: true, required: true } },
  email: null,
  org: {},
};

beforeEach(() => {
  cleanup();
  calls.length = 0;
  world.fail = null;
  world.email = {
    enabled: false,
    fromName: 'Stories',
    fromAddress: 'notifications@stories.test',
    host: 'api.zeptomail.in',
    hasApiKey: true,
    keyUnreadable: false,
    provider: 'log',
    updatedAt: '2026-12-18T10:00:00.000Z',
  };
  world.overview = { events: [receipt, leave, failing], branches: { b2: { leave_decided: { inApp: false } } }, email: { ready: true, module: 'ON' } };
  world.log = { emails: [] };
});

describe('Master control → Email', () => {
  it('never shows the saved key, keeps it when left empty, and switches email on', async () => {
    const user = userEvent.setup();
    render(<EmailPage />);
    const key = await screen.findByLabelText(et.apiKey);
    expect(key).toHaveValue('');
    expect(key).toHaveAttribute('type', 'password');
    expect(screen.getByText(et.apiKeySaved)).toBeInTheDocument();
    expect(screen.getByText(et.statusOff)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: et.enabled }));
    await user.click(screen.getByRole('button', { name: et.save }));
    await waitFor(() => expect(sent('email-saveSettings')).toHaveLength(1));
    expect(sent('email-saveSettings')[0]).toMatchObject({ enabled: true, fromAddress: 'notifications@stories.test', host: 'api.zeptomail.in', apiKey: '' });
    expect(await screen.findByText(et.saved(true))).toBeInTheDocument();
  });

  it('asks for the key and a proper address before switching email on, without calling the server', async () => {
    world.email = { enabled: false, fromName: null, fromAddress: null, host: 'api.zeptomail.in', hasApiKey: false, keyUnreadable: false, provider: 'zeptomail', updatedAt: null };
    const user = userEvent.setup();
    render(<EmailPage />);
    expect(await screen.findByText(et.statusNotSetUp)).toBeInTheDocument();
    // The test needs saved settings first.
    expect(screen.getByRole('button', { name: et.testSend })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: et.enabled }));
    await user.type(screen.getByLabelText(et.fromAddress), 'not an address');
    await user.click(screen.getByRole('button', { name: et.save }));
    expect(screen.getByText(et.apiKeyRequired)).toBeInTheDocument();
    expect(screen.getByText(et.fromAddressError)).toBeInTheDocument();
    expect(sent('email-saveSettings')).toHaveLength(0);

    await user.clear(screen.getByLabelText(et.fromAddress));
    await user.type(screen.getByLabelText(et.fromAddress), 'hello@stories.test');
    await user.type(screen.getByLabelText(et.apiKey), 'Zoho-enczapikey abc');
    await user.click(screen.getByRole('button', { name: et.save }));
    await waitFor(() => expect(sent('email-saveSettings')).toHaveLength(1));
    expect(sent('email-saveSettings')[0]).toMatchObject({ enabled: true, fromAddress: 'hello@stories.test', apiKey: 'Zoho-enczapikey abc' });
  });

  it('sends a test email to the address given, and says the test servers only log it', async () => {
    const user = userEvent.setup();
    render(<EmailPage />);
    expect(await screen.findByText(et.emailLogOnly)).toBeInTheDocument();
    await user.type(screen.getByLabelText(et.testTo), 'owner@stories.test');
    await user.click(screen.getByRole('button', { name: et.testSend }));
    expect(await screen.findByText(et.testLogged('owner@stories.test'))).toBeInTheDocument();
    expect(sent('email-sendTest')[0]).toMatchObject({ to: 'owner@stories.test' });
  });

  it('says when the saved key can no longer be read', async () => {
    world.email = { ...(world.email as object), hasApiKey: true, keyUnreadable: true };
    render(<EmailPage />);
    expect(await screen.findByText(et.emailKeyUnreadable)).toBeInTheDocument();
    expect(screen.getByText(et.apiKeyHint)).toBeInTheDocument();
  });
});

describe('Master control → Notifications', () => {
  it('lists every notification by group, with the channels each may use', async () => {
    render(<NotificationsPage />);
    expect(await screen.findByRole('heading', { level: 1, name: et.notifyTitle })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: et.groups.PAYMENTS })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: et.groups.ALERTS })).toBeInTheDocument();
    // The organization switched leave's WhatsApp off; its email is off as standard; the failure alert is always on.
    expect(screen.getByRole('checkbox', { name: et.channelFor(et.channels.whatsapp, 'Leave decided') })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: et.channelFor(et.channels.inApp, 'Leave decided') })).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: et.channelFor(et.channels.inApp, 'Emails failing') })).toBeNull();
    const alerts = screen.getByRole('heading', { level: 2, name: et.groups.ALERTS }).closest('section')!;
    expect(within(alerts).getByText(et.always)).toBeInTheDocument();
    await waitFor(() => expect(sent('notifications-emailLog')).toHaveLength(1));
    expect(await screen.findByText(et.logEmpty)).toBeInTheDocument();
  });

  it('sends only what changed for the organization', async () => {
    const user = userEvent.setup();
    render(<NotificationsPage />);
    await user.click(await screen.findByRole('checkbox', { name: et.channelFor(et.channels.email, 'Payment receipt') }));
    // Ticked and unticked again: nothing changed there.
    await user.click(screen.getByRole('checkbox', { name: et.channelFor(et.channels.inApp, 'Leave decided') }));
    await user.click(screen.getByRole('checkbox', { name: et.channelFor(et.channels.inApp, 'Leave decided') }));
    await user.click(screen.getByRole('button', { name: et.notifySave }));
    await waitFor(() => expect(sent('notifications-set')).toHaveLength(1));
    expect(sent('notifications-set')[0]).toMatchObject({ orgId: 'o1', branchId: null, events: { payment_receipt: { email: true } } });
    expect(Object.keys(sent('notifications-set')[0].events as object)).toEqual(['payment_receipt']);
    expect(await screen.findByText(et.savedCount(1))).toBeInTheDocument();
  });

  it('shows where a branch’s choice comes from, and sends null to follow the organization again', async () => {
    const user = userEvent.setup();
    render(<NotificationsPage />);
    await user.selectOptions(await screen.findByLabelText(et.notifyWhere), 'b2');
    const inApp = screen.getByRole('combobox', { name: et.channelFor(et.channels.inApp, 'Leave decided') });
    expect(inApp).toHaveValue('off');
    expect(within(inApp.closest('td')!).getByText(ct.fromBranch)).toBeInTheDocument();
    const whatsapp = screen.getByRole('combobox', { name: et.channelFor(et.channels.whatsapp, 'Leave decided') });
    expect(whatsapp).toHaveValue('');
    expect(within(whatsapp.closest('td')!).getByText(ct.fromOrg)).toBeInTheDocument();
    // The organization's choice is named in "follow".
    expect(within(whatsapp).getByRole('option', { name: et.follow(et.off) })).toBeInTheDocument();
    // No wording at a branch: it is the organization's.
    expect(screen.queryByRole('button', { name: et.wordingFor('Payment receipt') })).toBeNull();

    await user.selectOptions(inApp, '');
    await user.selectOptions(whatsapp, 'on');
    await user.click(screen.getByRole('button', { name: et.notifySave }));
    await waitFor(() => expect(sent('notifications-set')).toHaveLength(1));
    expect(sent('notifications-set')[0]).toMatchObject({ branchId: 'b2', events: { leave_decided: { inApp: null, whatsapp: true } } });
  });

  it('checks an email’s values before saving its wording, and can go back to the standard wording', async () => {
    const user = userEvent.setup();
    render(<NotificationsPage />);
    await user.click(await screen.findByRole('button', { name: et.wordingFor('Payment receipt') }));
    const dialog = await screen.findByRole('dialog');
    const subject = within(dialog).getByLabelText(et.subject);
    await user.clear(subject);
    await user.type(subject, 'Paid {{{{price}}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText(et.unknownValues('{{price}}'))).toBeInTheDocument();
    expect(sent('notifications-set')).toHaveLength(0);

    await user.clear(subject);
    await user.type(subject, 'Paid {{{{amount}} to {{{{organization_name}}');
    // The preview fills the example values.
    expect(within(dialog).getByText('Paid ₹500 to Stories for All')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent('notifications-set')).toHaveLength(1));
    expect(sent('notifications-set')[0]).toMatchObject({
      branchId: null,
      events: { payment_receipt: { subject: 'Paid {{amount}} to {{organization_name}}', body: 'Hello {{member_name}},\n\nThank you.' } },
    });
    expect(await screen.findByText(et.wordingSaved)).toBeInTheDocument();
  });

  it('goes back to the standard wording', async () => {
    world.overview = { ...(world.overview as object), events: [{ ...receipt, email: { ...receipt.email, subject: 'Our own', reworded: true } }] };
    const user = userEvent.setup();
    render(<NotificationsPage />);
    expect(await screen.findByText(et.reworded)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: et.wordingFor('Payment receipt') }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: et.useStandard }));
    await waitFor(() => expect(sent('notifications-set')).toHaveLength(1));
    expect(sent('notifications-set')[0]).toMatchObject({ events: { payment_receipt: { subject: null, body: null } } });
  });

  it('says when email can’t go out yet, and lists recent emails', async () => {
    world.overview = { ...(world.overview as object), email: { ready: false, module: 'OFF' } };
    world.log = {
      emails: [
        {
          id: 'e1',
          event: 'payment_receipt',
          branchId: 'b1',
          to: 'a***@example.com',
          recipient: 'Asha',
          subject: 'Receipt',
          status: 'FAILED',
          attempts: 5,
          error: 'Gave up after 5 tries.',
          at: '2026-12-18T10:00:00.000Z',
        },
      ],
    };
    render(<NotificationsPage />);
    expect(await screen.findByText(et.emailNotReady)).toBeInTheDocument();
    expect(screen.getByText(et.emailModuleOff)).toBeInTheDocument();
    const row = (await screen.findByText('Asha · a***@example.com')).closest('tr')!;
    expect(within(row).getByText(et.statuses.FAILED)).toBeInTheDocument();
    expect(within(row).getByText('Central')).toBeInTheDocument();
    expect(within(row).getByText(`Gave up after 5 tries. · ${et.logTries(5)}`)).toBeInTheDocument();
  });

  it('shows the server’s refusal in plain words', async () => {
    world.fail = {
      action: 'notifications-set',
      error: Object.assign(new FirebaseError('functions/invalid-argument', '“Payment receipt” isn’t sent in the app.'), { details: { reason: 'INVALID_INPUT' } }),
    };
    const user = userEvent.setup();
    render(<NotificationsPage />);
    await user.click(await screen.findByRole('checkbox', { name: et.channelFor(et.channels.email, 'Payment receipt') }));
    await user.click(screen.getByRole('button', { name: et.notifySave }));
    expect(await screen.findByText('“Payment receipt” isn’t sent in the app.')).toBeInTheDocument();
  });
});
