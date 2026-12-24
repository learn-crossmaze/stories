import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  asTried,
  configOf,
  inModule,
  MODULE_KEYS,
  MODULES,
  moduleOfRoute,
  moduleOffError,
  namesRecord,
  onSomewhere,
  placesNamed,
  refusalAt,
  sameEverywhere,
  standardOf,
  standardState,
  stateAt,
} from '../../src/core/modules.js';
import { everyAction } from '../../src/routes.js';

const API_ROUTES = await everyAction();
import { renderWebModules, WEB_MODULES_FILE } from '../../src/tools/moduleList.js';

describe('the module list', () => {
  it('names each module and says what it covers, in plain sentences', () => {
    for (const [key, m] of Object.entries(MODULES)) {
      expect(key, key).toMatch(/^[a-z][A-Za-z]+$/);
      expect(m.label, key).toMatch(/^[A-Z]/);
      expect(m.about, key).toMatch(/^[A-Z].*\.$/);
    }
  });

  it('every module StoryMaze had before the switches is On while nothing is stored, so nothing changes for existing organizations', () => {
    const before = MODULE_KEYS.filter((k) => !(MODULES[k] as { isNew?: true }).isNew && k !== 'training');
    expect(before).toEqual(['desk', 'reservations', 'transfers', 'deliveries', 'onlinePayments', 'whatsapp', 'website', 'people', 'attendance', 'leave', 'payroll', 'hrDocuments']);
    for (const key of before) {
      expect(standardState(key, true), key).toBe('ON');
      expect(standardState(key, false), key).toBe('ON');
    }
  });

  it('email came later: Off in production until a Super Admin switches it on, so nothing is emailed unasked', () => {
    // With the modules that came after it too (below), each Off on the live project until switched on.
    // 2026-12-18: Enquiries joined the list (Off on the live project until a Super Admin switches it on).
    // 2026-12-18: so did Birthdays and Records missing details (docs/DECISIONS.md D45), and the cash book and bills and
    // expenses.
    // 2026-12-19: and Check-in kiosks (docs/DECISIONS.md D57), purchasing, GST invoices and member discounts.
    // 2026-12-19: and Hiring (docs/DECISIONS.md D66).
    // 2026-12-19: and upkeep tasks, branch checklists, policy circulars and the asset register (docs/DECISIONS.md D67).
    // 2026-12-19: and Import from an old system (docs/DECISIONS.md D70).
    // 2026-12-19: and Delivery maps, Partner tie-ups and Member letters and certificates (docs/DECISIONS.md D72-D74).
    // 2026-12-19: and Event photo albums, Stock of items and the Members' shop (docs/DECISIONS.md D76-D80).
    // 2026-12-20: and the Incident register, the Password vault and the Print and brand kit (docs/DECISIONS.md D82-D84).
    // 2026-12-20: both lanes merged; the keys of each lane follow in the order of core/modules.ts.
    // 2026-12-22: and Staff petty cash, after the cash at branch (docs/STAFF_CASH.md, D131).
    // 2026-12-22: and TDS, after Bills and expenses (docs/TDS.md, D132).
    // 2026-12-22: and Scanner phones and USB scanners, after Check-in kiosks (docs/DEVICES.md, D141).
    expect(MODULE_KEYS.filter((k) => (MODULES[k] as { isNew?: true }).isNew)).toEqual([
      'email',
      'insights',
      'dailySummary',
      'enquiries',
      'feedback',
      'reviews',
      'birthdays',
      'missingDetails',
      'kiosk',
      'scanners',
      'cashbook',
      'staffCash',
      'expenses',
      'tds',
      'purchasing',
      'invoices',
      'discounts',
      'hiring',
      'upkeep',
      'checklists',
      'circulars',
      'assets',
      'imports',
      'deliveryMaps',
      'partners',
      'memberLetters',
      'albums',
      'stock',
      'shop',
      'incidents',
      'vault',
      'printkit',
    ]);
    expect(standardState('email', true)).toBe('OFF');
    expect(standardState('email', false)).toBe('ON');
  });

  it('the overviews and the daily summary came later: Off on the live project until switched on, On in the emulators', () => {
    for (const key of ['insights', 'dailySummary'] as const) {
      expect(standardState(key, true), key).toBe('OFF');
      expect(standardState(key, false), key).toBe('ON');
    }
  });

  it('feedback and the weekly reviews came later: Off on the live project until switched on, On in the emulators', () => {
    for (const key of ['feedback', 'reviews'] as const) {
      expect(standardState(key, true), key).toBe('OFF');
      expect(standardState(key, false), key).toBe('ON');
    }
  });

  it('check-in kiosks came later: Off on the live project until switched on, On in the emulators', () => {
    expect(standardState('kiosk', true)).toBe('OFF');
    expect(standardState('kiosk', false)).toBe('ON');
  });

  it('birthdays and records missing details came later: Off on the live project until switched on, On in the emulators', () => {
    for (const key of ['birthdays', 'missingDetails'] as const) {
      expect(standardState(key, true), key).toBe('OFF');
      expect(standardState(key, false), key).toBe('ON');
    }
  });

  it('the cash book and bills and expenses came later: Off on the live project until switched on, On in the emulators', () => {
    for (const key of ['cashbook', 'expenses'] as const) {
      expect(standardState(key, true), key).toBe('OFF');
      expect(standardState(key, false), key).toBe('ON');
    }
  });

  it('delivery maps, partner tie-ups and member letters came later: Off on the live project until switched on, On in the emulators', () => {
    for (const key of ['deliveryMaps', 'partners', 'memberLetters'] as const) {
      expect(standardState(key, true), key).toBe('OFF');
      expect(standardState(key, false), key).toBe('ON');
    }
  });

  it('purchasing came later: Off on the live project until switched on, On in the emulators', () => {
    expect(standardState('purchasing', true)).toBe('OFF');
    expect(standardState('purchasing', false)).toBe('ON');
  });

  it('the Training hub came later but is On from the start, on the live project too (docs/DECISIONS.md D38)', () => {
    expect((MODULES.training as { isNew?: true }).isNew).toBeUndefined();
    expect(standardState('training', true)).toBe('ON');
    expect(standardState('training', false)).toBe('ON');
    expect(MODULE_KEYS.at(-1)).toBe('training');
  });

  it('a module added later is Off in production until switched on, and On in the emulators where it is built', () => {
    const later = { label: 'Cash book', about: 'Cash in and out at the branch.', isNew: true } as const;
    expect(standardOf(later, true)).toBe('OFF');
    expect(standardOf(later, false)).toBe('ON');
    expect(stateAt(configOf({ states: {} }), 'desk', null, true)).toBe('ON');
  });

  it('only the website and the print kit are head office’s alone (one switch, theirs)', () => {
    // 2026-12-20: the print and brand kit is head office's library, kept by them for every organization (D84).
    expect(MODULE_KEYS.filter((k) => (MODULES[k] as { headOffice?: true }).headOffice)).toEqual(['website', 'printkit']);
  });

  // 2026-12-20: policy circulars reach staff across branches, so they have one switch for the whole organization (D68).
  // 2026-12-22: and TDS, which one TAN files for the whole organisation (D132).
  it('only policy circulars and TDS have one switch for the whole organization', () => {
    expect(MODULE_KEYS.filter((k) => (MODULES[k] as { orgWide?: true }).orgWide)).toEqual(['tds', 'circulars']);
  });

  it('the member features are reservations, home delivery, online payments, refer-a-friend (enquiries) and feedback', () => {
    // 2026-12-18: Enquiries is one too (members' refer-a-friend link and its rewards in the member app).
    // 2026-12-19: and GST invoices (the member area's Tax invoice buttons beside their payments).
    // 2026-12-19: and Delivery maps (address search when booking) and member letters (downloading their documents).
    // 2026-12-19: and Event photo albums (the member's albums and their answer about photos) and the Members' shop.
    expect(MODULE_KEYS.filter((k) => (MODULES[k] as { member?: true }).member)).toEqual([
      'reservations',
      'deliveries',
      'onlinePayments',
      'enquiries',
      'feedback',
      'invoices',
      'deliveryMaps',
      'memberLetters',
      'albums',
      'shop',
    ]);
  });

  it("the web's copy is up to date (npm run gen:switches)", () => {
    expect(readFileSync(WEB_MODULES_FILE, 'utf8')).toBe(renderWebModules());
  });
});

