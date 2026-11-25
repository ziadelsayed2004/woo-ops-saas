import assert from 'node:assert/strict';
import test from 'node:test';
import { requiredAdminPermissions } from '../../src/admin-access.js';
import { ADMIN_PERMISSIONS, hasAdminPermission, validateAdminPermissions } from '@woo-ops/domain';

test('managed admin permissions fail closed and require view access before mutation', () => {
  for (const invalid of [
    null,
    {},
    ['owner'],
    ['orders:write'],
    ['orders:read', 'orders:read'],
    ['members:write'],
  ]) {
    assert.throws(() => validateAdminPermissions(invalid), /MEMBER_PERMISSIONS_INVALID/);
  }
  assert.deepEqual(validateAdminPermissions([]), []);
  assert.equal(validateAdminPermissions(ADMIN_PERMISSIONS).length, 18);
  assert.equal(hasAdminPermission({ role: 'owner', permissions: [] }, 'orders:write'), true);
  assert.equal(hasAdminPermission({ role: 'admin', permissions: [] }, 'orders:read'), false);
  assert.equal(hasAdminPermission({ role: 'admin' }, 'orders:read'), true);
  assert.equal(hasAdminPermission(null, 'orders:read'), false);
});

test('private downloads, preview POSTs and indirect bulk actions respect access', () => {
  const check = (path, method, expected, action) =>
    assert.deepEqual(requiredAdminPermissions(`/api/v1/${path}`, method, action), expected);
  check('orders/query', 'POST', ['orders:read']);
  check('manual-orders', 'POST', ['orders:write']);
  check('manual-orders/tax-preview', 'POST', ['orders:read']);
  check('manual-orders/imports/preview', 'POST', ['orders:write']);
  check('manual-orders/imports/template', 'GET', ['orders:write']);
  check('export-batches/id/download', 'GET', ['exports:read']);
  check('export-profiles/id/preview', 'POST', ['exports:read']);
  check('document-artifacts/id', 'GET', ['documents:read']);
  check('document-jobs', 'POST', ['documents:write']);
  check('analytics/summary', 'POST', ['analytics:read']);
  check('analytics/rebuilds', 'POST', ['analytics:write']);
  check('members/id/access', 'PATCH', 'owner');
  check('members/invitations/id/accept', 'POST', 'owner');
  check('bulk-jobs', 'POST', ['orders:read', 'exports:write'], 'create-export');
  check('bulk-jobs/preview', 'POST', ['orders:read', 'documents:write'], 'generate-invoice');
  check('bulk-jobs', 'POST', ['orders:read', 'connections:write'], 'resync');
  check('bulk-jobs', 'POST', ['orders:write'], 'update-local-status');
  check('bulk-jobs/id/retry-failures', 'POST', [
    'orders:write',
    'exports:write',
    'documents:write',
    'connections:write',
  ]);
  check('unexpected-resource', 'GET', 'owner');
});
