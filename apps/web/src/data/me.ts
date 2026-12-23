import { call, command } from './api';
import { downloadFile } from './files';
import type { Delivery, DeliveryAddress, FeeBand } from './delivery';
import type { AgeGroup, Duration } from './common';
import type { SubscriptionUpgrade, UpgradeOption, UpgradeQuote } from './billing';
import type { Branding } from './org';

// Member self-service (functions/src/members/me.ts). Dates arrive as ISO strings.

export interface MyPlan {
  id: string;
  name: string;
  description: string;
  /** Billing options with today's prices. */
  options: { duration: Duration; months: number; priceMinor: number; listPriceMinor: number; discountMinor: number; discountLabel: string | null }[];
  depositMinor: number;
  maxSimultaneousBooks: number;
  deliveryEligible: boolean;
  renewalWindowDays: number;
}

export interface MySubscription {
  id: string;
  kind: 'NEW' | 'RENEWAL' | 'UPGRADE';
  status: 'PENDING_PAYMENT' | 'ACTIVE' | 'EXPIRED' | 'CANCELLED' | 'UPGRADED';
  upgrade?: SubscriptionUpgrade;
  /** The partner whose terms the plan was sold on (docs/PARTNERS.md). */
  partner?: { name: string; offMinor: number; billTo: 'MEMBER' | 'PARTNER' } | null;
  endedAt?: string | null;
  planSnapshot: { name: string; duration: Duration; maxSimultaneousBooks: number; priceMinor: number; depositMinor: number; deliveryEligible?: boolean };
  amountDue: { subscriptionMinor: number; depositMinor: number; totalMinor: number };
  startAt: string | null;
  endAt: string | null;
  createdAt: string;
}

export interface MyPayment {
  id: string;
  direction: 'IN' | 'OUT';
  purpose: string;
  lines: { type: string; amountMinor: number }[];
  amountMinor: number;
  method: string;
  reference: string | null;
  status: string;
  at: string;
  /** Received payments: the receipt's number and the tax invoice, where one was issued; refunds: the credit note. */
  receipt?: { number: string } | null;
  invoice?: { invoiceId: string; number: string } | null;
  creditNote?: { invoiceId: string; number: string } | null;
}

export interface MyLoan {
  id: string;
  bookId: string;
  bookTitle: string;
  copyCode: string;
  status: 'ACTIVE' | 'RETURNED' | 'LOST';
  issuedAt: string;
  returnedAt: string | null;
}

export interface MyReservation {
  id: string;
  bookId: string;
  bookTitle: string;
  branchId: string;
  status: 'WAITING' | 'ALLOCATED' | 'FULFILLED' | 'EXPIRED' | 'CANCELLED';
  holdUntil: string | null;
  queuedAt: string;
}

export interface MyLedgerEntry {
  id: string;
  type: string;
  deltaMinor: number;
  balanceAfterMinor: number;
  reason: string;
  at: string;
}

export interface Membership {
  orgId: string;
  orgName: string;
  /** The organization's logo, colour and short name (Master Control → Branding); each null until set. */
  branding?: Branding;
  memberId: string;
  /** The signed-in person's own membership (false: a child they are guardian for). */
  self: boolean;
  member: {
    code: string;
    fullName: string;
    dob: string;
    audience: AgeGroup;
    isMinor: boolean;
    phone: string | null;
    email: string | null;
    address: { line1: string; line2: string; city: string; state: string; postalCode: string } | null;
    /** Where the last home delivery was booked to (with landmark and map pin): prefills the next booking. */
    deliveryAddress?: DeliveryAddress | null;
    status: 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
    guardian: { memberId: string; name: string; relationship: string } | null;
    activeSubscriptionId: string | null;
    nextSubscriptionId: string | null;
    subscriptionEndsAt: string | null;
    renewalDueAt: string | null;
    planName: string | null;
    activeLoanCount: number;
    allocatedCount: number;
    waitingCount: number;
    lifetimeLoans: number;
    lifetimeExchanges: number;
    aadhaarLast4?: string | null;
    /** The school, company or housing society whose terms the member is on (docs/PARTNERS.md). */
    partnerName?: string | null;
    /** False when the member (or their parent) said no to appearing in event photos (docs/ALBUMS.md). */
    photosAllowed?: boolean;
  };
  branch: {
    id: string;
    name: string;
    phone: string;
    email: string;
    address: { line1: string; line2?: string; city: string; state: string; postalCode: string } | null;
    operatingHours: { day: string; open: string; close: string }[];
    onlinePayments: boolean;
    /** Home delivery from this branch (Settings → Delivery; not enabled while the module is off here). */
    delivery?: { enabled: boolean; feeMinor: number; feeBands?: FeeBand[]; pincodes: string[]; slots: string[]; maxDaysAhead: number };
    /**
     * The member features On at this branch (Master Control → Modules). A feature that is off is hidden: the server
     * refuses it anyway. Missing (a server from before the switches): all on.
     */
    modules?: {
      reservations: boolean;
      deliveries: boolean;
      onlinePayments: boolean;
      feedback?: boolean;
      enquiries?: boolean;
      addressSearch?: boolean;
      memberLetters?: boolean;
      albums?: boolean;
      shop?: boolean;
    };
  };
  /** Latest home deliveries, newest first. */
  deliveries?: Delivery[];
  subscriptions: MySubscription[];
  payments: MyPayment[];
  paymentRequests: { id: string; url: string | null; amountMinor: number; expiresAt: string }[];
  loans: MyLoan[];
  reservations: MyReservation[];
  deposit: { balanceMinor: number; status: string } | null;
  ledger: MyLedgerEntry[];
  plans: MyPlan[];
}

