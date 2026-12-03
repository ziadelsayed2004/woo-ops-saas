# UI and Interaction Specification

## Navigation

Primary navigation:

- Overview
- Orders
- Manual orders
- Exports
- Documents
- Analytics
- Connections
- Settings

Organization switcher is globally visible. Store and timezone context are explicit. Sync health is
visible without blocking normal order work. The workspace content scrolls beneath the header.
The navigation list scrolls independently on shorter screens and keeps its brand and footer visible.

## Orders workspace

The default layout contains:

1. Search field with typed suggestions.
2. Saved-view selector.
3. Filter builder with compact active-filter chips.
4. Source/store/status/export quick filters.
5. Virtualized data grid.
6. Persistent selection/action bar.
7. Right-side order preview drawer; full detail remains a route.

The grid never loads the complete dataset into the browser. Selection supports two modes:

- Explicit IDs.
- Entire query snapshot with explicit exclusions.

When the user chooses “select all matching,” show the exact query timestamp and an estimate. Before
any action, resolve a current count on the server and explain whether new orders arriving after the
snapshot are included. Default behavior excludes later arrivals.

## Bulk action safety

- Destructive or history-changing actions require confirmation and an audit reason.
- Preview count, stores, currencies, and warnings before enqueue.
- Progress drawer shows queued, running, succeeded, failed, cancelled, and partial states.
- Per-order failures are downloadable and retryable.
- Never display a control that implies the SaaS can mutate a remote platform.

## Order detail hierarchy

Header: order number, origin badge, remote status, local status, export state, totals, store, dates.

Tabs:

- Summary
- Items
- Customer and addresses
- Payment, shipping, tax, fees, refunds
- Local workflow
- Exports and documents
- Sync timeline
- Audit
- Raw source data, restricted

Remote facts and local operational data use distinct visual labels and explanatory tooltips.

## Manual order form

The manual orders tab shares the order grid, search, saved filters, cursor pagination, selection,
detail drawer and export/print dialog with imported orders. It displays local status instead of
platform status and omits the Woo export-status column. Excel and shipping sheets use the same
Arabic column layout as Woo orders; the manual order number and local status come from the saved
local snapshot. Manual orders start as confirmed and can be cancelled from order details. Both
states show attached transfer proof in the payment detail tab when it is available.

Sections follow the same structure as imported order detail. Selecting a synced product creates a
snapshot and explicitly states that remote stock will not change. Free-form lines require name,
quantity, unit price, tax policy, and optionally unit cost/SKU.

Before save, show totals and the permanent “local only” guarantee.

New web manual orders show a read-only, automatically calculated tax field and an authoritative
debounced local total preview. City/postcode fields support location-specific store rates. The
policy hint explains included/excluded prices (and untaxed local operating fees), or explicitly
disabled taxes. Missing, stale or inaccessible store settings prevent save and link to connection
synchronization. The server recalculates on creation. Existing orders retain their saved tax and
policy snapshot; confirmation or a later store sync must not change their totals.

## Export builder

- Start from a saved profile or blank profile.
- Choose row model, columns, labels, formats, transforms, defaults, and validations.
- Drag to reorder.
- Preview sanitized sample rows.
- Validate required carrier fields before enqueue.
- Show exported state implications before running.

The standard order and shipping XLSX presets use a single Arabic `الاسم بالكامل` column in place
of separate first/last name columns. Order sheets join billing name parts and shipping sheets join
recipient name parts, trimming excess whitespace. Manual orders use the same presets. A missing
part is omitted without inventing a name. New preset versions do not rewrite historical files or
custom profiles that intentionally retain the legacy name columns.

## Documents and printing

- Template editor uses safe tokens and a side-by-side preview.
- Physical-size selector: A4, A5, 80mm roll, 100x150mm label.
- Print preview includes page count and detects overflow.
- Browser print instructions are concise; generated PDF remains the source of truth.
- Batch generation is shown as a durable progress table with queued, running, completed,
  partial, failed, and cancelled states; each row exposes processed, succeeded, and failed counts.
- Batch details list private per-order PDFs, merged PDF, ZIP, and manifest downloads. Successful
  documents remain available after an individual order fails, and failed items have a retry action.
- Download controls use authenticated account-scoped routes; no artifact is rendered as a public URL.
- Legal invoice wording and numbering remain disabled until the local policy records an explicit
  external approval reference; the UI does not claim tax or legal compliance.

## Finance workspace

The lock screen presents a masked six-digit PIN with visible entry and validation states. The
authenticated owner can open a free sample workspace from this screen. Sample actions open plan
options and WhatsApp checkout. The preview uses local sample values and opens no finance session.

An unlocked finance workspace shows the all-time sales balance by currency and actions for accounts,
income, expenses, transfers and settlement review. The sales balance uses net WooCommerce and confirmed
manual sales less posted spending. A separate gateway card lets the owner record total collections per
currency up to net WooCommerce sales. Period filters apply to the reports below these cards. Detailed
metrics, ledger balances and category totals have separate sections. Money uses Western digits,
comma-separated thousands and two decimal places.

The selected section is highlighted inside the horizontal tab strip. Tables contain their own
horizontal scrolling on narrow screens. The finance navigation outline honors reduced-motion
preferences.

## Accessibility and RTL

- All actions have visible names and keyboard shortcuts must be discoverable.
- Focus returns predictably after dialogs and drawers.
- Color never communicates status alone.
- Arabic layout mirrors navigation and forms but order numbers, SKUs, phone numbers, and currency
  tokens retain readable direction isolation.
- Thermal templates must be tested with Arabic shaping and embedded fonts.
