# Manual Excel import and separate manual analytics

Manual orders now provide **Import manual orders from Excel**. The dialog downloads a blank Arabic
XLSX template, accepts a filled workbook, shows validation issues and a preview, and requires an
explicit confirmation before saving. A second worksheet explains the required fields and examples;
example orders are never included in the data worksheet.

Repeat an order reference for each product row in that order. The first row supplies customer name,
phone, governorate, and address; later rows may repeat identical customer/shipping information or
leave it blank. Every row needs an existing unambiguous product/variation SKU and a positive integer
quantity. Phone, SKU, and references use text formatting to preserve leading zeros. Prices come from
the local synchronized catalog, taxes use the existing store tax engine, and shipping defaults to
the local Woo rate for the governorate. An explicit shipping amount must satisfy the existing tax
and shipping rules. A changed price/tax policy or stale tax settings requires a fresh preview.

The limits are 2 MiB compressed, 16 MiB actually inflated, 200 orders, 1000 product rows, and 500
lines within an order. ZIP entries, actual inflated sizes, worksheet dimensions/cell counts,
shared strings/styles, and worksheet count are bounded before ExcelJS loads the file. Formulas,
non-primitive cell values, numeric phone cells, embedded objects, media, and external-link packages
are rejected. Uploads require session authentication, CSRF, and order-write permission, and are
limited to ten previews per account per minute. No workbook is fetched from a remote URL.

No order is created during validation. A valid preview stores an account-scoped immutable normalized
snapshot for one hour. Identical previews reuse their identity. At most twenty uncommitted previews
can be active; expired drafts are removed on a subsequent valid preview. Raw workbooks are not
retained. Preview snapshots and row/customer data are never written to logs or audit summaries.

Confirmation queues a durable `manual.import` job. Each order and its import-reference link commit
in one SQLite transaction. Unique account/reference keys, snapshot-based jobs and per-order progress
make duplicate clicks and process restarts safe. If another import already used a reference it is
reported rather than creating another order. Existing orders are never updated by an upload.

The worker checks the initiating user's current write access on every order, yields to the event loop
between orders, uses the existing retry/dead-letter machinery, and supports cancellation. Cancellation
stops remaining orders; committed orders remain available with their generated `MAN-` numbers in the
preview. Closing the dialog does not cancel the worker. The last import ID is stored locally, scoped
to the signed-in account, so its progress can be reopened after a refresh. The preview lists up to
twenty orders and their saved numbers; API responses contain all bounded preview orders.

Imported orders start as **confirmed**, including rows still queued from a preview created before
this change. Transfer proof is optional and each import still records its transfer payment as
pending. Orders use `origin=manual`, `syncPolicy=never`, and `inventoryPolicy=ignore`.
An account reset also clears import snapshots and reference mappings. A completed import queues a
manual-only analytics rebuild; stopping a partial import also refreshes manual metrics.

## API

- `POST /api/v1/manual-orders`: creates a confirmed manual order.
- `PATCH /api/v1/manual-orders/:orderId`: accepts `localStatus` of `confirmed` or `cancelled`
  with the current order version. A status-only change preserves the payment, items and totals.
- `GET /api/v1/manual-orders/imports/template`: authenticated order writers download the cached blank XLSX.
- `POST /api/v1/manual-orders/imports/preview`: XLSX bytes with MIME
  `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`; returns `{ issues, batch }`.
  Invalid rows produce no batch, with physical Excel row numbers and column keys.
- `GET /api/v1/manual-orders/imports/:id`: account-scoped status, counts, preview totals, and saved order numbers.
- `POST /api/v1/manual-orders/imports/:id/commit`: CSRF protected, returns HTTP 202 and the idempotent job status.
- `POST /api/v1/manual-orders/imports/:id/cancel`: CSRF protected, stops unprocessed orders.

Migration 28 adds import snapshots and account-scoped reference mappings, without scanning or
rewriting existing orders. Orders and their reference mappings are protected by composite account
foreign keys. Existing export and invoice formats continue to use the ordinary manual orders.
An account/SKU index on active catalog records avoids scanning the product catalog for every row.
Migration 30 maps existing manual workflow statuses to `confirmed` or `cancelled` and queues a
manual analytics rebuild for affected accounts. It preserves recorded payment and receipt data.

## Analytics

The existing analytics screen now has separate **WooCommerce** and **Manual orders** tabs. Both use
the same metrics, cards, timeseries, product/category/customer/governorate/payment/shipping breakdowns,
money formatting, date filters, and cost coverage. Manual status filters and breakdowns use local
order statuses. `/analytics?source=manual` persists the manual tab across refreshes and is also linked
from the manual orders screen. Resetting filters retains the selected source. Source changes invalidate
older in-flight responses, including rebuild polling, so a slow Woo response cannot replace manual data.
Rebuilds restrict the order query to the selected source and currency. Manual category breakdowns
read missing classifications from the local product catalog, cached once per product in a rebuild;
they do not mutate saved orders. Rebuild freshness is scoped to the selected source as well.

Analytics rebuild progress is available through account-scoped
`GET /api/v1/analytics/rebuilds/:jobId`; it only returns analytics jobs and respects analytics-view
permission, without granting access to unrelated operational jobs. Rebuild creation still requires
analytics-write permission. Revenue recognition, exclusions, refund and profit calculations are the
existing analytics rules; importing an order does not fabricate payment or profit data.
