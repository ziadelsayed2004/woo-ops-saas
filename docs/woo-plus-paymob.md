# Paymob monitoring in CodzHub Woo Plus

The Paymob tab compares synchronized WooCommerce orders with payment observations. It never
initiates a charge, refund, capture, cancellation or settlement. A discrepancy is a review
item. Opening an order or rechecking a transaction does not change the order or the ledger.

## Enable monitoring on a staging copy

1. Activate the Plus plugin and finish its store connection. Leave the current Paymob plugin,
   checkout configuration and callback URL unchanged. Keep staging credentials separate from
   production and disable delivery of real customer notifications on staging.
2. Unlock Plus as the account owner and open **Paymob**. A gateway listed by WooCommerce can be
   disabled at checkout. The tab distinguishes installed, active, enabled, and an identifiable
   test or live mode. Unknown denotes insufficient or conflicting configuration.
3. For optional provider checks, define the following constants in the WordPress server
   configuration before WordPress starts. Load values from the host's secret store. Never add
   these values to frontend configuration, client requests, issues or source control.

| WordPress constant | Purpose |
| --- | --- |
| `WOO_OPS_PAYMOB_INTEGRATIONS` | Comma-separated positive numeric Paymob integration IDs used only for this store. Required for either optional check. |
| `WOO_OPS_PAYMOB_API_KEY` | Paymob Egypt API credential for manual transaction inquiry. |
| `WOO_OPS_PAYMOB_HMAC_SECRET` | Secret for observing verified processed transaction callbacks received by this WordPress installation. |

4. On a test store use **Check connection and refresh**. With neither optional check enabled, the
   tab can still show synchronized order data and gateway diagnostics. If a test transaction is
   available, verify that its order currency, amount and payment reference align. Use the exact
   numeric transaction ID for a direct check. The inquiry must match a configured integration ID.
5. Refresh to import up to 100 verified observations in sequence. Use **Sync next batch** if
   additional events remain. A callback can be captured only when it reaches this WordPress
   installation after activation and runs through the WordPress loading hook. The observer reads
   the signed fields of the processed POST and never replaces the provider's callback handler.

## Confirming a payment

Install the updated Plus plugin, configure `WOO_OPS_PAYMOB_API_KEY` and
`WOO_OPS_PAYMOB_INTEGRATIONS` on the WordPress server, then open **Transaction details** and
select **Check with Paymob**. You can also enter a numeric Paymob transaction ID above the
filters. Run a new inquiry when you need an updated refund or settlement status.

- **Confirmed Paymob payments after refunds** includes live direct inquiries for paid or
  refunded charges. It subtracts known refunds per transaction before grouping by transaction
  currency. A full refund shows zero. A dash means no confirmed amount is available. Pending
  authorizations, failed or voided payments, tests, duplicates and unknown refund amounts are
  excluded. The measure is before gateway fees. Check discrepancies separately, including any
  confirmed payment without a corresponding Woo order.
- **Paymob settlement status** reflects the provider's `is_settled` field for that live
  transaction. **Paymob settlement amount** uses `settlement_amount_cents_int` only if the
  provider marks the transaction settled and supplies a usable amount. A missing value stays
  unknown. Verify the actual bank deposit against the bank statement.
- The transaction mode comes from `is_live` on the provider response. The gateway's current
  mode cannot identify historical payments. Signed callbacks still confirm payment events,
  but their signature excludes the mode and settlement fields. The report shows these as
  unknown until a direct inquiry confirms them. A later refund or void notification can change
  a previous confirmation. Recheck that transaction before counting it.
- The expanded **All records** section includes historical Woo records and tests. The main
  figures use only the confirmed subset for each currency and selected filters.

## Reading the report

- The order snapshot must contain a Paymob method identifier or title. Only a numeric
  WooCommerce `transaction_id` can establish a provider match. Missing references, repeated
  references and unmatched transactions remain visible. No association by amount alone.
