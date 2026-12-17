import type { RouteLimit } from '../core/limits.js';

/**
 * Hourly limits on member self-service (docs/API.md, "Limits"). Sign-up is open, so anyone with an account can call
 * these: the limits bound what one account (and, for sign-up, one library) can do in an hour. Each is well above what
 * a person uses: the member area reloads `me-overview` after each change, and a family's sign-up is a few tries.
 */
export const ME_LIMITS = {
  overview: { perUser: 240 },
  joinOptions: { perUser: 60 },
  /**
   * Sign-up answers whether a mobile or Aadhaar number is already registered (DUPLICATE_PHONE / DUPLICATE_AADHAAR):
   * the library-wide cap keeps many new accounts from asking that of number after number.
   */
  join: { perUser: 10, perOrg: 300 },
  addChild: { perUser: 10 },
  subscribe: { perUser: 30 },
  upgradeQuote: { perUser: 30 },
  upgrade: { perUser: 30 },
  cancelPending: { perUser: 30 },
  /** Each call opens (or reuses) a payment page at Razorpay. */
  pay: { perUser: 20 },
  /** Each call asks Razorpay; the member area also calls it by itself each time the member comes back from paying. */
  checkPayment: { perUser: 60 },
  reserve: { perUser: 30 },
  cancelReservation: { perUser: 30 },
  requestDelivery: { perUser: 20 },
  cancelDelivery: { perUser: 20 },
} as const satisfies Record<string, RouteLimit>;

/** Children a member may add in the member area (`me-addChild`); staff can register more at the branch. */
export const MAX_CHILDREN_PER_MEMBER = 8;
