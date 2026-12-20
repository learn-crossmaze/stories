import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { OfferLetter } from '../data/offers';
import { t } from '../strings';
import { ht } from '../strings/hr';

// Offer letters answered online (docs/DECISIONS.md D41): the person's own card (I accept / Decline with a reason,
// nothing to answer once the date has passed or an answer is in), the answer as HR sees it, and the joining link HR
// makes on request.
type Sent = { action: string } & Record<string, unknown>;

const world = vi.hoisted(() => ({
  calls: [] as unknown[],
  respond: (() => ({})) as (data: never) => unknown,
  mine: [] as unknown[],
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
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: false, o: {} }, user: { uid: 'u1' } }) }));
vi.mock('../config/env', async (o) => ({ ...(await o<typeof import('../config/env')>()), env: { siteUrl: 'https://site.example' } }));
vi.mock('../data/offers', async (o) => ({ ...(await o<typeof import('../data/offers')>()), myOffers: async () => world.mine }));

const { AcceptanceNote, JoiningLinkDialog, MyOfferCard, linkable } = await import('../admin/people/OfferAnswers');

const offer = (over: Partial<OfferLetter> = {}): OfferLetter => ({
  id: 'l1',
  orgId: 'o1',
  kind: 'OFFER',
  employeeId: 'e1',
  employeeName: 'Asha Rao',
  employeeCode: 'E-0001',
  employeeUid: 'u1',
  branchId: 'b1',
  number: 'OL-0001',
  issuedOn: '2026-12-01',
  designation: 'Librarian',
  department: null,
  employmentType: 'FULL_TIME',
  joiningDate: '2027-01-04',
  annualCtc: 300000,
  probationMonths: 3,
  noticeDays: 30,
  acceptBy: '2099-01-01',
  reportingTo: null,
  workLocation: 'Central',
  terms: '',
  signatoryName: 'HR',
  status: 'RELEASED',
  documentId: 'd1',
  releasedByEmail: 'hr@example.com',
  releasedAt: null,
  withdrawnReason: null,
  acceptance: { status: 'WAITING' },
  ...over,
});

beforeEach(() => {
  cleanup();
  world.calls.length = 0;
  world.mine = [];
  world.respond = () => ({});
});

describe('Your offer letter (My profile)', () => {
  it('shows nothing without a released offer', async () => {
    world.mine = [offer({ status: 'WITHDRAWN' })];
    const { container } = render(<MyOfferCard orgId="o1" />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('accepts once, with the request id the server replays', async () => {
    world.mine = [offer()];
    world.respond = () => ({ acceptance: 'ACCEPTED' });
    render(<MyOfferCard orgId="o1" />);
    await userEvent.click(await screen.findByRole('button', { name: ht.myOfferAccept }));
    expect(screen.getByRole('dialog', { name: ht.myOfferAcceptTitle })).toHaveTextContent(ht.myOfferAcceptBody);
    world.mine = [offer({ acceptance: { status: 'ACCEPTED', by: 'EMPLOYEE', at: '2026-12-18' } })];
    await userEvent.click(screen.getAllByRole('button', { name: ht.myOfferAccept }).at(-1)!);
    await waitFor(() => expect(calls.filter((c) => c.action === 'offers-respond')).toHaveLength(1));
    expect(calls[0]).toMatchObject({ action: 'offers-respond', orgId: 'o1', offerId: 'l1', decision: 'ACCEPT', requestId: expect.any(String) });
    expect(await screen.findByText(/You accepted this offer/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: ht.myOfferAccept })).not.toBeInTheDocument();
  });

  it('asks why before a decline goes to the server', async () => {
    world.mine = [offer()];
    render(<MyOfferCard orgId="o1" />);
    await userEvent.click(await screen.findByRole('button', { name: ht.myOfferDecline }));
    const submit = screen.getAllByRole('button', { name: ht.myOfferDecline }).at(-1)!;
    await userEvent.click(submit);
    expect(screen.getByText(t.required)).toBeInTheDocument();
    expect(calls).toHaveLength(0);
    await userEvent.type(screen.getByLabelText(ht.myOfferDeclineReason), 'Moving to another city');
    await userEvent.click(submit);
    await waitFor(() => expect(calls[0]).toMatchObject({ action: 'offers-respond', decision: 'DECLINE', reason: 'Moving to another city' }));
  });

  // 2026-12-18: letters released before answers were taken online have no `acceptance`; their employees, often long
  // since joined, are never asked to answer them.
  it('shows nothing for an offer released before answers were taken online', async () => {
    world.mine = [offer({ acceptance: undefined, acceptBy: '2020-01-01' }), offer({ id: 'l0', acceptance: undefined, acceptBy: null })];
    const { container } = render(<MyOfferCard orgId="o1" />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByRole('button', { name: ht.myOfferAccept })).not.toBeInTheDocument();
  });

  it('offers no answer once the date has passed', async () => {
    world.mine = [offer({ acceptBy: '2020-01-01' })];
    render(<MyOfferCard orgId="o1" />);
    expect(await screen.findByText(ht.myOfferLapsed)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: ht.myOfferAccept })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: ht.myOfferOpen })).toBeInTheDocument();
  });
});

describe('the answer as HR sees it', () => {
  it('says who declined, how and why', () => {
    render(<AcceptanceNote offer={offer({ acceptance: { status: 'DECLINED', by: 'CANDIDATE', name: 'Asha Rao', at: '2026-12-18', reason: 'Another offer' } })} />);
    expect(screen.getByText(ht.acceptanceStatus.DECLINED)).toBeInTheDocument();
    expect(screen.getByText(ht.acceptanceReason('Another offer'))).toBeInTheDocument();
  });

  it('shows no waiting answer on a withdrawn offer, and nothing on other letters', () => {
    const { container } = render(
      <>
        <AcceptanceNote offer={offer({ status: 'WITHDRAWN' })} />
        <AcceptanceNote offer={offer({ kind: 'APPOINTMENT', acceptance: undefined })} />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('offers a joining link only while the offer can still be answered', () => {
    expect(linkable(offer())).toBe(true);
    // 2026-12-18: an offer released before answers were taken online gets no link (the server refuses one).
    expect(linkable(offer({ acceptance: undefined }))).toBe(false);
    expect(linkable(offer({ acceptance: { status: 'ACCEPTED' } }))).toBe(false);
    expect(linkable(offer({ acceptBy: '2020-01-01' }))).toBe(false);
    expect(linkable(offer({ status: 'SUPERSEDED' }))).toBe(false);
    expect(linkable(offer({ kind: 'CUSTOM' }))).toBe(false);
  });
});

describe('joining link', () => {
  it('makes a link on request and shows the website address to copy', async () => {
    const code = 'a'.repeat(64);
    world.respond = () => ({ orgId: 'o1', offerId: 'l1', code, acceptBy: '2099-01-01' });
    render(<JoiningLinkDialog offer={offer({ joiningLink: { madeAt: '2026-12-10', madeByEmail: 'hr@example.com' } })} onClose={() => undefined} />);
    expect(screen.getByText(/A link was made by hr@example.com/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: ht.joiningLinkRemake }));
    expect(calls[0]).toMatchObject({ action: 'offers-joiningLink', orgId: 'o1', offerId: 'l1' });
    expect(await screen.findByLabelText(ht.joiningLinkLabel)).toHaveValue(`https://site.example/offer?o=o1&l=l1&c=${code}`);
    expect(screen.getByRole('button', { name: ht.joiningLinkCopy })).toBeInTheDocument();
  });
});
