# Woo Ops

Woo Ops is a deployable WooCommerce order-operations application. It keeps a local normalized copy
of WooCommerce data for search, filtering, exports, invoices, labels, printing and analytics.

## Product boundary

- The WooCommerce sync connector stays read-only. Export flags and history remain local.
- [CodzHub Woo Plus](docs/woo-plus-release.md) adds an optional owner-only WordPress bridge for
  reviewed catalog changes and [Paymob monitoring](docs/woo-plus-paymob.md). Version 1.0.3 adds
  product trashing and permanent deletion of unused images, categories, brands and authors.
- The optional stock movements plugin applies owner-confirmed receipts and withdrawals in WooCommerce.
- Manual orders are local-only and never affect WooCommerce inventory.
- SQLite is the operational database. PDF/XLSX files and backups live in a private data directory.
- Arabic RTL is the default interface; English and LTR are supported.

## Development

```bash
npm ci
npm run db:migrate
npm run dev
```

The API listens on `http://localhost:3000`; health is available at `/health`.

To inspect the authenticated screens without touching the live merchant account, run
`npm run build` then `npm run demo:local`. The command creates a temporary SQLite database and a
random local-only owner password, prints its loopback URL and login, and removes the demo database
when stopped with Ctrl+C. It does not connect to WooCommerce or contain real customer data. Never
use this demo account or its displayed password on the production subdomain.

## First owner and WooCommerce connection

After Hostinger reports a healthy deployment, open `https://ops.wasatalbalad.store/`. On a fresh
production database the first screen offers owner-account creation. Enter the account name, your
email and a unique password of at least 12 characters. This is a Woo Ops login, separate from your
WordPress login. Public account creation closes after the first owner; sign in with that account on
later visits. Do not delete the private SQLite database to recover a forgotten password.

In **Connections**, enter `https://wasatalbalad.store` and select **Start WooCommerce connection**.
Sign in to WordPress as an administrator if prompted, inspect the WooCommerce grant screen, and
approve the **read** permission. WooCommerce posts the keys directly to the application's HTTPS
callback, then sends your browser back to Connections. If the store takes a moment to appear, use
the refresh control. Run **Health check** and **Initial sync** to import the catalog and orders;
check **Operations** for progress and errors. This sync connector only reads from WooCommerce.

Automatic order polling defaults to every 60 seconds (configurable with
`WOO_OPS_ORDER_SYNC_INTERVAL_SECONDS`); catalog refresh defaults to 15 minutes.
Retries of the same sync job resume its page checkpoint. New jobs use the latest successful
sync watermark instead, so a failed job cannot trap later polls on an obsolete page. Numeric
Woo page counts may shrink for filtered results: empty pages finish normally, and full pages
with missing or stale counts are followed until exhausted, within strict pagination bounds.
Malformed counts and repeated responses still fail visibly in **Operations**. Existing failed
jobs remain in history; deploying a fix does not delete or mass-replay them.

If the connection reports `WOO_PERMALINKS_BROKEN` or the Woo grant URL displays a 404, WooCommerce
is installed but WordPress rewrite rules are stale. In WordPress admin open **Settings →
Permalinks**, select **Post name** (do not use Plain), click **Save Changes** twice, clear the
Hostinger/CDN cache, and verify that both `/wp-json/` and `/wc-auth/v1/authorize` no longer show the
hosting 404 page. Then start a new connection so it receives a fresh one-time authorization state.

Set both `WEB_PUBLIC_URL` and `API_PUBLIC_URL` to `https://ops.wasatalbalad.store` in Hostinger,
without a trailing slash. Set `SESSION_SECRET` (32+ random characters) and
`TOKEN_ENCRYPTION_KEY` (a base64-encoded 32-byte random key) as private application variables; keep
the latter stable across redeployments so stored Woo keys remain decryptable. The private data
directory must survive redeployments. For near-real-time updates, click **Set up webhook** on the
connected store. Copy the displayed Delivery URL and Secret immediately. In WordPress admin open
WooCommerce → Settings → Advanced → Webhooks and create three active webhooks, one each for **Order
created**, **Order updated**, and **Order deleted**, using the same URL and Secret. Changing the secret
in Woo Ops invalidates the old one, so update all three webhooks together. Test a delivery in
WooCommerce and inspect Operations for errors. Otherwise run incremental sync/reconciliation
periodically. WordPress login is used only to approve the connection; Woo Ops members log in with
their own local accounts.

