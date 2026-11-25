# Manual Excel import and analytics result

## Outcome

Completed in the repository. Production activation requires redeploying the pushed main branch.

## Scope delivered

- Arabic XLSX template, authenticated upload, row validation and explicit preview confirmation.
- Durable local import with exact catalog pricing, existing store taxes/shipping, SKU/variation support,
  idempotent references, resume after restart, progress and partial cancellation.
- Separate WooCommerce/manual analytics tabs with persisted source, manual statuses, source-scoped
  rebuilds/freshness, cached local category lookup and protection against stale responses.

## Acceptance evidence

| Acceptance criterion                 | Evidence                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------ |
| Download, fill and upload a template | Actual HTTP XLSX round trip and browser download/upload journey          |
| Multiple product rows form one order | Repository and HTTP tests check line grouping and exact totals           |
| Review before saving                 | Preview contains zero saved orders; confirmation starts a durable job    |
| No duplicate orders                  | Repeated preview/commit, replay and interrupted-worker resume tests      |
| Existing store calculations          | Price/tax changes rejected; variation price and inherited taxes verified |
| Separate manual reports              | Manual facts and category breakdown verified; Woo summary remains empty  |
| Mobile and language support          | Arabic 390px layout, English dialog and accessibility checks             |

## Validation

| Command / suite                                                               | Result     | Evidence                                                              |
| ----------------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------- |
| `node tools/run-workspaces.mjs build`                                         | Passed     | Production build of all workspaces                                    |
| `node tools/run-workspaces.mjs typecheck`                                     | Passed     | Strict TypeScript checks                                              |
| `node tools/run-tests.mjs unit`                                               | 176 passed | All workspace unit suites, including XLSX parser                      |
| API integration suites plus manual-orders and administration HTTP journeys    | 38 passed  | Authentication, CSRF, tenancy, real worker and backup/reset checks    |
| `manual-import.integration.test.js`                                           | 4 passed   | Latest import, category, freshness, cancellation and variation checks |
| Analytics-facts/manual-tax/import targeted run                                | Passed     | Rechecked after analytics changes                                     |
| Playwright manual-import and analytics suites                                 | 9 passed   | Mobile, English, accessibility and visual regression                  |
| Styles, formatting, agent-pack validation, secret scan and `git diff --check` | Passed     | Repository checks                                                     |

## Files and contracts changed

See [manual-order-excel-import.md](manual-order-excel-import.md) for template columns, API routes,
limits and operator behavior. Implementation spans domain, exports, persistence, API jobs and web UI.

## Database indexes, migrations, environment or deployment changes

- Migration 28 adds account-scoped import snapshots/reference mappings and an active-catalog SKU index.
- No additional environment variables, dependencies or remote connector capabilities.
- No live account data was imported and no hosting deployment was performed by these local checks.

## Security, tenancy, money/time and idempotency review

Uploads are authenticated, CSRF protected, permission checked, rate limited and bounded before XLSX
parsing. Account context comes from the session. Money stays in integer minor units. Snapshot/job
and reference uniqueness prevent duplicates; order creation and mapping share one transaction.
Current write access is checked per order. Totals must still match the reviewed preview at save time.
Manual orders retain `syncPolicy=never`, `inventoryPolicy=ignore` and await payment proof.

## UI/PDF/XLSX evidence

- `test-results/manual-import-manual-Excel-68bef-completion-refreshes-orders-chromium/manual-import-preview-en.png`
- `test-results/manual-import-Arabic-mobil-447ad-n-without-widening-the-page-chromium/manual-import-mobile-ar.png`
- Updated and visually reviewed analytics dashboard snapshot under `tests/e2e/analytics.spec.ts-snapshots/`.
- XLSX tests verify Arabic headers, light gray fill, text identifiers, grouped rows and invalid files.

## Known limitations and follow-up tasks

Each upload supports 200 orders / 1000 product rows / 2MB. Products need an unambiguous synchronized
SKU and current tax settings. Confirmation does not approve payment. Already saved orders survive
partial cancellation. The dialog previews the first twenty orders; all validated orders are imported.

## Handoff

- Branch: `feat/manual-excel-import-analytics`, merged into `main`.
- Worktree: ordinary repository checkout, following the user's existing workflow preference.
- Reviewer focus: migration 28, account-scoped import references and source isolation in analytics.
