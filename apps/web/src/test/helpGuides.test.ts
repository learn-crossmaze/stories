import { describe, expect, it } from 'vitest';

import { consolePatterns } from '../admin/AdminApp';
import { RELEASES } from '../admin/changelog';
import { releasesFor } from '../admin/help/HelpPage';
import { guideForPath, guidesFor, guidesForRole, isFor, searchGuides } from '../admin/help/match';
import { NAV, navItemFor, visibleNav } from '../admin/nav';
import type { StoriesClaims } from '../auth/claims';
import { HELP_INDEX } from '../generated/help';
import { MODULES, type ModuleKey } from '../generated/modules';
import { ROLES, type Role } from '../generated/rbac';
import { deckOf, progressOf, STEPS_PER_SLIDE } from '../help/decks';
import { GUIDES } from '../help/guides';
import { checkGuides, helpEntries } from '../help/indexFile';
import { EVERYONE, type Guide } from '../help/kit';
import { paths } from '../paths';

// The Help guides (docs/HELP.md): well made, the help index written from them, every page of the menu with a guide,
// each guide written for roles that can open its pages; their slide decks; and how a page, a person and a search
// find their guides.

const files = Object.keys(import.meta.glob('../help/guides/*.ts'))
  .map((f) => f.replace(/^.*\//, '').replace(/\.ts$/, ''))
  .filter((f) => f !== 'index');
const byKey = (key: string) => GUIDES.find((g) => g.key === key)!;
const entry = (key: string) => HELP_INDEX.find((e) => e.key === key)!;
const claimsOf = (role: Role): StoriesClaims => (role === 'SUPER_ADMIN' ? { v: 1, sa: true, o: {} } : { v: 1, sa: false, o: { corp: { r: [ROLES[role].code], b: ['*'] } } });

describe('the guides', () => {
  it('are well made: keys, words, steps and flow charts that start, end and point at their own boxes', () => {
    expect(checkGuides(GUIDES, files)).toEqual([]);
    expect(GUIDES.length).toBeGreaterThanOrEqual(19);
  });

  it('cover every area the console has', () => {
    const want = [
      'desk',
      'members',
      'plans-payments',
      'reservations',
      'transfers',
      'deliveries',
      'catalogue',
      'inventory',
      'website',
      'whatsapp',
      'employees',
      'attendance',
      'leave',
      'payroll',
      'hr-documents',
      'master-control',
      'activity-log',
      'exports-files',
      'dashboard',
      'reports',
      'daily-summary',
      'help',
      'training',
    ];
    expect(GUIDES.map((g) => g.key)).toEqual(expect.arrayContaining(want));
  });

  it('are what the help index says (npm run gen:help writes it; CI checks it is written)', () => {
    expect(
      helpEntries(
        GUIDES,
        HELP_INDEX.flatMap((e) => e.captured),
      ),
    ).toEqual(HELP_INDEX);
  });

  it('give every page of the menu a guide', () => {
    const without = NAV.filter((i) => !guideForPath(i.to)).map((i) => i.to);
    expect(without).toEqual([]);
  });

  it('name only pages the console has', () => {
    const pages = new Set(consolePatterns());
    for (const g of GUIDES) for (const r of g.routes) expect(pages.has(r), `${g.key}: ${r}`).toBe(true);
    for (const g of GUIDES) for (const s of g.shots ?? []) expect(pages.has(s.route), `${g.key}: ${s.file}`).toBe(true);
  });

  it('are written for roles that can open at least one of their pages', () => {
    for (const g of GUIDES) {
      if (!g.routes.length) continue;
      for (const role of g.roles) {
        const open = visibleNav(claimsOf(role), 'corp').map((i) => i.to);
        const reach = g.routes.some((r) => r === paths.admin || open.includes(r) || open.some((o) => r.startsWith(`${o}/`)));
        expect(reach, `${g.key} for ${role}`).toBe(true);
      }
    }
  });

  it('belong to the module of their pages', () => {
    for (const g of GUIDES) {
      const modules = g.routes.map((r) => navItemFor(r)?.module);
      // A module's guide covers its pages only (the daily summary has no page of its own, so it names none).
      if (g.module)
        expect(
          modules.every((m) => m === g.module),
          g.key,
        ).toBe(true);
      // A guide shown whatever is switched off covers no page a switch can hide: that page needs a guide of its module.
      else expect(modules.filter(Boolean), g.key).toEqual([]);
    }
  });
});

describe('the slide decks', () => {
  const desk = byKey('desk');

  it('are built from the guide: an opening slide, its steps a few at a time, each flow chart and its tips', () => {
    const deck = deckOf(desk);
    expect(deck.slides[0]).toMatchObject({ id: 'intro', kind: 'intro', title: desk.title, lines: [desk.summary], where: desk.where, roles: desk.roles });
    const steps = deck.slides.filter((s) => s.kind === 'steps');
    expect(steps.every((s) => s.lines.length <= STEPS_PER_SLIDE)).toBe(true);
    expect(steps.flatMap((s) => s.lines)).toEqual(desk.tasks.flatMap((t) => t.steps));
    expect(deck.slides.filter((s) => s.kind === 'flow').map((s) => s.title)).toEqual(desk.flows.map((f) => f.title));
    expect(deck.slides.filter((s) => s.kind === 'tips').flatMap((s) => s.lines)).toEqual(desk.tips);
    // A task over several slides numbers on from where it left off.
    const long = desk.tasks.find((t) => t.steps.length > STEPS_PER_SLIDE);
    if (long) expect(steps.find((s) => s.title.startsWith(long.title) && s.firstStep === STEPS_PER_SLIDE + 1)).toBeTruthy();
  });

  it('give every slide of every deck its own id, the same each time it is built', () => {
    for (const g of GUIDES) {
      const ids = deckOf(g).slides.map((s) => s.id);
      expect(new Set(ids).size, g.key).toBe(ids.length);
      expect(deckOf(g)).toEqual(deckOf(g));
    }
  });

  it('count a slide whose words changed since it was seen as not seen, and leave the others seen', () => {
    const before = deckOf(desk);
    const seen = Object.fromEntries(before.slides.map((s) => [s.id, s.hash]));
    const marks = (g: Guide) => deckOf(g).slides.map((s) => [s.id, s.hash] as const);
    expect(progressOf(marks(desk), seen)).toEqual({ total: before.slides.length, done: before.slides.length, changed: 0, percent: 100 });

    const changed: Guide = { ...desk, tips: [`${desk.tips[0]} And one more thing.`, ...desk.tips.slice(1)] };
    const after = deckOf(changed);
    expect(after.version).not.toBe(before.version);
    const moved = after.slides.filter((s, i) => s.hash !== before.slides[i].hash).map((s) => s.id);
    expect(moved).toEqual(['tips:1']);
    const p = progressOf(marks(changed), seen);
    expect(p).toMatchObject({ total: after.slides.length, done: after.slides.length - 1, changed: 1 });
    expect(p.percent).toBeLessThan(100);

    // The opening slide says who the guide is for: another role changes it too.
    const widened = deckOf({ ...desk, roles: [...desk.roles, 'EMPLOYEE'] });
    expect(widened.slides.filter((s, i) => s.hash !== before.slides[i].hash).map((s) => s.id)).toEqual(['intro']);

    // A new task is a new slide, not seen yet and not "changed".
    const grown: Guide = { ...desk, tasks: [...desk.tasks, { title: 'Something new', steps: ['Do the new thing.'] }] };
    expect(progressOf(marks(grown), seen)).toMatchObject({ done: before.slides.length, changed: 0, total: before.slides.length + 1 });
    expect(progressOf(marks(desk), undefined)).toMatchObject({ done: 0, changed: 0, percent: 0 });
  });
});

describe('finding guides', () => {
  it('opens the guide for the page on screen, and the pages under it', () => {
    expect(guideForPath(paths.adminDesk)?.key).toBe('desk');
    expect(guideForPath(paths.adminMember('m1'))?.key).toBe('members');
    expect(guideForPath(paths.adminBook('b1'))?.key).toBe('catalogue');
    expect(guideForPath(paths.adminMyLeave)?.key).toBe('my-employment');
    expect(guideForPath(paths.adminLeave)?.key).toBe('leave');
    expect(guideForPath(paths.adminSettingsLeave)?.key).toBe('leave');
    expect(guideForPath(paths.adminModules)?.key).toBe('master-control');
    expect(guideForPath(paths.adminAudit)?.key).toBe('activity-log');
    // The Dashboard's address starts every Admin page's: it is its guide's only on the Dashboard itself.
    expect(guideForPath(paths.admin)?.key).toBe('dashboard');
    expect(guideForPath('/admin/nowhere')).toBeUndefined();
    expect(guideForPath(paths.adminBranchReport)?.key).toBe('reports');
    expect(guideForPath(paths.adminHelp)?.key).toBe('help');
    expect(guideForPath(paths.adminTraining)?.key).toBe('training');
  });

  it('gives each person the guides for their roles, or for the pages a role of their own opens', () => {
    const keys = (p: Parameters<typeof guidesFor>[0]) => guidesFor(p).map((e) => e.key);
    const librarian = keys({ roles: ['LIBRARIAN'], perms: new Set() });
    expect(librarian).toEqual(expect.arrayContaining(['desk', 'reservations', 'members', 'my-employment']));
    expect(librarian).not.toContain('payroll');
    const hr = keys({ roles: ['HR_ADMIN'], perms: new Set() });
    expect(hr).toEqual(expect.arrayContaining(['employees', 'attendance', 'leave', 'payroll', 'hr-documents']));
    expect(hr).not.toContain('desk');
    // A role of the organization's own names no ready-made role: the pages its menu shows decide.
    const shelver = keys({ roles: [], perms: new Set<string>(['books.view', 'copies.manage']) });
    expect(shelver).toEqual(expect.arrayContaining(['catalogue', 'inventory']));
    expect(shelver).not.toContain('payroll');
    // Whatever their roles, everyone on staff gets the guides for the pages every menu has and those for everyone.
    // 2026-12-18: and Reporting lines and resignations (anyone may resign) and Hiring (anyone may interview), and
    // Policy circulars (everyone acknowledges them, D67).
    // 2026-12-20: and the password vault, in every menu: anyone at a branch can be named on an entry.
    const forAll = ['dashboard', 'daily-summary', 'my-employment', 'exports-files', 'help', 'training', 'resignations', 'hiring', 'circulars', 'vault'];
    for (const g of forAll) expect(entry(g).roles, g).toEqual(EVERYONE);
    expect(shelver).toEqual(expect.arrayContaining(forAll));
    const nothing = keys({ roles: [], perms: new Set() });
    expect([...nothing].sort()).toEqual([...forAll].sort());
    expect(keys({ roles: [], perms: new Set(), sa: true })).toHaveLength(HELP_INDEX.length);
    expect(isFor(entry('desk'), { roles: ['EMPLOYEE'], perms: new Set() })).toBe(false);
  });

  it('leaves out a guide whose module is not in use', () => {
    const off = (key: string) => (key === 'payroll' ? 'OFF' : 'ON') as 'ON' | 'OFF';
    expect(guidesFor({ roles: ['HR_ADMIN'], perms: new Set() }, off).map((e) => e.key)).not.toContain('payroll');
    expect(guidesForRole('HR_ADMIN', off).map((e) => e.key)).not.toContain('payroll');
    expect(guidesForRole('HR_ADMIN').map((e) => e.key)).toContain('payroll');
    // New modules start Off on the live project: the reports and the daily summary stay out of Help and the
    // Training hub until they are switched on, while the Dashboard's own guide is always there.
    const live = (key: ModuleKey) => ('isNew' in MODULES[key] ? 'OFF' : 'ON');
    const owner = guidesFor({ roles: ['BRANCH_OWNER'], perms: new Set() }, live).map((e) => e.key);
    expect(owner).toContain('dashboard');
    expect(owner).not.toContain('reports');
    expect(owner).not.toContain('daily-summary');
  });

  it('finds a guide by every word typed, in any order, in its headings or (given) anything it says', () => {
    expect(searchGuides(HELP_INDEX, '').length).toBe(HELP_INDEX.length);
    expect(searchGuides(HELP_INDEX, 'PAYSLIP').map((e) => e.key)).toEqual(expect.arrayContaining(['payroll']));
    expect(searchGuides(HELP_INDEX, 'zzzz nothing')).toEqual([]);
    const text = (key: string) => (key === 'leave' ? 'a word only the steps say: carry-forward' : '');
    expect(searchGuides(HELP_INDEX, 'carry-forward', text).map((e) => e.key)).toEqual(['leave']);
    expect(searchGuides(HELP_INDEX, 'refund').map((e) => e.key)).toContain('plans-payments');
  });
});

describe('what is new', () => {
  it('lists the releases for a role and for everyone on staff, never those only for members', () => {
    const forLib = releasesFor(['LIBRARIAN']);
    expect(forLib.every((r) => r.for.includes('LIBRARIAN') || r.for.includes('ALL_STAFF'))).toBe(true);
    expect(forLib.length).toBeGreaterThan(0);
    const all = releasesFor('ALL');
    expect(all.some((r) => r.for.length === 1 && r.for[0] === 'MEMBERS')).toBe(false);
    expect(all.length).toBe(RELEASES.filter((r) => r.for.some((a) => a !== 'MEMBERS')).length);
    // Someone with only roles of the organization's own sees what is for everyone.
    expect(releasesFor([]).every((r) => r.for.includes('ALL_STAFF'))).toBe(true);
  });
});