## Stock receipts and withdrawals

1. CodzHub Woo Plus 1.0.3 includes the stock routes. For stock alone, install and activate
   **Woo Ops Stock Movements** from **Plugins → Add New Plugin → Upload Plugin** in WordPress.
2. Generate a separate random token of at least 32 characters. Put it in the
   `WOO_OPS_INVENTORY_TOKEN` constant in WordPress's `wp-config.php` and in the
   `WOO_OPS_INVENTORY_TOKEN` environment variable for the OPS server. Set
   `WOO_OPS_INVENTORY_STORE_URL` on OPS to the exact connected WordPress URL and restart OPS.
3. Sign in as the OPS account owner and open the stock card from **Products & stock** or
   **Store management**. Check the connection, choose a receipt or withdrawal and add one or
   more products. Review the quantities before applying. The history opens on receipts and
   also shows withdrawals and all movements.

The account owner uses the same six-digit PIN for Store management, Stock management and Finance.
Set `WOO_OPS_FINANCE_PIN` on the OPS server to change it. The plans offer monthly and yearly
WhatsApp subscription requests. See the [price table](docs/woo-plus-release.md).

Opening **Store management → Stock management** uses the active Plus grant for the paired store.
Locking Plus or reaching its 15-minute expiry closes that access. The standalone stock card and
Finance retain independent grants. The bundled tab sends `X-Inventory-Scope: woo-plus` on catalog,
stock status and movement requests. The server checks the Plus grant and selects the connection
from the account's pairing. The catalog, images and history stay scoped to that connection, and
receipts and withdrawals require the inventory bridge to target the same store. Requests without
this header continue using the regular catalog and standalone stock access rules.

Use **Check connection** in the **Stock management** card to see whether OPS loaded both runtime
variables, matched an active WooCommerce store, and reached the plugin. Plugin 1.0.1 adds specific
WooCommerce readiness messages, including disabled stock management and missing transactional tables.
The history reads confirmed and pending OPS records directly from the local database.

WooCommerce must manage inventory for the products. For variations using their parent's stock,
the plugin applies the total change to that shared quantity. Withdrawals use available stock after
checkout reservations. If any line fails validation, the entire movement is rejected. If the
connection drops during confirmation, retry the same movement from its reference.

## Customer directory API

The Customers workspace also has a **Customer follow-up** tab. It lists one latest matching
failed/cancelled Woo order per trimmed, case-insensitive email within each connected store,
provided no later-created local Woo order is currently Processing or Completed. Missing emails,
manual orders and remotely deleted orders are excluded. This is a current-status comparison,
not payment evidence or a historical status-transition report.

`GET /api/v1/customer-recovery` accepts `search`, `productId`, `from`, `to`, `cursor` and `limit`
(1–100). Dates are calendar dates in UTC with an inclusive end date. Date/product/search filters
select failed/cancelled candidates only; the later-success check always uses all synchronized
dates/products. Cursor tokens are tied to the account and filters. Normal customer-directory
queries and synchronization behavior are unchanged.

`POST /api/v1/customer-recovery/reports` requires operator/admin/owner permission and CSRF, with
`{ "filter": {}, "locale": "ar", "idempotencyKey": "unique-request-id" }`. It queues a separate
durable report on the existing export dispatcher. Eligibility and contact/product fields are
snapshotted atomically when the worker starts, not at button-click time. XLSX rendering runs in
a bounded worker thread. `GET /api/v1/customer-recovery/reports` returns the latest 20 reports;
`GET /api/v1/customer-recovery/reports/:id/download` serves only account-owned completed private
files with checksum validation. Neither reporting nor downloading creates order-export events
or changes any order's workflow/export state. Standard order exports retain their prior behavior.

Reports are limited to 10,000 customers per file and two pending reports per account. Oversized
reports fail explicitly rather than truncate; narrow the filters and export again. Existing job
retry/dead-letter/replay behavior applies. A persisted checksum allows an interrupted completion
to reuse verified bytes. The existing account reset also clears report metadata, snapshots and
their private exports through its existing export-directory cleanup.

Results expose the last successful synchronization time. Missing/failed sync or a success more
than five minutes old raises a warning. Even a recent sync cannot prove that all historical Woo
orders were imported, so the screen and workbook identify the data as a local synchronized view.
Schema migration 24 adds only report tables and a scoped email/date index, not order rewrites.

