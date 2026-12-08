# Woo Ops Stock Movements

This optional WordPress plugin receives specifically authorized stock receipts and withdrawals from CodzHub OPS. It uses WooCommerce's stock quantity, ownership, reservation, and stock-status behavior.

## Connect a store

1. In WordPress, go to **Plugins → Add New Plugin → Upload Plugin**. Upload the ZIP containing the `woo-ops-stock-movements` folder and activate it. Activation creates the movement receipt table.
2. Generate a random 64-character hexadecimal token for this store. Set it as the `WOO_OPS_INVENTORY_TOKEN` constant in WordPress's `wp-config.php` and as the `WOO_OPS_INVENTORY_TOKEN` environment variable on the OPS server.
3. Set `WOO_OPS_INVENTORY_STORE_URL` on OPS to the exact HTTPS base URL of the active WooCommerce connection. Include the installation path when WordPress is in a subdirectory, as in `https://store.example/shop`. Restart OPS and check the connection. Ensure the web server forwards the `Authorization` header to WordPress.

WooCommerce stock management must be enabled. A movement can adjust a simple product, a variable product with managed stock, or a variation whose stock is managed directly or by its parent. The store must use native WooCommerce product storage and InnoDB for the tables checked by the health endpoint. Activate the plugin on each store that needs its own receipt table.

## REST API

The namespace is `woo-ops-inventory/v1`. Send the store token in the `Authorization: Bearer <token>` header.

Authenticated health checks that fail a WordPress/WooCommerce compatibility check return `INVENTORY_NOT_READY` with a `data.reason` indicating missing WooCommerce inventory functions, disabled global stock management, unsupported storage, or missing transactional tables.

| Method and route | Result |
| --- | --- |
| `GET /health` | Reports whether the connector can handle native stock writes and returns the plugin version. |
| `POST /movements` | Accepts a UUID `movementId`, a `kind` of `receipt` or `withdrawal`, up to 50 `lines` of `{productId, quantity}`, and an optional `reason`. |
| `GET /movements/<movementId>` | Returns the committed movement result, or 404 when there is no committed receipt for that ID. |

Use positive whole-unit quantities up to 100,000 per line. `productId` is the WooCommerce product or variation ID resolved by OPS and can appear once per batch. The result reports the stock owner, quantities before and after, and stock statuses for each requested line. Distinct products or variations sharing one stock owner report that owner's total change.

A withdrawal checks the real stock and existing checkout reservations. The entire batch and its receipt commit together. If a response is lost, repeat the same body with the same UUID or fetch the receipt before deciding whether it succeeded. Reusing a committed UUID with changed details returns 409. Keep receipts when deactivating or upgrading so existing requests can still be reconciled.