describe('a module’s state', () => {
  const cfg = configOf({
    states: { deliveries: 'OFF', payroll: 'COMING_SOON' },
    branches: { north: { deliveries: 'ON', desk: 'OFF' }, south: {} },
  });

  it('is the branch’s own where it has one, else the organization’s, else the standard', () => {
    expect(stateAt(cfg, 'deliveries')).toBe('OFF');
    expect(stateAt(cfg, 'deliveries', 'north')).toBe('ON');
    expect(stateAt(cfg, 'deliveries', 'south')).toBe('OFF');
    expect(stateAt(cfg, 'desk', 'north')).toBe('OFF');
    expect(stateAt(cfg, 'desk', 'south')).toBe('ON');
    expect(stateAt(cfg, 'payroll', 'north')).toBe('COMING_SOON');
    expect(stateAt(cfg, 'leave', 'north')).toBe('ON');
  });

  it('is On somewhere when the organization or one branch has it On (a module tried at one branch can be set up)', () => {
    expect(onSomewhere(cfg, 'deliveries')).toBe(true);
    expect(onSomewhere(cfg, 'desk')).toBe(true);
    expect(onSomewhere(cfg, 'payroll')).toBe(false);
  });

  it('knows when every branch shares the organization’s state, so the router reads no record', () => {
    expect(sameEverywhere(cfg, 'deliveries')).toBe(false);
    expect(sameEverywhere(cfg, 'desk')).toBe(false);
    expect(sameEverywhere(cfg, 'payroll')).toBe(true);
    // An override that says what the organization says changes nothing.
    expect(sameEverywhere(configOf({ branches: { north: { leave: 'ON' } } }), 'leave')).toBe(true);
  });

  it('of a module with one switch for the whole organization is the organization’s at every branch', () => {
    const trial = configOf({ states: { circulars: 'OFF' }, branches: { north: { circulars: 'ON' } } });
    expect(stateAt(trial, 'circulars', 'north', true)).toBe('OFF');
    expect(onSomewhere(trial, 'circulars', true)).toBe(false);
    expect(sameEverywhere(trial, 'circulars')).toBe(true);
    expect(refusalAt(trial, 'circulars', ['north'], true)?.message).toBe('Policy circulars is switched off for this organisation.');
  });

  it('ignores what this build does not know (an unknown module or state), and a missing document', () => {
    expect(configOf({ states: { desk: 'MAYBE', cashBook: 'ON', leave: 'OFF' }, branches: { north: 'junk', south: { desk: 'OFF' } } })).toEqual({
      states: { leave: 'OFF' },
      branches: { north: {}, south: { desk: 'OFF' } },
    });
    expect(configOf(undefined)).toEqual({ states: {}, branches: {} });
  });

  it('a refusal names the module in plain words, and says whether it is off or still to come', () => {
    expect(moduleOffError('deliveries', 'OFF', true)).toMatchObject({ reason: 'MODULE_OFF', code: 'failed-precondition', message: 'Home delivery is switched off at this branch.' });
    expect(moduleOffError('payroll', 'OFF', false).message).toBe('Payroll is switched off for this organisation.');
    expect(moduleOffError('payroll', 'COMING_SOON', false).message).toBe("Payroll is coming soon. It can't be used yet.");
    expect(moduleOffError('website', 'OFF', false).message).toBe('Website is switched off by head office.');
  });
});