The authenticated customer directory endpoint `GET /api/v1/customers` accepts `search`,
`productId` (the WooCommerce product's external ID), `cursor`, and `limit` (1–100). Product
filtering returns customers who bought that product in a synchronized Woo order; each returned
customer's order count and currency-separated spend remain lifetime totals. The cursor is scoped to
the same account and filter selection. `GET /api/v1/customers/:customerKey` returns the profile and
recent orders; opening an order uses the existing account-scoped `GET /api/v1/orders/:id` endpoint.

## Customer CRM

The independent [CRM plan and operator guide](docs/crm.md) covers Customer 360, book audiences,
follow-ups, attribution, loyalty and private exports at `/crm`. Existing customer tools stay free.

## Catalog category filtering

The authenticated `GET /api/v1/catalog` endpoint accepts repeated `categoryId` query parameters,
for example `?kind=product&categoryId=4&categoryId=5&limit=50`. Results must belong to **every**
selected WooCommerce category ID. Up to 20 positive numeric IDs are accepted; `search`, stock,
backorder and visibility filters still combine with the category selection. Variations inherit
their parent product's categories. Pagination and counts remain scoped to the signed-in account.

## Public pages and discovery

Set `WEB_PUBLIC_URL` to the installation's public origin. Express uses it for canonical links,
structured data, sitemap URLs, and MCP discovery. The homepage includes server-rendered public
information and loads the same sign-in workspace in a JavaScript-enabled browser. About, Contact,
and Terms are available without JavaScript. Send `Accept: text/markdown` for the shorter
representation, or use the Markdown links in `/llms.txt`.

`/robots.txt` declares the sitemap and permits search while declining AI training. The sitemap lists
the four public pages. The MCP card at `/.well-known/mcp/server-card.json` advertises `/mcp`, which
lists and reads public pages and its discovery metadata. Orders, customers, financial and inventory
records are accessible through the private workspace and its existing authorization rules.

## Hostinger deployment

Create a Node.js 22.x application with repository root `./`, build command
`npm run build`, output
directory `.`, and entry file `apps/api/dist/index.js`. Do not define `PORT`; Hostinger injects it.
The project uses Node's built-in `node:sqlite`, so deployment does not require node-gyp, Python, or a
host-specific native SQLite binary. Hostinger may install with production-only dependencies before
running the build; the compiler and web bundler required for that build are therefore declared as
production build dependencies, while Playwright and formatting tools remain development-only. Set
Woo Ops automatically detects Hostinger `hbuilds` releases and stores runtime state in the stable
domain-level `.woo-ops-data` directory, outside the replaced release repository. You may instead set
`WOO_OPS_DATA_DIR` to an absolute writable private directory outside the public web root; configure production
secrets from `.env.example`, and expose `/health` as the health check. The database schema is migrated
when the API opens it; `npm run db:migrate` remains available for an explicit one-off migration from
the application terminal. The API serves
the built Vite application from `apps/web/dist`; set `WOO_OPS_WEB_DIST_DIR` when Hostinger uses a
different working directory. Optional Cron can invoke bounded maintenance for jobs and backups.
To reproduce Hostinger's boundary locally, run `npm ci --omit=dev` followed by `npm run build`.
Backups include the SQLite snapshot and private generated files, with checksum manifests and dry-run
restore:

```text
npm run db:maintenance
npm run db:restore -- backup-<id>
npm run db:restore -- backup-<id> --apply
```

Before release, run the complete local gate matrix: `npm run agent:doctor`, `npm run agent:validate`,
`npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run test:integration`,
`npm run test:contract`, `npm run test:security`, `npm run test:tenant-isolation`, `npm run test:chaos`, `npm run test:golden`,
`npm run test:e2e:critical`, `npm run test:e2e`, `npm run test:a11y`, `npm run test:visual`,
`npm run test:performance`, `npm run test:hostinger`, `npm run security:scan`, `npm run security:audit`,
`npm run build`, and `git diff --check`. The CI workflow runs the non-platform-specific quality,
security, artifact, critical-E2E and operations gates, plus Linux browser E2E/accessibility and a
Windows visual-baseline job. Live Woo authorization, Hostinger/DNS/TLS configuration, and legal/tax
policy remain owner-provided launch inputs.

## Agent-driven delivery

Use `node .agentpack/scripts/agentpack.mjs task next` and `task start <TASK_ID>`. One task uses one
sibling worktree. Read references, run validations, write `.agentpack/results/<TASK_ID>.md`, and commit
with the task ID.
