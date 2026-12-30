import type { AdminPermission } from '@woo-ops/domain';

/** All requests from managed admins pass through this allowlist, including private downloads. */
export const requiredAdminPermissions = (
  path: string,
  method: string,
  action?: unknown,
): readonly AdminPermission[] | 'owner' => {
  const resource = path.split('/')[3] ?? '';
  const read =
    ['GET', 'HEAD', 'OPTIONS'].includes(method) ||
    /\/(query|filter-catalog|tax-preview|preview)$/u.test(path) ||
    (resource === 'analytics' && !path.endsWith('/rebuilds'));
  const mode = read ? 'read' : 'write';
  if (resource === 'members' || resource === 'finance') return 'owner';
  if (resource === 'crm') {
    if (path.split('/')[4] === 'exports') return ['customers:read', 'exports:write'];
    if (path.endsWith('/settings')) return 'owner';
    return read || /\/(unlock|lock|search)$/u.test(path) ? ['customers:read'] : ['customers:write'];
  }
  if (resource === 'orders') {
    if (/\/(documents)$/u.test(path)) return ['orders:read', 'documents:read'];
    if (path.includes('/export-')) return ['orders:read', `exports:${mode}`];
    if (path.includes('/cost-overrides')) return ['orders:read', `analytics:${mode}`];
    if (path.endsWith('/resync')) return ['orders:write', 'connections:write'];
    return [`orders:${mode}`];
  }
  if (resource === 'manual-orders')
    return [path.includes('/imports') ? 'orders:write' : `orders:${mode}`];
  if (resource === 'catalog') return ['catalog:read'];
  if (resource === 'customers' || resource === 'customer-recovery') return [`customers:${mode}`];
  if (resource === 'analytics' || resource === 'cost-rules') return [`analytics:${mode}`];
  if (resource.startsWith('export-')) return [`exports:${mode}`];
  if (resource.startsWith('document-')) return [`documents:${mode}`];
  if (resource === 'connections') return [`connections:${mode}`];
  if (resource === 'operations') return [`operations:${mode}`];
  if (resource === 'account')
    return read ? ['settings:read'] : path.endsWith('/reset') ? 'owner' : ['settings:write'];
  if (resource === 'sessions') return 'owner';
  if (resource === 'audit-events') return ['settings:read'];
  // Selection snapshots are prerequisites for exports; their creation does not change orders.
  if (resource === 'selections') return ['orders:read'];
  if (resource === 'saved-views') return [`orders:${mode}`];
  if (resource === 'bulk-jobs') {
    if (read && action === undefined && method !== 'POST') return ['orders:read'];
    if (action === 'create-export' || action === 'mark-export-ready')
      return ['orders:read', 'exports:write'];
    if (typeof action === 'string' && /^(generate-|print-documents)/u.test(action))
      return ['orders:read', 'documents:write'];
    if (action === 'resync') return ['orders:read', 'connections:write'];
    if (['assign', 'add-tag', 'remove-tag', 'update-local-status'].includes(String(action)))
      return ['orders:write'];
    // Unknown/indirect bulk actions must not bypass module permissions.
    return ['orders:write', 'exports:write', 'documents:write', 'connections:write'];
  }
  if (resource === 'meta') return [];
  return 'owner';
};
