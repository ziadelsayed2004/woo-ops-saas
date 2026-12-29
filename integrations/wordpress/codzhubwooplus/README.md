# CodzHub Woo Plus 1.0.3

This bridge receives authorized store management commands from OPS. Install the release ZIP only on a disposable store for review. Keep the regular WooCommerce connector and its read-only key unchanged.

## Installation and migration

1. Back up the database and uploads. Use WordPress with WooCommerce, PHP 7.4+ meeting both applications' requirements, a JPEG/PNG/WebP image editor and standard wpdb with InnoDB. Ensure the server forwards Authorization to PHP over HTTPS. Exclude the bridge routes from proxy caches.
2. Activate CodzHub Woo Plus. Open WooCommerce > CodzHub Woo Plus as an administrator over HTTPS and choose Generate pairing key. Copy the key immediately into the matching store in OPS under Store management > Connection. Only a SHA-256 digest is stored in the non-autoloaded WordPress option codzhub_plus_token_sha256. Replacing the key invalidates existing connections immediately. Never put the key in a URL, chat or source code.
3. If the original Woo OPS stock movements plugin is active, it continues serving its routes. Check both health routes with their respective credentials. During the overlap, Plus reports LEGACY_INVENTORY_ACTIVE.
4. Check authorSource and brandSource. The bridge uses an existing matching product taxonomy, or registers a private product_author or product_brand if none matches. For ambiguous or custom mappings set WOO_OPS_AUTHOR_TAXONOMY and WOO_OPS_BRAND_TAXONOMY to distinct registered product taxonomy slugs. Check the storefront uses those same terms before editing.
5. Deactivate the old movements plugin and repeat both checks. Verify a prior movement by its ID. The bundled implementation uses the existing inventory token, namespace and receipt table. Keep the old plugin available for rollback.

## Server configuration

If WOO_OPS_PLUS_TOKEN is already defined in wp-config.php, it overrides key generation and any saved digest even when its value is invalid. Use a distinct random 64-character hexadecimal secret. Keep WOO_OPS_INVENTORY_TOKEN separate. The administrator can either pair in OPS or use the existing WOO_OPS_PLUS_ACCOUNT_ID, WOO_OPS_PLUS_STORE_URL and WOO_OPS_PLUS_TOKEN environment variables. The settings page requires manage_options and manage_woocommerce. A previously generated key becomes active again if the constant is removed, so replace it immediately if needed.

## API

Use Bearer authentication on /wp-json/codzhubwooplus/v1. WordPress also supports /?rest_route=/codzhubwooplus/v1/health with plain permalinks.

- GET /health, /overview, /shipping-classes
- GET /products, /categories, /authors, /brands, /media and each collection followed by /{id}. Lists accept page, perPage (1 to 50) and search. Products support status, stockStatus, categoryId, authorId, brandId and sort (newest, oldest, name).
- POST to a collection with JSON containing operationId (lowercase UUID) and data. Use the full editor payload and send id and version on every edit. Pass imageIds, categoryIds, authorIds and brandIds as ordered lists of numeric IDs for products. Use imageId for individual images. Send filename, base64 and alt for an image upload, with a 4 MiB decoded limit. Send id, version and alt for an alt edit.
- For deletion, read the item detail and POST to the same collection with a fresh operationId and exactly `{"id":42,"version":"<version from detail>","action":"delete"}` in data. Success returns `{"id":42,"deleted":true}`. Version 1.0.2 rejects this command. Upgrading in place preserves the pairing and receipt table.
- GET /operations/{operationId} recovers the committed receipt. Retry the identical request with its original operationId after an uncertain response. A 409 conflict requires a fresh review of the item or request identity.
- GET /mirror/{id} supplies a filtered product snapshot with variation details for local reconciliation.
- With the Paymob module, GET /paymob/status, POST /paymob/events and POST /paymob/inquire provide payment diagnostics.
- The independent /wp-json/woo-ops-inventory/v1 routes use the inventory credential.

Product writes support simple and variable types. Existing variations cannot be silently dropped. New managed items start at zero. Existing stock ownership and quantities are preserved on edit. Use explicit stock movements for receipts and withdrawals. The media library includes unparented and product or variation JPEG, PNG and WebP attachments. Resolve unsupported existing images in WordPress before editing the product.

## Deletion safeguards

- Products and their variations go to WordPress Trash. Restore them in WooCommerce before the store's retention period ends. If Trash is disabled, the command fails with `TRASH_DISABLED`.
- Categories, brands and authors are product taxonomy terms. Deletion permanently removes the term. The bridge rejects default terms (`DEFAULT_TERM`) and terms with children, menu links or assignments, including draft and trashed products (`TERM_IN_USE`). Reassign or remove those links first.
- Image deletion permanently removes the attachment and requests removal of its files. The bridge checks covers, galleries, term thumbnails, common content embeds, menu links and site identity settings (`MEDIA_IN_USE`). Check custom fields, page builders, third-party storage and external links yourself before confirming. Keep a backup. File removal starts after the database commits the receipt, so an interruption or filesystem error can leave orphaned uploads.
- On `STALE_VERSION`, reload and review the current item. On `DELETE_REJECTED`, inspect WordPress and WooCommerce hooks. Avoid simultaneous edits in other tools during a deletion.

## Rollback

Pause new OPS commands and reconcile uncertain receipts before switching. Reactivate the previous stock plugin, verify its health, deactivate Plus, then remove or rotate its dedicated credential. Keep receipt tables for reconciliation. Deactivation leaves saved WooCommerce changes and uploads intact. Revert catalog changes through reviewed edits or a coordinated backup restore. Review side effects from third-party Woo hooks separately. Never replay a movement with a new ID solely because a response was lost.
