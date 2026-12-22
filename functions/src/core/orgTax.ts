import type { DocumentSnapshot } from 'firebase-admin/firestore';

import { orgValues } from './control.js';

/**
 * An organisation's tax registration: the name it is registered under, its PAN and its TAN. Each organisation (head
 * office or a franchise) is one business, so they are the organisation's own, not a legal entity's (D132). They are
 * kept once, in Master Control → Organisation (core/control.ts, section `organisation`, set by its Owners through
 * config-setControl). TDS files under the TAN and PAN (tds/), purchase orders print the PAN (purchasing/pdf.ts). In
 * the core because those live in several modules, and none has to be on to keep them.
 */
export interface OrgTax {
  /** As registered with the Income-tax department (empty: the organisation's name stands in). */
  legalName: string;
  pan: string;
  tan: string;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The organisation's registration as set (each part empty where not set), from its Master Control document. */
export function orgTaxOf(control: DocumentSnapshot | undefined): OrgTax {
  const v = orgValues(control, 'organisation');
  return { legalName: text(v.legalName), pan: text(v.pan), tan: text(v.tan) };
}
