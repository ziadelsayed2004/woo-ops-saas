# Finance V2 result

## Outcome

Implemented on `feat/finance-v2` for review. The owner activates the opening balances after selecting
the collection accounts and reviewing an opening preview.

## Acceptance evidence

| Criterion | Evidence |
| --- | --- |
| Preserve prior finance records and recognize opening sales once | HTTP activation test and repository opening checkpoint and replay tests |
| Recognize manual sales at creation and route WooCommerce collections | HTTP manual creation while awaiting proof and repository routing tests |
| Post signed movements and preserve accounting history | Ledger preview, overdraft, transfer, settlement, payroll and reversal tests |
| Cap cash payouts separately from sales credits | Repository credit, partial payout and reversal tests, and HTTP atomic manual refund payout |
| Protect finance behind the existing PIN | Locked owner, second session, administrator, cross-account report and download checks |
| Support desktop and mobile finance workflows | Playwright movement and settlement journeys at desktop and 390px |
| Generate filtered reports asynchronously | HTTP test opens and reads the generated XLSX after queued processing |

## Migrations and deployment

Migrations 30–32 add the ledger, opening and order projection state, and private report metadata.
The account and employee directory is shared with archived finance. Opening assumes historical
Paymob collections were deposited into the configured bank. A recorded reclassification moves
outstanding historical amounts to clearing. The production database was not used for tests.


## Validation

The production build, TypeScript checks, style contract and secret scan passed. The integration
runner passed 81 persistence tests and 39 API tests. All 7 Finance V2 repository and HTTP tests
passed after the final reporting changes, and both Finance Playwright journeys passed in Edge.

## References

- `docs/finance-v2.md`
- `apps/api/tests/finance-v2.e2e.test.js`
- `packages/persistence/tests/finance-v2-ledger.test.js`
- `packages/persistence/tests/finance-v2-sales.test.js`
- `tests/e2e/finance.spec.ts`