- Dates and inclusive day filters use UTC. The transaction creation date has priority, followed
  by the Woo payment date or order creation date. A Woo order in processing without a payment
  timestamp is not proof of payment.
- **Order only** means that even a Woo-paid order has no matched provider confirmation.
  Filter by **Verified callback** or **Direct inquiry** to isolate the provider-backed rows.
  The list reflects observed transactions plus synchronized orders. It cannot enumerate the
  merchant's full Paymob history.
- Counts, rates and money totals follow the selected filters. Paid and failed percentages use
  the total number of displayed records across all pages in each currency. Refunded records
  have their own count. Gross includes paid and refunded amounts before refunds. Monetary totals
  exclude duplicate references. Signed callback fields do not include a reliable refund amount.
  The report flags unknown refund values and leaves them out of refund totals. A direct inquiry
  can supply a partial or full refund amount.
- The report compares Woo records with gateway facts. It is independent of balances, Paymob
  transfers to a bank and finance entries.

## API contract

The OPS base is `/api/v1/woo-plus/paymob`. Owner access, an unlocked Plus session and the
configured store are required. POST requests require the session CSRF token. Error responses
omit provider bodies and credentials.

| Method and suffix | Inputs and output |
| --- | --- |
| GET `/status` | Gateway state, available checks, last Woo payment, verified payment, callback and verification timestamps |
| GET `/transactions` | Up to 40 rows and a cursor, with totals for the entire filtered result per currency |
| GET `/export` | Same filters without cursor. Private XLSX download up to 3,000 rows. HTTP 422 requests narrower filters. |
| POST `/sync` | Empty JSON object. Returns imported batch size and whether more events are available. |
| POST `/inquire` | JSON object with a numeric string `transactionId`. Returns the allowlisted provider observation. |

Filters include `search`, `transactionId`, `source`, `mode`, `method`, `currency`, `status`,
`match`, `from`, and `to`. Use calendar dates in YYYY-MM-DD format. Only the transaction
list accepts an opaque `cursor`. The Plus bridge authenticates GET `/paymob/status`,
POST `/paymob/events` with a numeric `since`, and POST `/paymob/inquire` with the same
transaction ID under `codzhubwooplus/v1`.

The mode filter accepts `live`, `test` and `unknown`. Transaction rows include `receivedMinor`,
`mode`, `settlement` and `settlementMinor`. The workbook includes corresponding columns.
Monetary fields in API results are strings in minor units or null when unknown. The totals
`received` and `settled` cover all filtered pages per currency. Both `/inquire` and non-empty
`/sync` responses include the latest verification timestamps.

## Storage and rollback

SQLite migration 36 adds three nullable columns to `plus_paymob`. Existing observations
keep their original status with unknown transaction mode and settlement until rechecked.
Back up the database before deploying. Older Plus bridges can continue reporting historical
and gateway data while the additional fields remain unknown.

Plus activation creates the WordPress `codzhub_paymob_events` table with the site's configured
prefix. It stores a fingerprint, minimal payment observations and timestamps. OPS stores
observations in `plus_paymob`, keyed by account, store connection and transaction. Both tables
contain operational payment references. Apply your organization's protected backup and retention
procedures. Raw callbacks, customer details, PANs and API credentials are excluded from the new
tables.

To stop direct checks or passive observation, remove the corresponding optional constant on
the WordPress server. To revert Plus, follow the release rollback instructions, retain the data
tables for recovery and keep the original gateway active. Reconcile the last observed sequence
after restoring a database snapshot. Avoid resetting the WordPress sequence independently of
OPS.

## Provider references

- [API authentication](https://developers.paymob.com/paymob-docs/developers/authentication-request-generate-auth-token-1)
- [Transaction inquiry by ID](https://developers.paymob.com/paymob-docs/developers/transaction-inquiry-apis/by-transaction-id)
- [Transaction callbacks](https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/transaction-callbacks)
- [HMAC verification](https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/hmac)
