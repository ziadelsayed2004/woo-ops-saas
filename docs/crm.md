# Customer CRM

CRM is an independent CodzHub WOO plan at **$75 monthly or $600 yearly**. There is no lifetime tier.
The free customer list, follow-up reports and downloads remain available outside CRM. Opening CRM
does not open Finance, Store management or Stock management. No messaging provider, payment service
or new WordPress plugin is required.

## Activation and access

Choose **Try for free** to explore CRM with blurred sample data. The preview never loads customer
records. Trying an action opens the plan options.

Open **CRM → View plans** to start a WhatsApp subscription request. The operator sends the message
manually. There is no automatic billing or subscription renewal. As with the other plans, provision
the shared six-digit server PIN with `WOO_OPS_FINANCE_PIN`. Choose a private value before deployment.
Never put the PIN in client configuration or share it with a messaging provider.

Sign in and unlock **CRM** separately. Its grant is bound to the tenant, operator and login session.
It expires after 15 minutes of CRM inactivity, on explicit lock or on server restart. A shared PIN
attempt limit protects the unlock flow. Grants are in process, so use the existing single-server
deployment or sticky sessions. Schema migration 38 runs on startup. Use persistent, private storage
for the database and job files. Make a backup before migrating.

| Task                                                                     | Access needed in addition to the PIN                                          |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| View customers, reports and saved audiences                              | `customers:read`                                                              |
| Open the original order from the timeline                                | `orders:read`                                                                 |
| Edit profiles, save filters, follow up and redeem points                 | Non-viewer with customer read and write access                                |
| Reassign another operator's customer, restore contact or configure rules | Account owner                                                                 |
| Request, list, download or delete a CRM file                             | Non-viewer with `customers:read` and `exports:write`, original requester only |

## Daily workflow

1. **Find customers.** Search by name, phone or email. Combine segment, channel, governorate, tag,
   assignment and follow-up filters. Save a named audience to rerun it against current data.
2. **Target a book.** For a second-term campaign, enter the first term's SKU under purchased and
   the second term's SKU under missing. Narrow the audience by teacher, grade or subject. For
   restocks, search for a currently available book with past unfulfilled interest and no later
   purchase. This is a signal from order history, not a recorded waitlist subscription.
3. **Review a profile.** Check both sources, net purchases and averages by currency, purchased
   books, last purchase, addresses, phones and the order and contact timeline. Confirm educational
   information inferred from book names and catalog data. Record grade, track, subjects, teachers
   and guardian. Explicit education fields take precedence over inferred targeting.
4. **Follow up.** Claim an unassigned customer or have the owner assign a teammate. Save the next
   follow-up, tags, notes and outcomes. Filter by overdue to see reminders in the workspace.
   Refresh on an edit conflict. The saved revision prevents a second operator overwriting the first.
5. **Contact.** Pick a book, preview the template with `{{name}}` and `{{book}}`, and open the
   WhatsApp conversation. The operator decides whether to send and records the outcome separately.
   Mark refusals on the profile. Normalized shared phone numbers are excluded too. An available
   number alone does not establish permission to contact a customer.
6. **Measure.** Choose a bounded date range to compare with the preceding equal-length window.
   Review first-time and repeat customers, repeat rate, top buyers, locations and attributed sales.
   The last qualifying logged call or WhatsApp contact receives credit for the first subsequent
   successful sale within the attribution window. Attribution represents a sequence of events,
   not proof the contact caused the purchase.
7. **Loyalty.** Points accrue from net lifetime spending in the configured currency. Record a
   redemption with a note such as a discount reference. This creates a local ledger entry and
   does not issue coupons or modify WooCommerce or manual orders. Changing the rate or currency
   recalculates earned points against history. Existing redemptions remain recorded.

## Defaults and calculation rules

The owner can edit the thresholds and default message. Defaults use EGP, one point per EGP 10
and a 14-day attribution window. Segments can overlap.

| Segment      | Default rule                                                                                 |
| ------------ | -------------------------------------------------------------------------------------------- |
| VIP          | Net lifetime spend of at least EGP 5,000                                                     |
| Loyal        | At least three purchases                                                                     |
| New          | First purchase within the last 30 days                                                       |
| Inactive     | At least 60 days since last purchase                                                         |
| Recovery     | Failed or cancelled order without a later purchase, with zero days meaning no lookback limit |
| Needs review | At least two cancellations, failures or returns                                              |

CRM reads local synchronized WooCommerce orders and local manual orders. Processing and completed
WooCommerce orders and confirmed manual orders contribute to purchases, net of refunds. Values
remain separate by currency. Reporting dates use UTC. A source filter selects customers by their
orders while profiles retain both channels. Identity matching prefers registered WooCommerce
identity, then email, then unambiguous phone matches. Ambiguous contacts may have separate profiles.

## Private exports

Choose all matching customers, a positive count in the current sort order or a selection of up to
10,000 customer keys per request. All-results exports are independent of screen pagination.
XLSX contains follow-up details and splits at 1,048,575 data rows per worksheet. The provider CSV
contains name, normalized phone and prepared message, deduplicated by phone. Upload it manually
to a provider of your choice. Downloaded files contain private customer information.

The job queue generates files from snapshots. The existing 100 MiB file limit applies. Narrow
large audiences if needed. CRM rechecks opt-outs, including shared phone numbers, before releasing
a file. If access to a previous file is blocked by a later refusal, create a fresh export. Previously
downloaded copies cannot be recalled. Delete outdated copies at the destination too.

## HTTP contract

The base path is `/api/v1/crm`. Use the authenticated session and `x-csrf-token` for mutations,
including POST searches. The server derives the account and actor. Shared request schemas live in
`packages/contracts/src/crm.ts`. Money is expressed in integer minor units and timestamps in UTC.

| Method and suffix                              | Purpose                                                                                                                      |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| GET /status, POST /unlock, POST /lock          | Check session grant, verify six-digit PIN or revoke access                                                                   |
| GET /config, PUT /settings                     | Load team, audiences and settings or replace owner settings                                                                  |
| POST /segments, DELETE /segments/:id           | Save a named filter or remove it                                                                                             |
| POST /search                                   | Filter, limit up to 100 and optional cursor. Returns customer rows and aggregate reports                                     |
| GET /customers/:key                            | Load the customer and timeline                                                                                               |
| POST /customers/:key                           | Save revision, profile, unique requestId and action (update, note, call, whatsapp or redeem)                                 |
| POST /exports                                  | Queue XLSX or CSV with filter, optional count or keys, locale, message template, book and unique requestId. Returns HTTP 202 |
| GET /exports, GET /exports/:id                 | Page through private history or check job status                                                                             |
| GET /exports/:id/download, DELETE /exports/:id | Download a ready file or remove it                                                                                           |

Reuse the same request UUID only when retrying the same action. Unlock again on `CRM_LOCKED`.
Reload the profile and reconcile changes on `CRM_CONFLICT`.