describe('where a call is', () => {
  it('the branches its input names, and head office for a branch field sent as null on purpose', () => {
    expect(placesNamed({ orgId: 'o1', branchId: 'cen' })).toEqual(['cen']);
    expect(placesNamed({ fromBranchId: 'nth', toBranchId: 'cen' })).toEqual(['nth', 'cen']);
    expect(placesNamed({ orgId: 'o1', month: '2026-11', branchId: null })).toEqual([null]);
    // Left out is not head office: the call names no place (a list across branches, a person's own records).
    expect(placesNamed({ orgId: 'o1' })).toEqual([]);
    // An id that isn't valid is skipped: the action refuses the input itself.
    expect(placesNamed({ branchId: 'a/b', homeBranchId: '' })).toEqual([]);
    expect([namesRecord({ employeeId: 'e1' }), namesRecord({ orgId: 'o1', branchId: null })]).toEqual([true, false]);
  });

  it('head office has the organization’s state, a branch its own (so a module tried at one branch is not head office’s)', () => {
    const trial = configOf({ states: { payroll: 'OFF' }, branches: { cen: { payroll: 'ON' } } });
    expect(refusalAt(trial, 'payroll', ['cen'])).toBeNull();
    expect(refusalAt(trial, 'payroll', [null])?.message).toBe('Payroll is switched off for this organisation.');
    expect(refusalAt(trial, 'payroll', ['cen', 'nth'])?.message).toBe('Payroll is switched off for this organisation.');
    const one = configOf({ branches: { cen: { leave: 'OFF' } } });
    expect(refusalAt(one, 'leave', ['cen'])?.message).toBe('Leave is switched off at this branch.');
    expect(refusalAt(one, 'leave', [null, 'nth'])).toBeNull();
  });

  it('as a Super Admin meets it (D94): Upcoming counts as On; Coming soon and Off stay; the stored switches unchanged', () => {
    const cfg = configOf({ states: { payroll: 'UPCOMING', deliveries: 'OFF', transfers: 'COMING_SOON' }, branches: { cen: { leave: 'UPCOMING' }, nth: { leave: 'OFF' } } });
    const tried = asTried(cfg);
    expect(refusalAt(tried, 'payroll', [null, 'cen'])).toBeNull();
    expect(refusalAt(tried, 'deliveries', ['cen'])?.message).toBe('Home delivery is switched off for this organisation.');
    expect(refusalAt(tried, 'transfers', ['cen'])?.message).toBe("Transfers between branches is coming soon. It can't be used yet.");
    expect(refusalAt(tried, 'leave', ['cen'])).toBeNull();
    expect(refusalAt(tried, 'leave', ['cen', 'nth'])?.message).toBe('Leave is switched off at this branch.');
    expect([onSomewhere(cfg, 'payroll'), onSomewhere(tried, 'payroll'), onSomewhere(tried, 'deliveries')]).toEqual([false, true, false]);
    // The switches as set are not touched: jobs and everyone else still meet Upcoming, and are refused as if Off
    // (no one else is told it is being tried).
    expect(cfg.states.payroll).toBe('UPCOMING');
    expect(cfg.branches.cen.leave).toBe('UPCOMING');
    expect(refusalAt(cfg, 'payroll', [null])?.message).toBe('Payroll is switched off for this organisation.');
    expect(refusalAt(cfg, 'leave', ['cen'])?.message).toBe('Leave is switched off at this branch.');
  });
});

