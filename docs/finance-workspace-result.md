# T0962–T0967 Finance workspace result

## Outcome

The approved first version of Finance runs on the `feat/finance-workspace` branch.

## Scope delivered

- A sidebar section and six-digit server PIN for the account owner.
- Balances for cash, bank and wallet accounts, with opening balances, income, expenses,
  transfers and adjustments.
- Local WooCommerce and manual sales, receipts against one or more orders, fees and variances,
  and monthly payroll with earnings and deductions.
- Period summaries, category and movement detail, filtered Excel downloads, and private supporting
  documents.

## Acceptance evidence

| Acceptance criterion       | Evidence                                                                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T0962 Owner access and PIN | The API rejects managed admins, locked sessions and writes without CSRF. An unlocked session leaves a second login locked. Five failed attempts trigger a persisted cooldown.                                 |
| T0963 Local ledger         | The API test checks idempotent draft and posting, a two-sided transfer and exact balances. A draft only affects balances after posting.                                                                       |
| T0964 Sales sources        | The API reports a synchronized WooCommerce order and a confirmed manual order. Their snapshots are unchanged after financial posting.                                                                         |
| T0965 Settlements          | The API posts a partial settlement across both sources, verifies the fee and deposit, and checks that a reversal restores outstanding amounts.                                                                |
| T0966 Payroll              | The API verifies payroll with earnings and deductions, and includes it in the balance after posting.                                                                                                          |
| T0967 Screen and reports   | Chromium verifies unlock, draft creation, lock and the absence of page overflow at 390 px. The API verifies authenticated XLSX and attachment downloads. Arabic and English use the application locale files. |

## Validation

- Production workspace build, affected TypeScript checks, formatting and style contract.
- Finance HTTP integration and Chromium end-to-end tests.
- Existing persistence, administration and backup regression tests.

## Files and contracts changed

Finance HTTP routes use the `/api/v1/finance` prefix. `GET /status`, `POST /unlock` and
`POST /lock` manage access. With an active grant, `GET /setup` returns accounts and employees,
`POST /accounts` and `POST /employees` create them, and `POST /entries` creates a draft.
`POST /entries/:id` posts, discards or reverses an entry.

`GET /summary`, `GET /entries`, `GET /orders` and `GET /categories` provide reports.
The order list includes all local manual orders. Unconfirmed manual orders show their operational
status and have an empty outstanding amount. Confirmed manual orders enter sales and are eligible
for settlement. Outstanding equals the order total minus refunds and allocations from posted finance
settlements, with a minimum of zero.

Order rows accept `orderMetric` of `sales`, `refunds` or `outstanding` to match the overview and
Excel report filters. Movement and order lists use bounded cursors.

`GET /contributions` resolves the signed movements behind a reported balance, operating income,
expense, settlement fee, net collection, payroll amount or variance. It requires a supported
`metric` and accepts date, currency, ledger, category and cursor filters. It uses the effective
reversal date for reversing movements and all dates for current balances. `GET /entries/:id`
returns the original movement under the same owner unlock.

`GET /report.xlsx` downloads a filtered movement report. `GET /orders.xlsx` downloads a filtered
sales report. `POST /entries/:id/attachment` uploads a PDF, PNG or JPEG to a draft using its
binary content type. `GET /entries/:id/attachment` downloads it.

## Database indexes, migrations, environment or deployment changes

- Migration 29 adds owner-account-scoped finance tables, settlement and payroll uniqueness,
  a movement date index and an index for order allocations. The migration adds finance records
  alongside existing order and inventory records. Store disconnect and operational reset retain the ledger. An operational reset also locks Finance
  in every session for the affected account.
- The owner unlock uses the approved default PIN when `WOO_OPS_FINANCE_PIN` is unset or empty.
  Set that variable in the server `.env` to override the default. A nonempty hosting environment
  value takes precedence. A nonempty value must contain six digits. Restart the application to
  load configuration changes and clear existing finance grants.
- Supporting documents are limited to 2 MiB per entry and 200 MiB per account, and are included
  in private database backups.

## Security, tenancy, money/time and idempotency review

Grants bind to the account, owner and current login, and expire after 15 minutes of inactivity.
Finance data is private to that account. Money is kept in integer minor units and summarized per
currency. Report periods use UTC dates. A repeated draft request or posting cannot add a second
movement. Posted entries are corrected through an inverse movement with an audit trail.

## Known limitations and follow-up tasks

- Payroll and settlements record transactions locally. Bank and payment-provider disbursement and
  statutory payroll calculations are outside this version.
- Excel reports cap each download at 500 entries. The chosen date range and other filters define
  the included records. Category summaries return up to 100 groups.
- Finance starts on a single application instance. Its per-login unlock grants are cleared by
  restart and are held in the serving process.

## Handoff

Branch `feat/finance-workspace`. Review settlement calculations, PIN setup and currency-period
reporting before deploying the branch.

## 2026-12-02 dependency update

The branch includes main commit `a7ca774`. Its dependency manifest and lockfile match main,
with `minimatch` 11.0.10 and `glob` 14.0.7. The full npm audit reported zero known
vulnerabilities after a clean install.

- The finance API and Excel compatibility tests passed with the updated dependency tree.
- The Chromium test passed, including the owner PIN gate and 390 px viewport.
- The startup configuration reader loaded a valid PIN from the ignored `.env` with the
  process environment variable unset.
