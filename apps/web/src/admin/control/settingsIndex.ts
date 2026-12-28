// Master Control (D95, as LITMUS's Control.tsx): every settings section of the console, declared once, in its group,
// with what each one sets, so one search finds a setting by its name or by what it changes. A section is one of
// three kinds: Master Control's own fields (`fields`: rows with where each value comes from and one Save bar), a page
// shown inside Master Control as a panel (`panel`: a whole tool such as WhatsApp or Roles), or settings kept on a page
// of their own (`link`: Master data's lists, Branches, the website's settings). Who may change a section is the
// permission its page asks for; the page and the server check it again.
import { paths } from '../../paths';
import { normalizeText } from '../../shared/searchWords';
import { ct } from '../../strings/control';
import { mcx } from '../../strings/masterControl';
import type { ModuleKey } from '../../generated/modules';
import type { ControlSection } from '../../data/control';
import type { Requirement } from '../nav';

export type SectionKind = 'fields' | 'panel' | 'link';
export type SettingsGroup = keyof typeof mcx.groups;
type AreaId = keyof typeof ct.areas | ControlSection;

export interface SettingsArea {
  id: AreaId;
  group: SettingsGroup;
  kind: SectionKind;
  /** The section's address (a panel's or Master Control's own), or the page holding the settings (`link`). */
  to: string;
  /** Who may change them (nav.ts Requirement). */
  requires: Requirement;
  /** The module the section belongs to: switched off where the person works, the section isn't listed. */
  module?: ModuleKey;
  /** A branch can keep values of its own here (listed when Master Control is set to a branch). */
  branchValues?: boolean;
  title: string;
  summary: string;
  settings: { name: string; about: string }[];
}

interface Options {
  module?: ModuleKey;
  branchValues?: boolean;
  /** Who may change one of Master Control's own sections (default config.manage; functions/src/core/control.ts). */
  requires?: Requirement;
}

const area = (id: keyof typeof ct.areas, group: SettingsGroup, kind: 'panel' | 'link', to: string, requires: Requirement, o: Options = {}): SettingsArea => {
  const words = ct.areas[id];
  return { id, group, kind, to, requires, ...o, title: words.title, summary: words.summary, settings: words.settings.map(([name, about]) => ({ name, about })) };
};

/** One of Master Control's own sections (data/control.ts, functions/src/core/control.ts). */
const own = (id: ControlSection, group: SettingsGroup, to: string, o: Options = {}): SettingsArea => {
  const words = mcx.sections[id];
  return {
    id,
    group,
    kind: 'fields',
    to,
    ...o,
    requires: o.requires ?? 'config.manage',
    title: words.title,
    summary: words.summary,
    settings: Object.values(words.fields as Record<string, string[]>).map(([name, about]) => ({ name, about: about ?? '' })),
  };
};

