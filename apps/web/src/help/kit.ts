// What a Help guide is made of (docs/HELP.md): one file per area of the console in help/guides/<key>.ts, written as
// data so the Help page, "Help for this page" in the top bar and the Training hub's slide decks are all drawn from
// the same words. Change the guide with the screen it describes (CLAUDE.md, docs/UI.md): its deck changes with it,
// and the slides whose words changed count as not seen again.
//
// Plain data and small builders, with no React and nothing from the browser: the help index generator
// (`npm run gen:help`, functions/src/tools/helpIndex.ts) loads these files outside the web app.
import type { ModuleKey } from '../generated/modules';
import type { Role } from '../generated/rbac';

/** One job someone does on the page, as short numbered steps. */
export interface Task {
  title: string;
  steps: string[];
}

export type FlowKind = 'start' | 'step' | 'decision' | 'end';

export interface FlowNode {
  /** Unique within its flow: given where a decision points at it, numbered by position otherwise. */
  id: string;
  kind: FlowKind;
  text: string;
  /** Who does it, in plain words ("Librarian", "Member", "StoryMaze" for what happens by itself). */
  who?: string;
  /** A decision's way on down the chart (default "Yes"). */
  yes?: string;
  /** A decision's other way: what happens then, and the node it leads to (none: it ends there). */
  no?: { label?: string; text: string; to?: string };
}

/** A process as boxes and arrows, top to bottom (drawn as plain HTML by admin/help/FlowChart.tsx). */
export interface Flow {
  title: string;
  nodes: FlowNode[];
}

/**
 * A screenshot slot: the page to capture and what the picture shows. The picture itself goes in
 * apps/web/public/help/<file> (served at /help/<file>); until it is there, the slot shows nothing. The help index
 * records which slots have their picture.
 */
export interface Shot {
  file: string;
  caption: string;
  /** The console page to capture (a path from paths.ts). */
  route: string;
}

export interface Guide {
  /** Stable id: the guide's file name, its deck's key and the key of staff's progress through it. */
  key: string;
  title: string;
  /** One or two sentences: what the area is for. */
  summary: string;
  /** Where it is in the menu, in the menu's own words ("Circulation → Circulation desk"). */
  where: string;
  /** The ready-made roles it is written for (Help → filter by role; the Training hub's decks for each person). */
  roles: readonly Role[];
  /** The console pages it covers: "Help for this page" opens it on these and the pages under them. */
  routes: readonly string[];
  /** The module switch it belongs to (Master Control → Modules): hidden, with its deck, where that is off. */
  module?: ModuleKey;
  tasks: Task[];
  flows: Flow[];
  /** Good to know: rules and shortcuts, one line each. */
  tips: string[];
  shots?: Shot[];
}

const node = (kind: FlowKind, text: string, extra: Partial<FlowNode> = {}): FlowNode => ({ id: '', kind, text, ...extra });

export const start = (text: string, who?: string): FlowNode => node('start', text, who ? { who } : {});
export const step = (text: string, who?: string, id?: string): FlowNode => node('step', text, { ...(who ? { who } : {}), ...(id ? { id } : {}) });
export const end = (text: string, id?: string): FlowNode => node('end', text, id ? { id } : {});
export const ask = (text: string, no: NonNullable<FlowNode['no']>, opts: { who?: string; yes?: string; id?: string } = {}): FlowNode =>
  node('decision', text, { no, ...(opts.who ? { who: opts.who } : {}), ...(opts.yes ? { yes: opts.yes } : {}), ...(opts.id ? { id: opts.id } : {}) });

/** A flow chart; nodes without an id are numbered by their place in it, so a flow's ids never depend on another's. */
export const flow = (title: string, ...nodes: FlowNode[]): Flow => ({ title, nodes: nodes.map((n, i) => (n.id ? n : { ...n, id: `n${i + 1}` })) });

/** Who does what, as the flow charts name them. */
export const WHO = {
  librarian: 'Librarian',
  senior: 'Senior Librarian',
  owner: 'Branch Owner',
  counter: 'Librarian or Senior Librarian',
  managers: 'Branch Owner or Senior Librarian',
  hr: 'HR Admin',
  finance: 'Finance Admin',
  accounts: 'Accountant or Finance Admin',
  rider: 'Delivery person',
  editor: 'Website Editor',
  sa: 'Super Admin',
  employee: 'Employee',
  member: 'Member',
  anyone: 'Anyone on staff',
  stories: 'StoryMaze (by itself)',
} as const;

/** The roles that work at the counter. */
export const COUNTER: readonly Role[] = ['BRANCH_OWNER', 'SENIOR_LIBRARIAN', 'LIBRARIAN'];
/** Every ready-made role that signs in to the console. */
export const EVERYONE: readonly Role[] = [
  'SUPER_ADMIN',
  'BRANCH_OWNER',
  'SENIOR_LIBRARIAN',
  'LIBRARIAN',
  'DELIVERY_PERSON',
  'WEBSITE_EDITOR',
  'HR_ADMIN',
  'FINANCE_ADMIN',
  'ACCOUNTANT',
  'FACILITY_MANAGER',
  'EMPLOYEE',
];