export interface Overview {
  linked: number;
  emailVerified: boolean;
  email: string | null;
  memberships: Membership[];
}

export const loadOverview = () => call<Overview>('me-overview', {});

export const subscribeToPlan = (m: Membership, planId: string, duration: Duration) => command<{ subscriptionId: string }>('me-subscribe', { orgId: m.orgId, memberId: m.memberId, planId, duration });

/** What upgrading now would cost (the days left on the current plan are credited). */
export const myUpgradeQuote = (m: Membership) => call<UpgradeQuote>('me-upgradeQuote', { orgId: m.orgId, memberId: m.memberId });

export const upgradeMyPlan = (m: Membership, o: Pick<UpgradeOption, 'planId' | 'duration'>) =>
  command<{ subscriptionId: string }>('me-upgrade', { orgId: m.orgId, memberId: m.memberId, planId: o.planId, duration: o.duration });

/** A payment's receipt and a tax invoice or credit note, saved as PDFs (docs/INVOICES.md). */
export const downloadMyReceipt = (m: Membership, paymentId: string) => downloadFile('me-receipt', { orgId: m.orgId, paymentId });
export const downloadMyInvoice = (m: Membership, invoiceId: string) => downloadFile('me-invoice', { orgId: m.orgId, invoiceId });
export const cancelUnpaid = (m: Membership, subscriptionId: string) => command('me-cancelPending', { orgId: m.orgId, subscriptionId });

/** Opens (or reuses) a Razorpay payment page for an unpaid subscription. */
export const startOnlinePayment = (m: Membership, subscriptionId: string) => call<{ url: string | null }>('me-pay', { orgId: m.orgId, subscriptionId, requestId: crypto.randomUUID() });

export const checkOnlinePayment = (m: Membership, subscriptionId: string) => call<{ paid: boolean }>('me-checkPayment', { orgId: m.orgId, subscriptionId });

export const reserveBook = (m: Membership, bookId: string, branchId: string) => command<{ status: 'ALLOCATED' | 'WAITING' }>('me-reserve', { orgId: m.orgId, memberId: m.memberId, bookId, branchId });

export const cancelMyReservation = (m: Membership, reservationId: string) => command('me-cancelReservation', { orgId: m.orgId, reservationId });

/** The term in force: the active subscription, if its end is still ahead. */
export function currentTerm(m: Membership): MySubscription | null {
  const now = Date.now();
  return m.subscriptions.find((s) => s.status === 'ACTIVE' && s.startAt && s.endAt && Date.parse(s.startAt) <= now && Date.parse(s.endAt) > now) ?? null;
}

export const pendingSubscription = (m: Membership) => m.subscriptions.find((s) => s.status === 'PENDING_PAYMENT') ?? null;

/** Libraries (organizations) and their branches a signed-in person can join. */
export interface JoinOptions {
  organizations: { orgId: string; orgName: string; branches: { id: string; name: string; code: string; city: string; partners?: boolean }[] }[];
}
export const loadJoinOptions = () => call<JoinOptions>('me-joinOptions', {});

/** Self sign-up: become a member of a branch, linked to this account. */
export const joinLibrary = ({ partnerCode, ...input }: { orgId: string; branchId: string; fullName: string; dob: string; phone: string; aadhaar: string; partnerCode?: string }) =>
  command<{ memberId: string; code: string }>('me-join', { ...input, address: null, ...(partnerCode ? { partnerCode } : {}) });

/** Adds a child (under 18) with the signed-in member as guardian. */
export const addChild = (m: Membership, input: { fullName: string; dob: string; relationship: string }) =>
  command<{ memberId: string; code: string }>('me-addChild', { orgId: m.orgId, guardianMemberId: m.memberId, ...input });