/** In the order of Master Control's list: groups as LITMUS's, for a library. */
export const SETTINGS_AREAS: SettingsArea[] = [
  // General
  own('organisation', 'general', paths.adminSettingsOrganisation),
  area('branding', 'general', 'panel', paths.adminBranding, 'config.manage'),
  // Owners see the switches; only a Super Admin changes them (the page and functions/src/organization/modules.ts).
  area('modules', 'general', 'panel', paths.adminModules, 'config.manage'),
  area('targets', 'general', 'panel', paths.adminTargets, 'targets.manage', { module: 'insights', branchValues: true }),
  own('externalApps', 'general', paths.adminSettingsApps, { branchValues: true }),
  area('branches', 'general', 'link', paths.adminBranches, 'branches.manage'),
  // Members
  area('enquiries', 'members', 'panel', paths.adminSettingsEnquiries, 'config.manage', { module: 'enquiries' }),
  own('enquiryLists', 'members', paths.adminSettingsEnquiryLists, { module: 'enquiries' }),
  area('memberLetters', 'members', 'panel', paths.adminSettingsMemberLetters, 'memberLetters.manage', { module: 'memberLetters' }),
  // Kept on the Missing details page beside the list it changes (its "Choose what members need" button).
  area('missingDetails', 'members', 'link', paths.adminMissingDetails, 'config.manage'),
  area('plans', 'members', 'link', paths.adminPlans, 'plans.manage'),
  area('discounts', 'members', 'link', paths.adminDiscounts, 'discounts.manage', { module: 'discounts' }),
  area('website', 'members', 'link', paths.adminWebsiteSettings, 'website.manage', { module: 'website' }),
  // Library
  area('library', 'library', 'panel', paths.adminLibraryRules, 'config.manage', { branchValues: true }),
  area('delivery', 'library', 'panel', paths.adminSettingsDelivery, 'delivery.configure', { module: 'deliveries', branchValues: true }),
  area('catalogue', 'library', 'link', paths.adminCatalogueLists, 'books.edit'),
  area('inventory', 'library', 'link', paths.adminShelves, 'copies.manage'),
  // Staff
  area('jobs', 'staff', 'link', paths.adminHrSettings, 'hr.config', { module: 'people' }),
  area('departments', 'staff', 'link', paths.adminDepartments, 'departments.manage'),
  area('lines', 'staff', 'panel', paths.adminSettingsLines, 'hr.config', { module: 'people' }),
  area('documents', 'staff', 'panel', paths.adminSettingsDocuments, 'hr.config', { module: 'hrDocuments' }),
  area('letters', 'staff', 'panel', paths.adminSettingsLetters, 'hr.config', { module: 'hrDocuments' }),
  // 2026-12-24 (D144, D146): the ID, bank and pay details collected, each branch's joining documents, how long a joining
  // link works and the kinds of deduction at exit. HR's, as the other HR settings are.
  own('staff', 'staff', paths.adminSettingsStaff, { module: 'people', branchValues: true, requires: 'hr.config' }),
  // Staff time and pay
  area('schedule', 'staffTime', 'panel', paths.adminSettingsSchedule, 'hr.config', { module: 'attendance', branchValues: true }),
  area('leave', 'staffTime', 'panel', paths.adminSettingsLeave, 'hr.config', { module: 'leave' }),
  area('leavePolicies', 'staffTime', 'panel', paths.adminSettingsLeavePolicies, 'hr.config', { module: 'leave' }),
  area('payroll', 'staffTime', 'panel', paths.adminSettingsPayroll, 'salary.edit', { module: 'payroll' }),
  // Operations
  own('incidents', 'operations', paths.adminSettingsIncidents, { module: 'incidents' }),
  own('printKit', 'operations', paths.adminSettingsPrintKit, { module: 'printkit' }),
  own('facility', 'operations', paths.adminSettingsFacility, { module: 'upkeep', branchValues: true }),
  // Finance
  area('purchasing', 'finance', 'panel', paths.adminSettingsPurchasing, 'config.manage', { module: 'purchasing' }),
  own('gstRates', 'finance', paths.adminSettingsGstRates),
  area('expenses', 'finance', 'panel', paths.adminSettingsExpenses, 'config.manage', { module: 'expenses' }),
  // The company's bank accounts bills are paid from (Purchases & payments; both its modules use them, D111).
  area('bankAccounts', 'finance', 'panel', paths.adminSettingsBankAccounts, 'config.manage'),
  area('cash', 'finance', 'panel', paths.adminSettingsCash, 'config.manage', { module: 'cashbook' }),
  // The deductor and the sections offered on payments (docs/TDS.md §2); also the Settings tab of the TDS page.
  area('tds', 'finance', 'panel', paths.adminSettingsTds, 'tds.manage', { module: 'tds' }),
  area('invoices', 'finance', 'panel', paths.adminSettingsInvoices, 'invoices.configure', { module: 'invoices' }),
  // Emails and messages
  area('notifications', 'messages', 'panel', paths.adminNotifications, 'config.manage', { branchValues: true }),
  area('whatsapp', 'messages', 'panel', paths.adminSettingsWhatsApp, 'messaging.manage', { module: 'whatsapp' }),
  // The one sender of every organisation's email and its ZeptoMail key (docs/EMAIL.md).
  area('email', 'messages', 'panel', paths.adminEmail, 'superAdmin'),
  // APIs and integrations
  area('connections', 'apis', 'panel', paths.adminWebsiteConnections, 'website.manage', { module: 'website' }),
  // The platform's one Google Maps key for address search, fees by distance and route order (docs/DELIVERY.md §8).
  area('maps', 'apis', 'panel', paths.adminMaps, 'superAdmin'),
  // The Facebook page whose lead ads come in as enquiries, and its sealed keys (docs/ENQUIRIES.md §7).
  area('facebookLeads', 'apis', 'panel', paths.adminFacebookLeads, 'superAdmin', { module: 'enquiries' }),
  // Access and security
  // 2026-12-22: Roles is a page of the Organisation menu (D96); found here still, it opens there.
  area('roles', 'access', 'link', paths.adminRoles, 'roles.manage'),
  own('security', 'access', paths.adminSettingsSecurity),
  // Platform (Super Admins): its own pages in the menu.
  area('versions', 'platform', 'link', paths.adminVersions, 'superAdmin'),
  area('speed', 'platform', 'link', paths.adminSpeed, 'superAdmin'),
  area('leftovers', 'platform', 'link', paths.adminLeftoverFiles, 'superAdmin'),
];

/** The sections shown inside Master Control (its own fields and the panels): the tabs of its menu entry. */
export const CONTROL_SECTIONS = SETTINGS_AREAS.filter((a) => a.kind !== 'link');

export const areaAt = (to: string) => SETTINGS_AREAS.find((a) => a.to === to);

export interface SettingsMatch {
  area: SettingsArea;
  /** The settings that matched; all of them when the area's own name or summary did, or nothing was typed. */
  settings: SettingsArea['settings'];
}

/**
 * The areas and settings a search finds: every word typed must appear (accents and case aside) in the setting's
 * name or description, or in its area's title or summary.
 */
export function searchSettings(areas: SettingsArea[], q: string): SettingsMatch[] {
  const words = normalizeText(q).split(' ').filter(Boolean);
  if (!words.length) return areas.map((a) => ({ area: a, settings: a.settings }));
  const has = (text: string) => {
    const t = normalizeText(text);
    return words.every((w) => t.includes(w));
  };
  return areas.flatMap((a) => {
    const head = `${a.title} ${a.summary}`;
    const settings = a.settings.filter((s) => has(`${head} ${s.name} ${s.about}`));
    if (!settings.length) return [];
    return [{ area: a, settings: has(head) ? a.settings : settings }];
  });
}
