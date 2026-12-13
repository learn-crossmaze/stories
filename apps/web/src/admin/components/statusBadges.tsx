import { type CopyStatus, label } from '../../data/common';
import { makeStatusBadge } from '../../shared/ui';
import { ht } from '../../strings/hr';

// Status chips used across pages, kept here so that a page showing one doesn't load the page that defines it
// (the desk would otherwise pull in all of Inventory). Text, never colour alone.

export const CopyStatusBadge = makeStatusBadge<CopyStatus>(
  { AVAILABLE: 'ok', RESERVED: 'info', ISSUED: 'info', IN_TRANSIT: 'info', UNDER_INSPECTION: 'warn', DAMAGED: 'warn', LOST: 'danger', RETIRED: 'muted' },
  label,
);

export const EmployeeStatusBadge = makeStatusBadge<string>(
  { DRAFT: 'muted', ONBOARDING: 'info', ACTIVE: 'ok', NOTICE_PERIOD: 'warn', OFFBOARDING: 'warn', OFFBOARDED: 'muted' },
  ht.status,
);
