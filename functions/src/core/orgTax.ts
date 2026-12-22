import type { DocumentSnapshot } from 'firebase-admin/firestore';

/**
 * An organization's tax registration (`orgs/{o}.tax`, Master control → Branding, set by its Owners): the name it is
 * registered under, its PAN and its TAN. Each organization (head office or a franchise) is one business, so they are
 * the organization's own, not a legal entity's (D132). TDS files under the TAN and PAN (tds/), purchase orders print
 * the PAN (purchasing/pdf.ts). In the core because those live in several modules, and none has to be on to keep them.
 */
export interface OrgTax {
  /** As registered with the Income-tax department (empty: the organization's name stands in). */
  legalName: string;
  pan: string;
  tan: string;
}

/** A PAN: five letters, four digits, a letter. */
export const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;
/** A TAN: four letters, five digits, a letter. */
export const TAN_RE = /^[A-Z]{4}\d{5}[A-Z]$/;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The organization's registration as stored (each part empty where not set). */
export function orgTaxOf(org: DocumentSnapshot | undefined): OrgTax {
  const t = org?.exists ? (org.get('tax') as Partial<OrgTax> | undefined) : undefined;
  return { legalName: text(t?.legalName), pan: text(t?.pan), tan: text(t?.tan) };
}
