// Master control → All settings: every settings area of the console, declared once, with what each one sets, so one
// search finds a setting by its name or by what it changes (as LITMUS's Control.tsx finds fields). Who may change
// each area is the permission its page asks for; the page and the server check it again.
import { paths } from '../../paths';
import { normalizeText } from '../../shared/searchWords';
import { ct } from '../../strings/control';
import type { Requirement } from '../nav';

export interface SettingsArea {
  id: keyof typeof ct.areas;
  /** The page holding the settings. */
  to: string;
  /** Who may change them (nav.ts Requirement). */
  requires: Requirement;
  title: string;
  summary: string;
  settings: { name: string; about: string }[];
  /** Lists kept beside daily work (Collection): being allowed these alone doesn't add All settings to the menu. */
  daily?: boolean;
}

const area = (id: keyof typeof ct.areas, to: string, requires: Requirement, daily = false): SettingsArea => {
  const words = ct.areas[id];
  return { id, to, requires, title: words.title, summary: words.summary, settings: words.settings.map(([name, about]) => ({ name, about })), daily };
};

/** In the order of the menu: Master control's pages, then the settings kept beside their features. */
export const SETTINGS_AREAS: SettingsArea[] = [
  area('branding', paths.adminBranding, 'config.manage'),
  area('library', paths.adminLibraryRules, 'config.manage'),
  area('targets', paths.adminTargets, 'targets.manage'),
  area('roles', paths.adminRoles, 'roles.manage'),
  area('jobs', paths.adminHrSettings, 'hr.config'),
  area('schedule', paths.adminSettingsSchedule, 'hr.config'),
  area('leave', paths.adminSettingsLeave, 'hr.config'),
  area('leavePolicies', paths.adminSettingsLeavePolicies, 'hr.config'),
  area('lines', paths.adminSettingsLines, 'hr.config'),
  area('documents', paths.adminSettingsDocuments, 'hr.config'),
  area('letters', paths.adminSettingsLetters, 'hr.config'),
  area('payroll', paths.adminSettingsPayroll, 'salary.edit'),
  area('notifications', paths.adminNotifications, 'config.manage'),
  area('whatsapp', paths.adminSettingsWhatsApp, 'messaging.manage'),
  area('delivery', paths.adminSettingsDelivery, 'delivery.configure'),
  area('memberLetters', paths.adminSettingsMemberLetters, 'memberLetters.manage'),
  area('enquiries', paths.adminSettingsEnquiries, 'config.manage'),
  area('expenses', paths.adminSettingsExpenses, 'config.manage'),
  area('cash', paths.adminSettingsCash, 'config.manage'),
  area('purchasing', paths.adminSettingsPurchasing, 'config.manage'),
  area('invoices', paths.adminSettingsInvoices, 'invoices.configure'),
  area('discounts', paths.adminDiscounts, 'discounts.manage'),
  area('connections', paths.adminWebsiteConnections, 'website.manage'),
  area('branches', paths.adminBranches, 'branches.manage'),
  area('departments', paths.adminDepartments, 'departments.manage'),
  area('plans', paths.adminPlans, 'plans.manage'),
  area('catalogue', paths.adminBooks, 'books.edit', true),
  area('inventory', paths.adminInventory, 'copies.manage', true),
  // Kept on the Missing details page beside the list it changes (its "Choose what members need" button).
  area('missingDetails', paths.adminMissingDetails, 'config.manage', true),
  area('website', paths.adminWebsiteSettings, 'website.manage'),
  area('email', paths.adminEmail, 'superAdmin'),
  area('maps', paths.adminMaps, 'superAdmin'),
  area('facebookLeads', paths.adminFacebookLeads, 'superAdmin'),
  area('versions', paths.adminVersions, 'superAdmin'),
  area('speed', paths.adminSpeed, 'superAdmin'),
  area('leftovers', paths.adminLeftoverFiles, 'superAdmin'),
];

/** The pages behind All settings in the menu: it shows while one of them is allowed and its module is in use. */
export const SETTINGS_PAGES = SETTINGS_AREAS.filter((a) => !a.daily).map(({ to, requires }) => ({ to, requires }));

/**
 * Everyone who may change at least one area sees All settings (Super Admins hold every permission), except someone
 * whose only settings are the catalogue's lists and shelves: those are part of their daily Collection pages.
 */
export const SETTINGS_REQUIRES = [
  ...new Set(SETTINGS_AREAS.filter((a) => !a.daily).flatMap((a) => (a.requires === 'superAdmin' || a.requires === null ? [] : Array.isArray(a.requires) ? a.requires : [a.requires]))),
];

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
