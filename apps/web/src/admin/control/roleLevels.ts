// What a role gives, module by module (LITMUS's module levels, shown on Organisation → Roles; D96). The permission
// model is unchanged: a level only sums up the permissions a role holds in one area of permissions.json.
import { AREAS, type Permission, SENSITIVE, SUPER_ADMIN_ONLY } from '../../generated/rbac';

export type Level = 'NONE' | 'VIEW' | 'FULL' | 'CUSTOM';

/** A permission that only lets people look (`members.view`, `payslips.viewAll`). */
export const viewsOnly = (p: Permission) => (p.split('.')[1] ?? '').startsWith('view');

/** The permissions of an area a role can hold (those only a Super Admin has are never given). */
export const areaPermissions = (area: (typeof AREAS)[number]) => (Object.keys(area.permissions) as Permission[]).filter((p) => !SUPER_ADMIN_ONLY.includes(p));

/**
 * One area's level for the permissions held: Full when it holds all of them; View when what it holds only lets
 * people look; None when it holds none; Custom for anything in between.
 */
export function levelOf(area: (typeof AREAS)[number], held: ReadonlySet<Permission>): Level {
  const perms = areaPermissions(area);
  const mine = perms.filter((p) => held.has(p));
  if (!mine.length) return 'NONE';
  if (mine.length === perms.length) return 'FULL';
  return mine.every(viewsOnly) ? 'VIEW' : 'CUSTOM';
}

/** Each area the role gives something in, with its level and whether any of it is sensitive. */
export function moduleLevels(permissions: readonly Permission[]): { key: string; name: string; level: Exclude<Level, 'NONE'>; sensitive: boolean }[] {
  const held = new Set(permissions);
  return AREAS.flatMap((area) => {
    const level = levelOf(area, held);
    if (level === 'NONE') return [];
    return [{ key: area.key, name: area.name, level, sensitive: areaPermissions(area).some((p) => held.has(p) && SENSITIVE.includes(p)) }];
  });
}

export const isSensitive = (p: Permission) => SENSITIVE.includes(p);
