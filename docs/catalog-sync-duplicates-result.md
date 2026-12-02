# Catalog and order list duplicates

## Outcome

Catalog pages and the manual-order product picker merge overlapping responses by the stored
record ID. The catalog cancels an older load when a new filter is applied. Order pagination also
merges rows by ID and stops when the response repeats its cursor.

## Acceptance evidence

- SQLite already enforces one catalog record per account, connection, kind and Woo ID. The page
  checkpoint now counts unique rows within a response and commits the upsert and cursor together.
- A full product scan follows Woo's pagination, including short intermediate pages. After a complete
  scan in stable Woo ID order, local products and variations absent from that connection's scan are
  marked removed. The existing records remain available for diagnostics and can reappear after a later
  sync. The operation uses account and connection predicates and does not modify orders or Woo data.
- A failed scan can resume at its saved page. Repeated or inconsistent pages, missing pagination
  evidence and mismatched variation references prevent cleanup for that run. Distinct product and
  variation IDs remain distinct even if names match or a SKU is missing.
- The sync integration fixture reproduces an old product and variation, a repeated page, an interrupted
  scan, and a successful retry. The browser fixture repeats the same product ID across two pages.

## Validation

- Connector product contracts, catalog repository tests, sync integration and catalog HTTP tests.
- Manual-order browser suite including catalog filtering with an overlapping page.
- Affected TypeScript checks, formatting, style contract and secret scan.

## Rollout

The first successful full catalog sync after deployment can retire the existing stale rows. An
orders-only poll does not sweep the catalog. No database migration or separate live data operation
is required. Production catalog contents were not inspected during local testing.
