<?php
/**
 * Plugin Name: Woo Ops Stock Movements
 * Description: Apply explicitly approved stock receipts and withdrawals from CodzHub OPS.
 * Version: 1.0.1
 * Requires Plugins: woocommerce
 * Requires PHP: 7.4
 * Author: Woo Ops
 * License: GPL-2.0-or-later
 */

defined( 'ABSPATH' ) || exit;

final class Woo_Ops_Inventory_Error extends RuntimeException {
	public $error_code;
	public $product_id;
	public $reason;

	public function __construct( string $error_code, string $message, int $status, ?int $product_id = null, ?string $reason = null ) {
		parent::__construct( $message, $status );
		$this->error_code = $error_code;
		$this->product_id = $product_id;
		$this->reason     = $reason;
	}
}

final class Woo_Ops_Stock_Movements {
	private const API = 'woo-ops-inventory/v1';
	private const VERSION = '1.0.1';
	private const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
	private const MAX_STOCK = 9007199254740991;
	private const MAX_LINES = 50;
	private const MAX_QUANTITY = 100000;

	private static function table(): string {
		global $wpdb;
		return $wpdb->prefix . 'woo_ops_stock_movements';
	}

	public static function install(): void {
		global $wpdb;
		require_once ABSPATH . 'wp-admin/includes/upgrade.php';
		$table   = self::table();
		$collate = $wpdb->get_charset_collate();
		dbDelta(
			"CREATE TABLE $table (
				movement_id char(36) NOT NULL,
				request_hash char(64) NOT NULL,
				result_json longtext,
				created_at datetime NOT NULL,
				PRIMARY KEY  (movement_id)
			) ENGINE=InnoDB $collate;"
		);
	}

	public static function routes(): void {
		$permission = array( self::class, 'authorize' );
		register_rest_route(
			self::API,
			'/health',
			array(
				'methods'             => WP_REST_Server::READABLE,
				'callback'            => array( self::class, 'health' ),
				'permission_callback' => $permission,
			)
		);
		register_rest_route(
			self::API,
			'/movements',
			array(
				'methods'             => WP_REST_Server::CREATABLE,
				'callback'            => array( self::class, 'create' ),
				'permission_callback' => $permission,
			)
		);
		register_rest_route(
			self::API,
			'/movements/(?P<movementId>' . self::UUID . ')',
			array(
				'methods'             => WP_REST_Server::READABLE,
				'callback'            => array( self::class, 'get' ),
				'permission_callback' => $permission,
			)
		);
	}

	public static function authorize( WP_REST_Request $request ) {
		$token = defined( 'WOO_OPS_INVENTORY_TOKEN' ) ? WOO_OPS_INVENTORY_TOKEN : '';
		if (
			is_string( $token ) && 1 === preg_match( '/^\S{32,512}$/D', $token )
			&& 1 === preg_match( '/^Bearer (\S{32,512})$/iD', (string) $request->get_header( 'authorization' ), $matches )
			&& hash_equals( $token, $matches[1] )
		) {
			return true;
		}
		return new WP_Error( 'INVENTORY_UNAUTHORIZED', 'Inventory authentication failed.', array( 'status' => 401 ) );
	}

	public static function no_cache( $response, $server, WP_REST_Request $request ) {
		if ( 0 === strpos( $request->get_route(), '/' . self::API . '/' ) ) {
			$response->header( 'Cache-Control', 'no-store, private' );
		}
		return $response;
	}

	private static function require_ready(): void {
		global $wpdb;
		if (
			! class_exists( 'WC_Data_Store' )
			|| ! function_exists( 'wc_get_held_stock_quantity' )
			|| ! function_exists( 'wc_update_product_stock' )
		) {
			throw self::readiness_failure( 'woocommerce_unavailable', 'WooCommerce inventory functions are unavailable.' );
		}
		if ( 'yes' !== get_option( 'woocommerce_manage_stock' ) ) {
			throw self::readiness_failure( 'stock_management_disabled', 'Enable stock management in WooCommerce settings.' );
		}
		if (
			'wpdb' !== get_class( $wpdb )
			|| 'WC_Product_Data_Store_CPT' !== WC_Data_Store::load( 'product' )->get_current_class_name()
		) {
			throw self::readiness_failure( 'unsupported_storage', 'Native WordPress database and WooCommerce product storage are required.' );
		}

		$tables = array(
			self::table(),
			$wpdb->posts,
			$wpdb->postmeta,
			$wpdb->options,
			$wpdb->term_relationships,
			$wpdb->term_taxonomy,
			$wpdb->prefix . 'wc_product_meta_lookup',
			$wpdb->prefix . 'wc_reserved_stock',
		);
		$order_util = '\Automattic\WooCommerce\Utilities\OrderUtil';
		if ( class_exists( $order_util ) && $order_util::custom_orders_table_usage_is_enabled() ) {
			$tables[] = $wpdb->prefix . 'wc_orders';
		}
		$slots = implode( ', ', array_fill( 0, count( $tables ), '%s' ) );
		$count = $wpdb->get_var(
			$wpdb->prepare(
				"SELECT COUNT(*) FROM information_schema.TABLES
				WHERE TABLE_SCHEMA = DATABASE() AND ENGINE = 'InnoDB' AND TABLE_NAME IN ($slots)",
				$tables
			)
		);
		if ( (int) $count !== count( $tables ) ) {
			throw self::readiness_failure( 'transactional_tables_unavailable', 'Inventory requires transactional WooCommerce tables.' );
		}
	}

	private static function readiness_failure( string $reason, string $message ): Woo_Ops_Inventory_Error {
		return new Woo_Ops_Inventory_Error( 'INVENTORY_NOT_READY', $message, 503, null, $reason );
	}

	private static function failure( Throwable $error ): WP_Error {
		if ( $error instanceof Woo_Ops_Inventory_Error ) {
			$data = array( 'status' => $error->getCode() );
			if ( null !== $error->product_id ) {
				$data['productId'] = $error->product_id;
			}
			if ( null !== $error->reason ) {
				$data['reason'] = $error->reason;
			}
			return new WP_Error( $error->error_code, $error->getMessage(), $data );
		}
		return new WP_Error( 'INVENTORY_WRITE_FAILED', 'Inventory is temporarily unavailable. Retry with the same movement ID.', array( 'status' => 503 ) );
	}

	public static function health() {
		try {
			self::require_ready();
			return array( 'ready' => true, 'version' => self::VERSION );
		} catch ( Throwable $error ) {
			return self::failure( $error );
		}
	}

	private static function read_movement( string $id, bool $lock = false ): ?array {
		global $wpdb;
		$table = self::table();
		$sql   = "SELECT request_hash, result_json FROM $table WHERE movement_id = %s";
		$row   = $wpdb->get_row( $wpdb->prepare( $sql . ( $lock ? ' FOR UPDATE' : '' ), $id ), ARRAY_A );
		if ( $wpdb->last_error ) {
			throw new RuntimeException( 'Inventory result read failed.' );
		}
		return $row;
	}

	public static function get( WP_REST_Request $request ) {
		try {
			$row = self::read_movement( strtolower( $request['movementId'] ) );
			if ( ! $row || null === $row['result_json'] ) {
				return new WP_Error( 'INVENTORY_MOVEMENT_NOT_FOUND', 'Inventory movement was not found.', array( 'status' => 404 ) );
			}
			return json_decode( $row['result_json'], true, 512, JSON_THROW_ON_ERROR );
		} catch ( Throwable $error ) {
			return self::failure( $error );
		}
	}

	private static function parse( WP_REST_Request $request ): array {
		$payload = $request->get_json_params();
		$error   = new Woo_Ops_Inventory_Error( 'INVENTORY_PAYLOAD_INVALID', 'Invalid inventory movement.', 422 );
		if ( ! is_array( $payload ) || array_diff( array_keys( $payload ), array( 'movementId', 'kind', 'lines', 'reason' ) ) ) {
			throw $error;
		}
		$id     = $payload['movementId'] ?? '';
		$kind   = $payload['kind'] ?? '';
		$lines  = $payload['lines'] ?? array();
		$reason = array_key_exists( 'reason', $payload ) ? $payload['reason'] : '';
		if (
			! is_string( $id ) || 1 !== preg_match( '/^' . self::UUID . '$/iD', $id )
			|| ! in_array( $kind, array( 'receipt', 'withdrawal' ), true )
			|| ! is_string( $reason ) || 1 !== preg_match( '/^.{0,500}$/usD', $reason )
			|| ! is_array( $lines ) || count( $lines ) < 1 || count( $lines ) > self::MAX_LINES
			|| array_keys( $lines ) !== range( 0, count( $lines ) - 1 )
		) {
			throw $error;
		}
		$normalized = array();
		$product_ids = array();
		foreach ( $lines as $line ) {
			if ( ! is_array( $line ) || array_diff( array_keys( $line ), array( 'productId', 'quantity' ) ) ) {
				throw $error;
			}
			$product_id = $line['productId'] ?? 0;
			$quantity   = $line['quantity'] ?? 0;
			if (
				! is_int( $product_id ) || $product_id < 1 || $product_id > self::MAX_STOCK
				|| ! is_int( $quantity ) || $quantity < 1 || $quantity > self::MAX_QUANTITY
			) {
				throw $error;
			}
			if ( isset( $product_ids[ $product_id ] ) ) {
				throw new Woo_Ops_Inventory_Error( 'INVENTORY_PAYLOAD_INVALID', 'An item can appear only once in a movement.', 422, $product_id );
			}
			$product_ids[ $product_id ] = true;
			$normalized[] = array( 'productId' => $product_id, 'quantity' => $quantity );
		}
		return array( 'movementId' => strtolower( $id ), 'kind' => $kind, 'lines' => $normalized, 'reason' => trim( $reason ) );
	}

	private static function query( string $sql ): int {
		global $wpdb;
		$result = $wpdb->query( $sql );
		if ( false === $result ) {
			throw new RuntimeException( 'Inventory database operation failed.' );
		}
		return (int) $result;
	}

	private static function integer_stock( $value, int $product_id ): int {
		if (
			! is_numeric( $value )
			|| (float) $value > min( PHP_INT_MAX, self::MAX_STOCK )
			|| (float) $value < -min( PHP_INT_MAX, self::MAX_STOCK )
			|| (float) $value !== (float) (int) $value
		) {
			throw new Woo_Ops_Inventory_Error( 'INVENTORY_STOCK_NOT_MANAGED', 'A whole-unit WooCommerce stock quantity is required.', 422, $product_id );
		}
		return (int) $value;
	}

	private static function product( int $id ): WC_Product {
		$product = wc_get_product( $id );
		if ( ! $product || 'trash' === $product->get_status() || ! $product->is_type( array( 'simple', 'variable', 'variation' ) ) ) {
			throw new Woo_Ops_Inventory_Error( 'INVENTORY_PRODUCT_INVALID', 'An inventory item was not found or its product type is unsupported.', 422, $id );
		}
		$native_stores = array( 'WC_Product_Data_Store_CPT', 'WC_Product_Variable_Data_Store_CPT', 'WC_Product_Variation_Data_Store_CPT' );
		if ( ! $product->managing_stock() || ! in_array( $product->get_data_store()->get_current_class_name(), $native_stores, true ) ) {
			throw new Woo_Ops_Inventory_Error( 'INVENTORY_STOCK_NOT_MANAGED', 'An inventory item does not use native managed stock.', 422, $id );
		}
		return $product;
	}

	private static function lock_stock( int $id, int $product_id ): int {
		global $wpdb;
		// Match Woo checkout's lock on the native stock row. Every writer takes
		// these locks in ascending stock-owner ID order.
		$stock = $wpdb->get_col(
			$wpdb->prepare(
				"SELECT meta_value FROM {$wpdb->postmeta}
				WHERE post_id = %d AND meta_key = '_stock' LIMIT 2 FOR UPDATE",
				$id
			)
		);
		if ( $wpdb->last_error ) {
			throw new RuntimeException( 'Inventory stock lock failed.' );
		}
		if ( count( $stock ) !== 1 ) {
			throw new Woo_Ops_Inventory_Error( 'INVENTORY_STOCK_NOT_MANAGED', 'An inventory item does not have exactly one native stock quantity.', 422, $product_id );
		}
		return self::integer_stock( $stock[0], $product_id );
	}

	private static function read_stock_lookup( array $ids ): array {
		global $wpdb;
		$table = $wpdb->prefix . 'wc_product_meta_lookup';
		$slots = implode( ', ', array_fill( 0, count( $ids ), '%d' ) );
		$rows  = $wpdb->get_results(
			$wpdb->prepare( "SELECT product_id, stock_quantity, stock_status FROM $table WHERE product_id IN ($slots)", $ids ),
			OBJECT_K
		);
		if ( $wpdb->last_error || count( $rows ) !== count( $ids ) ) {
			throw new RuntimeException( 'WooCommerce inventory lookup is incomplete.' );
		}
		foreach ( $rows as $row ) {
			if ( ! in_array( $row->stock_status, array( 'instock', 'outofstock', 'onbackorder' ), true ) ) {
				throw new RuntimeException( 'WooCommerce returned an unsupported inventory status.' );
			}
		}
		return $rows;
	}

	private static function apply( array $movement, array &$touched ): array {
		global $wpdb;
		$groups = array();
		$owners = array();
		foreach ( $movement['lines'] as $line ) {
			$id    = $line['productId'];
			$item  = self::product( $id );
			$owner = (int) $item->get_stock_managed_by_id();
			if ( ! isset( $groups[ $owner ] ) ) {
				$groups[ $owner ] = array(
					'product'    => $owner === $id ? $item : self::product( $owner ),
					'product_id' => $id,
					'quantity'   => 0,
				);
			}
			$groups[ $owner ]['quantity'] += $line['quantity'];
			$owners[ $id ] = $owner;
		}
		ksort( $groups, SORT_NUMERIC );

		$withdrawal = 'withdrawal' === $movement['kind'];
		foreach ( $groups as $owner => &$group ) {
			$product_id = $group['product_id'];
			$before     = self::lock_stock( $owner, $product_id );
			if ( $withdrawal ) {
				$held = wc_get_held_stock_quantity( $group['product'] );
				if ( $wpdb->last_error ) {
					throw new RuntimeException( 'Inventory hold check failed.' );
				}
				if ( $group['quantity'] > $before - self::integer_stock( $held, $product_id ) ) {
					throw new Woo_Ops_Inventory_Error( 'INVENTORY_INSUFFICIENT_STOCK', 'A withdrawal exceeds WooCommerce stock available after reservations.', 409, $product_id );
				}
			}
			$group['before'] = $before;
			$group['after'] = self::integer_stock( $before + ( $withdrawal ? -$group['quantity'] : $group['quantity'] ), $product_id );
		}
		unset( $group );

		$affected = array_values( array_unique( array_merge( array_keys( $groups ), array_keys( $owners ) ) ) );
		$touched  = $affected;
		foreach ( $groups as $owner => $group ) {
			if ( $group['product']->get_parent_id( 'edit' ) ) {
				$touched[] = $group['product']->get_parent_id( 'edit' );
			}
			$updated    = wc_update_product_stock( $group['product'], $group['quantity'], $withdrawal ? 'decrease' : 'increase' );
			$product_id = $group['product_id'];
			if ( self::integer_stock( $updated, $product_id ) !== $group['after'] || self::lock_stock( $owner, $product_id ) !== $group['after'] ) {
				throw new RuntimeException( 'WooCommerce returned an unexpected inventory result.' );
			}
		}
		$lookup = self::read_stock_lookup( $affected );
		foreach ( $groups as $owner => $group ) {
			if (
				self::integer_stock( $lookup[ $owner ]->stock_quantity, $group['product_id'] ) !== $group['after']
				|| $lookup[ $owner ]->stock_status !== $group['product']->get_stock_status( 'edit' )
			) {
				throw new RuntimeException( 'WooCommerce did not persist the new stock in its lookup.' );
			}
		}

		$items = array();
		foreach ( $movement['lines'] as $line ) {
			$id      = $line['productId'];
			$owner   = $owners[ $id ];
			$group   = $groups[ $owner ];
			$items[] = array(
				'productId'        => $id,
				'stockOwnerId'     => $owner,
				'quantityBefore'   => $group['before'],
				'quantityAfter'    => $group['after'],
				'stockStatus'      => $lookup[ $id ]->stock_status,
				'stockOwnerStatus' => $lookup[ $owner ]->stock_status,
			);
		}
		return $items;
	}

	private static function transaction( array $movement ): array {
		global $wpdb;
		$table = self::table();
		$id    = $movement['movementId'];
		$hash  = hash( 'sha256', json_encode( $movement, JSON_THROW_ON_ERROR ) );

		if ( '1' !== (string) $wpdb->get_var( 'SELECT @@session.autocommit' ) ) {
			throw new Woo_Ops_Inventory_Error( 'INVENTORY_NOT_READY', 'Inventory requires a standard WordPress database connection.', 503 );
		}
		$reconnect_retries = $wpdb->reconnect_retries;
		$previous_errors   = $wpdb->suppress_errors( true );
		$wpdb->reconnect_retries = 0;
		$transaction_started = false;
		$committed = false;
		$touched   = array();
		try {
			// Do not let wpdb replay a write on a new connection if the database
			// disconnects. Turning off autocommit also contains later native Woo
			// writes if InnoDB aborts this transaction due to a deadlock.
			self::query( 'SET SESSION autocommit = 0' );
			$transaction_started = true;
			self::query( 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED' );
			self::query( 'START TRANSACTION' );
			self::query(
				$wpdb->prepare(
					"INSERT INTO $table (movement_id, request_hash, created_at)
					VALUES (%s, %s, UTC_TIMESTAMP())
					ON DUPLICATE KEY UPDATE movement_id = movement_id",
					$id,
					$hash
				)
			);
			$row = self::read_movement( $id, true );
			if ( ! $row ) {
				throw new RuntimeException( 'Inventory movement reservation failed.' );
			}
			if ( ! hash_equals( $row['request_hash'], $hash ) ) {
				throw new Woo_Ops_Inventory_Error( 'INVENTORY_IDEMPOTENCY_CONFLICT', 'This movement ID has different inventory details.', 409 );
			}
			if ( null !== $row['result_json'] ) {
				self::query( 'COMMIT' );
				$committed = true;
				return json_decode( $row['result_json'], true, 512, JSON_THROW_ON_ERROR );
			}

			$result = array( 'movementId' => $id, 'items' => self::apply( $movement, $touched ) );
			$saved  = self::query(
				$wpdb->prepare(
					"UPDATE $table SET result_json = %s
					WHERE movement_id = %s AND request_hash = %s AND result_json IS NULL",
					json_encode( $result, JSON_THROW_ON_ERROR ),
					$id,
					$hash
				)
			);
			if ( 1 !== $saved ) {
				throw new RuntimeException( 'Inventory receipt was not saved.' );
			}
			self::query( 'COMMIT' );
			$committed = true;
			return $result;
		} finally {
			if ( $transaction_started ) {
				// Rollback also clears any later uncommitted writes started after
				// a deadlock. Restore autocommit only after a confirmed rollback.
				if ( $committed || false !== $wpdb->query( 'ROLLBACK' ) ) {
					$wpdb->query( 'SET SESSION autocommit = 1' );
				}
			}
			$wpdb->reconnect_retries = $reconnect_retries;
			$wpdb->suppress_errors( $previous_errors );
			foreach ( array_unique( $touched ) as $id ) {
				// Native Woo operations invalidate caches before COMMIT as well.
				// Flush them afterward so other requests see the committed state.
				clean_post_cache( $id );
				wp_cache_delete( 'lookup_table', 'object_' . $id );
				WC_Cache_Helper::invalidate_cache_group( 'product_' . $id );
			}
		}
	}

	public static function create( WP_REST_Request $request ) {
		try {
			$movement = self::parse( $request );
			self::require_ready();
			return self::transaction( $movement );
		} catch ( Throwable $error ) {
			return self::failure( $error );
		}
	}
}

register_activation_hook( __FILE__, array( Woo_Ops_Stock_Movements::class, 'install' ) );
add_action( 'rest_api_init', array( Woo_Ops_Stock_Movements::class, 'routes' ) );
add_filter( 'rest_post_dispatch', array( Woo_Ops_Stock_Movements::class, 'no_cache' ), 10, 3 );
