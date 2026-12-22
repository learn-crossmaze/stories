// Master control → Branding: the organization's logo, colour and short name (docs/DECISIONS.md D30).
// Server: functions/src/organization/branding.ts. The organization document carries them (data/org.ts `Org.branding`).
import { command } from './api';

/** The short name ('' for none) and brand colour ('#rrggbb', or null for StoryMaze's own). */
export const setBranding = (orgId: string, input: { shortName: string; color: string | null }) => command<{ shortName: string | null; color: string | null }>('orgs-setBranding', { orgId, ...input });

/** Sets the logo (base64 PNG or JPEG, already shrunk: shared/image.ts `logoForUpload`) or removes it (null). */
export const setLogo = (orgId: string, image: string | null) => command<{ logoUrl: string | null }>('orgs-setLogo', { orgId, image });

/** The organization's tax registration: its registered name, PAN and TAN ('' leaves one empty). */
export const setOrgTax = (orgId: string, input: { legalName: string; pan: string; tan: string }) =>
  command<{ tax: { legalName: string; pan: string; tan: string } }>('orgs-setTax', { orgId, ...input });
