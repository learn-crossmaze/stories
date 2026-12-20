// Online payments for something other than a membership plan (docs/SHOP.md §3): a module that takes payments through
// a branch's Razorpay account registers here what applies a payment of its kind, and billing's webhook (billing/
// online.ts), which checks the signature, hands it a paid payment link whose notes name that kind. In the core so
// billing never imports the module (D27): the module depends on billing, not the other way round.

/** A captured payment on a payment link. */
export interface GatewayPaid {
  paymentId: string;
  amountMinor: number;
  method: string | null;
}

/** What applying it did: `reason` says why nothing was (already paid, unknown, the link of another branch). */
export interface GatewayApplied {
  applied: boolean;
  reason?: string;
}

/** Applies a paid link of the module's kind; `notes` are the link's own, `branchId` the branch whose secret verified it. */
export type GatewayApplier = (orgId: string, branchId: string, linkId: string, notes: Record<string, string>, paid: GatewayPaid) => Promise<GatewayApplied>;

const appliers = new Map<string, GatewayApplier>();

/** Registers what applies payments whose link notes say `kind` (called when the module loads). */
export function registerGatewayKind(kind: string, apply: GatewayApplier) {
  appliers.set(kind, apply);
}

/** What applies a payment of this kind (undefined: no module of that kind is loaded). */
export const gatewayApplier = (kind: string): GatewayApplier | undefined => appliers.get(kind);
