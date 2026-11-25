# Super Admin and administrator access

The existing account owner is displayed as **Super Admin** in Users & permissions (`/users`).
Its stored role remains `owner`, preserving existing sessions, credentials, owner-only reset and
disconnect protection, and the last-owner safeguards. Existing owner/admin/operator/viewer accounts
retain their current access when upgrading. No production account or password is created by deployment.

The Super Admin can create an administrator directly with a display name, unique email, password
(12–1024 characters), and explicit module permissions. The generated password is shown only in the
creation form and cleared after saving; it is never returned by the API, included in audit records,
or stored in plaintext. Users log in with their email. An email mailbox is not provisioned.

Permissions cover orders/manual orders, catalog, customers/follow-up, analytics/overview, Excel
exports, PDF/printing, store connections, settings, and operations. Each module has view/change
grants; change grants require the corresponding view grant. Catalog data remains read-only from
WooCommerce regardless of grants. Generating files from orders also needs order view permission;
viewing existing export history can be granted independently. Only the Super Admin can create
managed admins or change their grants. Managed admins cannot invite users, change roles, revoke
other users, inspect sessions, or change Super Admin access, even with all module grants.

The central API allowlist checks the latest stored grants on every request, including private
downloads, bulk actions, and POST-based read queries. Unknown routes fail closed for managed
admins. Navigation and output controls reflect permitted modules. Permission edits take effect
on the next API request; the UI refreshes session metadata during its existing periodic check.
Revoking access immediately revokes sessions and prevents subsequent login. Existing orders/files
remain unchanged. Background jobs and WooCommerce synchronization retain their existing behavior.

## API

- `GET /api/v1/members`: current account members with name and permission metadata, never password hashes.
- `POST /api/v1/members`: Super Admin + session CSRF; strict JSON
  `{ "displayName": "Lura", "email": "lura@example.test", "password": "...", "permissions": ["orders:read", "catalog:read"] }`.
  Creates an active `admin` in the authenticated account and returns `{ member }` with HTTP 201.
- `PATCH /api/v1/members/:userId/access`: Super Admin + session CSRF; strict JSON
  `{ "displayName": "Lura", "permissions": ["orders:read"] }`. The target must be an active admin
  in the same account; the owner cannot be restricted.
- `DELETE /api/v1/members/:userId`: existing revocation endpoint, now also protected against use by
  managed admins at both API and membership repository boundaries.

Duplicate emails return 409 without altering the existing account, including emails belonging to
another account. Invalid permission keys/duplicates/write-without-read return 400. Access denied
returns 403, inaccessible target membership returns 404, and missing/expired sessions return 401.

Schema migration 27 adds `display_name` and nullable `permissions_json` to account memberships.
`null` preserves pre-existing role permissions; new managed admins always have an explicit array,
where `[]` grants no module access. The owner bypass is based on the actual active membership.
New admins are limited to 200 memberships per account. Creation, grant edits, and revocation are
audited with the authenticated actor and account.

## Validation

- Repository tests cover owner protection, cross-account updates, duplicate identities, password
  hashing, audit redaction, and upgrade from schema 26 without changing login credentials/orders.
- HTTP tests cover direct creation/login, strict input, CSRF, download/write/bulk denials,
  prevention of privilege escalation, live permission edits, and session revocation.
- Browser tests cover Arabic/English creation, password generation, grant dependencies, editing,
  revocation confirmation, responsive layout, accessibility, and restricted navigation.
