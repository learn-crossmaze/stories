import { StateMachine } from '../core/stateMachine.js';

export const PARTNER_STATUSES = ['ACTIVE', 'LAPSED', 'ENDED'] as const;
export type PartnerTieUpStatus = (typeof PARTNER_STATUSES)[number];

/**
 * A partner tie-up (partners/; docs/PARTNERS.md): a school, company or housing society whose people join on its terms.
 * Active until its renewal date passes unrenewed, when the daily job lapses it; renewed (active or lapsed) with a new
 * renewal date; ended for good.
 */
export const partnerMachine = new StateMachine<PartnerTieUpStatus>({
  name: 'partner',
  title: 'partner tie-up',
  collection: 'orgs/{orgId}/partners',
  summary:
    "A school, company or housing society with its terms for its people (a discount or set prices, and who pays). Members are linked to it " +
    "by its code when they join, or by staff. While it is active, plans sold to its members take its terms; once it lapses or ends, its " +
    "members pay normal prices from their next plan (the plan they have keeps the price it was sold at). Reminders go to those who " +
    "manage it before the renewal date.",
  states: { ACTIVE: 'active', LAPSED: 'lapsed', ENDED: 'ended' },
  initial: ['ACTIVE'],
  transitions: [
    { from: 'ACTIVE', to: 'LAPSED', note: 'Its renewal date passed without a renewal (the daily job).', by: ['system'], action: 'partner.lapse' },
    { from: 'LAPSED', to: 'ACTIVE', note: 'Renewed after it lapsed: its terms apply again to plans sold from now on.', permission: 'partners.manage', action: 'partner.renew' },
    { from: 'ACTIVE', to: 'ENDED', note: 'Ended for good.', permission: 'partners.manage', action: 'partner.end' },
    { from: 'LAPSED', to: 'ENDED', note: 'Ended for good.', permission: 'partners.manage', action: 'partner.end' },
  ],
});