describe('which module each action belongs to', () => {
  it('every action is declared in a module or as core, where its domain lists it', () => {
    expect(
      Object.entries(API_ROUTES)
        .filter(([, fn]) => !moduleOfRoute(fn))
        .map(([action]) => action),
    ).toEqual([]);
  });

  it('the modules hold the actions their screens use (a change here is a decision someone reads)', () => {
    const prefixes: Record<string, Set<string>> = {};
    for (const [action, fn] of Object.entries(API_ROUTES)) (prefixes[moduleOfRoute(fn)!] ??= new Set()).add(action.split('-')[0]);
    expect(Object.fromEntries(Object.entries(prefixes).map(([m, p]) => [m, [...p].sort()]))).toEqual({
      // records: filling in a branch's older records serves both Birthdays and Missing details (2026-12-18).
      // 2026-12-19: invitations by email (staff and franchise owners) are part of giving roles: the core.
      // 2026-12-22: Purchases & payments (finance-*) serves the bills of Bills and expenses and of Purchasing, so it is
      // the core's, and each action checks the module of the bill it is about (D111).
      // 2026-12-24: the dashboard's cards (insights-dashboard, D180) are the core's: each card follows its own module.
      core: [
        'authors',
        'books',
        'branches',
        'categories',
        'config',
        'copies',
        'departments',
        'deposits',
        'email',
        'finance',
        'insights',
        'invites',
        'locations',
        'me',
        'members',
        'modules',
        'notifications',
        'orgs',
        'payments',
        'plans',
        'platform',
        'publishers',
        'records',
        'roles',
        'signin',
        'staff',
        'subscriptions',
        'users',
      ],
      desk: ['circulation'],
      reservations: ['me', 'reservations'],
      transfers: ['transfers'],
      deliveries: ['deliveries', 'me'],
      onlinePayments: ['branches', 'me', 'payments'],
      whatsapp: ['whatsapp'],
      website: ['site'],
      // 2026-12-19: resignations handed in from one's own login (docs/DECISIONS.md D65). 2026-12-24: staff ID cards
      // (docs/HRMS.md §17, D142).
      people: ['designations', 'employees', 'hr', 'idCards', 'resignations'],
      attendance: ['attendance', 'holidays', 'shifts'],
      // 2026-12-19: leave policies per job title (docs/DECISIONS.md D60).
      leave: ['leave', 'leavePolicies', 'leaveTypes'],
      payroll: ['payroll', 'payrollSettings', 'payslips', 'salary'],
      hrDocuments: ['documentTypes', 'documents', 'letterTemplates', 'letters', 'offers'],
      insights: ['insights'],
      dailySummary: ['summary'],
      // 2026-12-18: the enquiries console and the member app's refer-a-friend card.
      enquiries: ['enquiries', 'me'],
      feedback: ['feedback', 'me'],
      reviews: ['reviews'],
      // Which member details are needed (2026-12-18); Birthdays has no action of its own, only reads and its job.
      missingDetails: ['records'],
      // The check-in kiosks (2026-12-19): the Kiosks page and a person's PIN (staff card codes moved to ID cards, 2026-12-24).
      kiosk: ['kiosk'],
      // 2026-12-22: scanner phones and the USB and Bluetooth scanners list (docs/DEVICES.md, D141).
      scanners: ['scanPhones', 'usbScanners'],
      // 2026-12-18: the branch cash book, and bills and expenses.
      cashbook: ['cash'],
      // 2026-12-22: staff petty cash (a person's, given, spent with the bills and given back; docs/STAFF_CASH.md).
      staffCash: ['staffcash'],
      // 2026-12-22: TDS deducted, deposited and filed (docs/TDS.md, D132).
      tds: ['tds'],
      expenses: ['expenses'],
      // 2026-12-19: purchasing (vendors, purchase orders, their deliveries and bills).
      purchasing: ['purchasing', 'vendors'],
      // 2026-12-19: GST invoices (settings, documents, the monthly summary) and the member discounts list.
      invoices: ['invoices'],
      discounts: ['discounts'],
      // 2026-12-19: Hiring (openings, applications, interviews; docs/DECISIONS.md D66).
      hiring: ['hiring'],
      // 2026-12-19: upkeep tasks, branch checklists, policy circulars and the asset register (docs/BRANCH_OPS.md).
      upkeep: ['upkeep'],
      checklists: ['checklists'],
      circulars: ['circulars'],
      assets: ['assets'],
      // 2026-12-19: importing from an old system (batches, their check, import and rollback).
      imports: ['imports'],
      // 2026-12-19: Google Maps for delivery (address search, staff and members), partner tie-ups, member letters.
      deliveryMaps: ['deliveries', 'me'],
      partners: ['partners'],
      memberLetters: ['me', 'memberLetters'],
      // 2026-12-19: event albums, stock of items and the members' shop (docs/ALBUMS.md, STOCK.md, SHOP.md).
      albums: ['albums', 'me'],
      stock: ['stock'],
      shop: ['me', 'shop'],
      // 2026-12-20: the incident register, the password vault and the print kit (docs/INCIDENTS.md, VAULT.md, PRINT_KIT.md).
      incidents: ['incidents'],
      vault: ['vault'],
      printkit: ['printkit'],
      training: ['training'],
    });
    const of = (action: string) => moduleOfRoute(API_ROUTES[action]);
    // Refunds go back the way the money came, so a payment taken online can be refunded with Online payments off.
    expect([of('payments-refund'), of('payments-checkRefund'), of('payments-recordOffline')]).toEqual(['core', 'core', 'core']);
    expect([of('me-pay'), of('me-checkPayment'), of('payments-createRequest'), of('branches-setPaymentGateway')]).toEqual(['onlinePayments', 'onlinePayments', 'onlinePayments', 'onlinePayments']);
    expect(of('modules-set')).toBe('core');
  });

  it('refuses an action declared in two modules, and a module that does not exist', () => {
    const fn = {};
    expect(inModule('desk', { 'x-one': fn })).toEqual({ 'x-one': fn });
    expect(inModule('desk', { 'x-one': fn })).toEqual({ 'x-one': fn });
    expect(() => inModule('leave', { 'x-one': fn })).toThrow('x-one is declared in modules desk and leave.');
    expect(() => inModule('cashBook' as 'desk', { 'x-two': {} })).toThrow('Unknown module cashBook.');
  });
});
