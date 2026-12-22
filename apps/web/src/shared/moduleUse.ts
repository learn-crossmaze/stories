// How a person meets a module's switch (docs/MODULE_SWITCHES.md, D94). Kept apart from data/modules so the menu
// (admin/nav.ts) can use it without reading anything.
import type { ModuleState } from '../generated/modules';

/**
 * Upcoming as a person meets it: open to a Super Admin, who tries it live; Off for everyone else, who never see it
 * listed. The console reads the switches through this (Workspace), so only a Super Admin ever meets 'UPCOMING'.
 */
export const seenState = (state: ModuleState, sa: boolean): ModuleState => (state === 'UPCOMING' && !sa ? 'OFF' : state);

/**
 * Whether a module can be used in a state as the person meets it (`seenState`): On, or Upcoming (only a Super Admin
 * meets it, and the server lets their calls through). What runs by itself (a job, an email) still needs On.
 */
export const inUse = (state: ModuleState) => state === 'ON' || state === 'UPCOMING';
