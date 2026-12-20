import type { RouteLimit } from '../core/limits.js';
import type { Actor } from '../core/rbac.js';

/**
 * Whether the caller signed in with an email address they have verified: self sign-up (me-join) refuses anyone else
 * before it looks at anything (EMAIL_NOT_VERIFIED).
 */
export function hasVerifiedEmail<A extends Pick<Actor, 'email' | 'emailVerified'>>(actor: A): actor is A & { readonly email: string } {
  return !!actor.email && actor.emailVerified;
}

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
   * the library-wide cap keeps many new accounts from asking that of number after number. It counts only callers with
   * a verified email, the only ones who can get that far: accounts cost nothing to make, inboxes do, and a cap that
   * throwaway accounts could fill would close sign-up at the library for everyone without protecting a number.
   */
  join: { perUser: 10, perOrg: 300, orgCounts: hasVerifiedEmail },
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
  /** Address search in the delivery form (delivery/maps.ts): each try is a call to Google, which bills it. */
  searchAddress: { perUser: 120 },
  placeAddress: { perUser: 40 },
  /** The handover code of the member's visit on its way (delivery/handover.ts). */
  handoverCode: { perUser: 60 },
  /** The member's letters and certificates, and each one's PDF (memberLetters/). */
  letters: { perUser: 120 },
  letterPdf: { perUser: 60 },
  /** The member area asks once each time the home page opens (feedback/member.ts). */
  feedback: { perUser: 120 },
  /** One answer per form and member; the rest are refused (ALREADY_ANSWERED), so a few tries an hour is plenty. */
  feedbackAnswer: { perUser: 20 },
  /** The member area asks each time the refer-a-friend card opens (enquiries/referrals.ts); the first call makes the code. */
  referral: { perUser: 60 },
  /** A receipt, tax invoice or credit note as a PDF (members/me.ts `me-receipt`, `me-invoice`): each call draws one. */
  paper: { perUser: 60 },
  /** The member's published albums, and each one opened (albums/member.ts): opening one gives a pass to its photos. */
  albums: { perUser: 120 },
  album: { perUser: 120 },
  /** Yes or no to photos (albums/member.ts); a few changes an hour is plenty. */
  photoConsent: { perUser: 20 },
  /** What the branch's shop sells, and the member's orders (shop/member.ts). */
  shopItems: { perUser: 120 },
  shopOrders: { perUser: 120 },
  /** Placing or cancelling an order. */
  shopOrder: { perUser: 20 },
  shopCancel: { perUser: 20 },
  /** Each call opens (or reuses) a payment page at Razorpay and holds the order's items. */
  shopPay: { perUser: 20 },
  /** Each call asks Razorpay; the member area also calls it each time the member comes back from paying. */
  shopCheck: { perUser: 60 },
} as const satisfies Record<string, RouteLimit>;

/**
 * Open children one account may have in the member area (`me-addChild`), across every library it belongs to (one own
 * membership each), however they were added; staff can register more at the branch.
 */
export const MAX_CHILDREN_PER_ACCOUNT = 8;
