# Finance V2

Finance uses the existing owner-only finance PIN. All booking and reporting operate on local data.
The owner chooses the company collection account, Paymob clearing account and Paymob bank account
for each currency, then reviews and activates the opening balances. Payment method rules redirect
other collections to a selected account of the same currency. V1 entries and exports stay in the
read-only archive after activation starts.

Opening balances include eligible historical WooCommerce orders and manual sales, net of known
refunds. Historical Paymob balances are initially assumed deposited in the bank. Use a Paymob
reclassification on an individual historical order to move any unreceived amount from the bank to
clearing. Paymob batches move posted order allocations out of clearing and into the bank. Signed
fees and differences determine the net deposit. New local manual orders enter the configured
collection account on creation, including orders waiting for payment proof. WooCommerce orders
enter finance once when the local order first reaches Processing or is first seen as Completed.
The WooCommerce connector remains read-only.

An order credit reduces reported sales. The payout moves cash when paid and is capped by the
unpaid credit on the chosen order. An operator recording a manual refund can record its full cash payout in the same transaction. Payroll, owner draws, transfers and regular expenses are posted
locally. Posted entries use dated reversals for corrections. Posting a movement that would leave
an account with a negative balance requires a reason. Combined cash balances exclude Paymob funds
still held in clearing. Balances and all movement totals are separated by currency.

## Durability

- Migrations 30–32 add the new ledger, source snapshots, order outbox and private report references.
- Activation freezes the eligible historical snapshot and the background queue posts it in bounded
  transactions. The projection job can resume with the same account and ledger after a restart.
- The order outbox captures the first qualifying order values and later WooCommerce refund
  changes. Input changes that would rewrite a posted amount are surfaced for review.
- The finance API uses `/api/v1/finance/v2`. `setup`, `overview`, `overview/breakdown`, `entries`,
  `sales` and `refunds` provide scoped reads. The owner can set routing, preview and start opening,
  preview movements, create drafts, post, discard and reverse them. Lists use cursor pagination.
- Report creation at `POST /api/v1/finance/v2/reports` queues the requested filtered workbook.
  Status and download are PIN-protected. The worker snapshots the matching rows before generation
  and writes the completed file to private storage. Narrow the period for reports above 10,000 rows.
