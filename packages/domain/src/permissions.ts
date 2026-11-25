/** Deployment-local access. The existing owner is the Super Admin and cannot be restricted. */
export const ADMIN_AREAS = [
  'orders',
  'catalog',
  'customers',
  'analytics',
  'exports',
  'documents',
  'connections',
  'settings',
  'operations',
] as const;
export type AdminArea = (typeof ADMIN_AREAS)[number];
export type AdminPermission = `${AdminArea}:${'read' | 'write'}`;
export const ADMIN_PERMISSIONS: readonly AdminPermission[] = ADMIN_AREAS.flatMap(
  (area) => [`${area}:read`, `${area}:write`] as AdminPermission[],
);
export const validateAdminPermissions = (value: unknown): AdminPermission[] => {
  if (
    !Array.isArray(value) ||
    value.length > ADMIN_PERMISSIONS.length ||
    value.some((entry) => !ADMIN_PERMISSIONS.includes(entry)) ||
    new Set(value).size !== value.length
  )
    throw new Error('MEMBER_PERMISSIONS_INVALID');
  for (const area of ADMIN_AREAS)
    if (value.includes(`${area}:write`) && !value.includes(`${area}:read`))
      throw new Error('MEMBER_PERMISSIONS_INVALID');
  return [...value] as AdminPermission[];
};
export const hasAdminPermission = (
  user: { role: string; permissions?: readonly string[] | null } | null,
  permission: AdminPermission,
): boolean =>
  Boolean(
    user &&
    (user.role === 'owner' || user.permissions == null || user.permissions.includes(permission)),
  );
