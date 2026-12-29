<?php
/**
 * Plugin Name: CodzHub Woo Plus
 * Description: Owner-approved catalog, media and stock operations for CodzHub WOO with payment diagnostics.
 * Version: 1.0.3
 * Requires Plugins: woocommerce
 * Requires PHP: 7.4
 * Author: CodzHub
 * License: GPL-2.0-or-later
 */
defined( 'ABSPATH' ) || exit;

require_once __DIR__ . '/pairing.php';
require_once __DIR__ . '/inventory.php';
require_once __DIR__ . '/directories.php';
require_once __DIR__ . '/products.php';
require_once __DIR__ . '/media.php';
if ( file_exists( __DIR__ . '/paymob.php' ) ) {
	require_once __DIR__ . '/paymob.php';
}

final class CodzHub_Plus_Error extends RuntimeException {}

/** External commands are intentionally separate from both Woo REST keys and the stock token. */
final class CodzHub_Woo_Plus {
	use CodzHub_Directories, CodzHub_Products, CodzHub_Media;

	private const MIME = array( 'jpg|jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp' );
	private const STATUS = array( 'publish', 'draft', 'pending', 'private' );
	private const API = 'codzhubwooplus/v1';
	private const VERSION = '1.0.3';
	private const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
	private static $warnings = array();
	private static $touched = array();

	private static function table(): string {
		global $wpdb;
		return $wpdb->prefix . 'codzhub_plus_operations';
	}

	public static function install(): void {
		global $wpdb;
		CodzHub_Stock_Movements::install();
		if ( class_exists( 'CodzHub_Paymob' ) ) {
			CodzHub_Paymob::install();
		}
		$table = self::table();
		$collate = $wpdb->get_charset_collate();
		dbDelta(
			"CREATE TABLE $table (
				operation_id char(36) NOT NULL,
				request_hash char(64) NOT NULL,
				result_json text,
				created_at datetime NOT NULL,
				PRIMARY KEY  (operation_id)
			) ENGINE=InnoDB $collate;"
		);
	}

	public static function boot(): void {
		// Let the original plugin own its namespace during a rolling upgrade.
		if ( ! class_exists( 'Woo_Ops_Stock_Movements' ) ) {
			add_action( 'rest_api_init', array( CodzHub_Stock_Movements::class, 'routes' ) );
			add_filter( 'rest_post_dispatch', array( CodzHub_Stock_Movements::class, 'no_cache' ), 10, 3 );
		}
	}

	public static function authorize( WP_REST_Request $request ) {
		if ( CodzHub_Plus_Pairing::accepts( (string) $request->get_header( 'authorization' ) ) ) {
			return true;
		}
		return new WP_Error( 'PLUS_UNAUTHORIZED', 'Invalid store credentials.', array( 'status' => 401 ) );
	}

	public static function no_cache( $response, $server, WP_REST_Request $request ) {
		if ( 0 === strpos( $request->get_route(), '/' . self::API . '/' ) ) {
			$response->header( 'Cache-Control', 'private, no-store' );
		}
		return $response;
	}

	public static function routes(): void {
		$routes = array(
			'/health', '/overview', '/shipping-classes', '/operations/(?P<key>' . self::UUID . ')',
			'/mirror/(?P<id>[1-9]\d*)',
		);
		$collections = array( '/products', '/categories', '/brands', '/authors', '/media' );
		foreach ( $collections as $path ) {
			$routes[] = $path;
			$routes[] = $path . '/(?P<id>[1-9]\d*)';
		}
		foreach ( $routes as $route ) {
			register_rest_route(
				self::API,
				$route,
				array(
					'methods' => in_array( $route, $collections, true ) ? 'GET,POST' : 'GET',
					'callback' => array( self::class, 'dispatch' ),
					'permission_callback' => array( self::class, 'authorize' ),
				)
			);
		}
	}

	private static function check( $success, string $code = 'INVALID_PAYLOAD', int $status = 422 ): void {
		if ( ! $success ) {
			throw new CodzHub_Plus_Error( $code, $status );
		}
	}

	private static function fields( $value, array $allow ): void {
		self::check( is_array( $value ) && ! array_diff( array_keys( $value ), $allow ) );
	}

	private static function text( $input, int $length = 255 ): string {
		self::check( is_string( $input ) && strlen( $input ) <= $length * 4 && false === strpos( $input, "\0" ) );
		return trim( $input );
	}

	private static function identifier( $input, int $minimum = 0 ): int {
		self::check( is_int( $input ) && $input >= $minimum && $input <= 9007199254740991 );
		return $input;
	}

	private static function versioned( array $entity ): array {
		$entity['version'] = hash( 'sha256', json_encode( $entity, JSON_THROW_ON_ERROR ) );
		return $entity;
	}

	private static function unchanged( array $data, array $entity ): void {
		self::check( ( $data['version'] ?? null ) === $entity['version'], 'STALE_VERSION', 409 );
	}

	private static function health(): array {
		$stock = CodzHub_Stock_Movements::health();
		if ( class_exists( 'Woo_Ops_Stock_Movements' ) ) {
			self::$warnings[] = 'LEGACY_INVENTORY_ACTIVE';
		}
		return array(
			'version' => self::VERSION,
			'wordpressVersion' => get_bloginfo( 'version' ),
			'wooVersion' => WC_VERSION,
			'storeUrl' => home_url(),
			'stockReady' => ! is_wp_error( $stock ) && defined( 'WOO_OPS_INVENTORY_TOKEN' ) && is_string( WOO_OPS_INVENTORY_TOKEN ) && (bool) preg_match( '/^\S{32,512}$/D', WOO_OPS_INVENTORY_TOKEN ),
			'paymobAvailable' => class_exists( 'CodzHub_Paymob' ) && CodzHub_Paymob::is_available(),
			'authorSource' => self::$tax['authors'],
			'brandSource' => self::$tax['brands'],
			'warnings' => array_values( array_unique( self::$warnings ) ),
		);
	}

	public static function dispatch( WP_REST_Request $request ) {
		try {
			self::check( defined( 'WC_VERSION' ) && function_exists( 'wc_get_product' ), 'WOO_UNAVAILABLE', 503 );
			$route = explode( '/', substr( $request->get_route(), strlen( self::API ) + 2 ) )[0];
			$args = $request->get_url_params();
			if ( 'POST' === $request->get_method() ) {
				return self::save( $route, $request->get_json_params() );
			}
			switch ( $route ) {
				case 'health':
					return self::health();
				case 'overview':
					return self::overview( $request->get_query_params() );
				case 'operations':
					$receipt = self::receipt( $args['key'] );
					self::check( $receipt && $receipt->result_json, 'OPERATION_NOT_FOUND', 404 );
					return json_decode( $receipt->result_json, true, 8, JSON_THROW_ON_ERROR );
				case 'shipping-classes':
					$classes = get_terms( array( 'taxonomy' => 'product_shipping_class', 'hide_empty' => false ) );
					self::check( ! is_wp_error( $classes ), 'SHIPPING_UNAVAILABLE', 503 );
					return array( 'items' => array_map( static function ( $term ) {
						return array( 'name' => $term->name, 'slug' => $term->slug );
					}, $classes ) );
			}
			if ( isset( $args['id'] ) ) {
				$id = (int) $args['id'];
				switch ( $route ) {
					case 'products':
						return self::product( self::load_product( $id ) );
					case 'mirror':
						return self::mirror( self::load_product( $id ) );
					case 'media':
						$image = self::image( $id );
						self::check( $image, 'MEDIA_NOT_FOUND', 404 );
						return $image;
					default:
						return self::term( $id, self::taxonomy( $route ) );
				}
			}
			$query = $request->get_query_params();
			$page = min( 1000000, max( 1, (int) ( $query['page'] ?? 1 ) ) );
			$size = min( 50, max( 1, (int) ( $query['perPage'] ?? 20 ) ) );
			$search = self::text( $query['search'] ?? '' );
			if ( 'products' === $route ) {
				return self::products( $query, $search, $page, $size );
			}
			if ( 'media' === $route ) {
				return self::media( $search, $page, $size );
			}
			return self::terms( self::taxonomy( $route ), $search, $page, $size );
		} catch ( CodzHub_Plus_Error $error ) {
			return new WP_Error( $error->getMessage(), 'Woo Plus request rejected.', array( 'status' => $error->getCode() ) );
		} catch ( Throwable $error ) {
			return new WP_Error( 'PLUS_UNAVAILABLE', 'Woo Plus unavailable.', array( 'status' => 503 ) );
		}
	}

	private static function page( array $items, int $total, int $page, int $size ): array {
		return array( 'items' => $items, 'total' => $total, 'page' => $page, 'pages' => (int) ceil( $total / $size ) );
	}

	private static function receipt( string $key ) {
		global $wpdb;
		$table = self::table();
		$row = $wpdb->get_row( $wpdb->prepare( "SELECT request_hash, result_json FROM $table WHERE operation_id=%s", $key ) );
		self::check( ! $wpdb->last_error, 'PLUS_STORAGE_UNAVAILABLE', 503 );
		return $row;
	}

	private static function sql( string $sql ): int {
		global $wpdb;
		$affected = $wpdb->query( $sql );
		self::check( false !== $affected, 'PLUS_STORAGE_UNAVAILABLE', 503 );
		return (int) $affected;
	}

	/** A failed reference check must never count as an unused item. */
	private static function require_no_rows( string $sql, string $code ): void {
		self::check( 0 === self::sql( $sql ), $code, 409 );
	}

	private static function check_menu_links( int $id, string $object, string $code ): void {
		global $wpdb;
		self::require_no_rows( $wpdb->prepare( "SELECT 1 FROM {$wpdb->postmeta} link
			JOIN {$wpdb->postmeta} kind ON kind.post_id=link.post_id
			WHERE link.meta_key='_menu_item_object_id' AND link.meta_value=%s
			AND kind.meta_key='_menu_item_object' AND kind.meta_value=%s LIMIT 1", (string) $id, $object ), $code );
	}

	private static function apply_command( string $route, array $data, array &$files ): array {
		if ( ! array_key_exists( 'action', $data ) ) {
			switch ( $route ) {
				case 'products':
					return self::save_product( $data );
				case 'media':
					return self::save_media( $data );
				default:
					return self::save_term( self::taxonomy( $route ), $data );
			}
		}
		self::fields( $data, array( 'action', 'id', 'version' ) );
		self::check( 'delete' === $data['action'] );
		$id = self::identifier( $data['id'] ?? null, 1 );
		switch ( $route ) {
			case 'products':
				self::trash_product( $id, $data );
				break;
			case 'media':
				self::delete_image( $id, $data, $files );
				break;
			default:
				self::delete_term( $id, self::taxonomy( $route ), $data );
		}
		return array( 'id' => $id, 'deleted' => true );
	}

	private static function save( string $route, $payload ): array {
		global $wpdb;
		self::fields( $payload, array( 'operationId', 'data' ) );
		$key = self::text( $payload['operationId'] ?? '' );
		$data = $payload['data'] ?? null;
		self::check( preg_match( '/^' . self::UUID . '$/D', $key ) && is_array( $data ) );
		$hash = hash( 'sha256', $route . json_encode( $data, JSON_THROW_ON_ERROR ) );
		$table = self::table();
		$tables = array( $table, $wpdb->posts, $wpdb->postmeta, $wpdb->terms, $wpdb->termmeta, $wpdb->term_taxonomy, $wpdb->term_relationships, $wpdb->prefix . 'wc_product_meta_lookup' );
		if ( 'delete' === ( $data['action'] ?? null ) && in_array( $route, array( 'products', 'media' ), true ) ) {
			$tables[] = $wpdb->comments;
			$tables[] = $wpdb->commentmeta;
		}
		$slots = implode( ',', array_fill( 0, count( $tables ), '%s' ) );
		$count = $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND ENGINE='InnoDB' AND TABLE_NAME IN ($slots)", $tables ) );
		self::check( (int) $count === count( $tables ) && 'wpdb' === get_class( $wpdb ), 'UNSUPPORTED_STORAGE', 503 );

		// Serialize competing Plus writers, including cross-product SKU changes.
		$lock = 'codzhub_plus_' . md5( DB_NAME . $table );
		$locked = $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 5)', $lock ) );
		self::check( '1' === (string) $locked, 'PLUS_BUSY', 503 );
		$retries = $wpdb->reconnect_retries;
		$committed = false;
		$files = array();
		self::$touched = array();
		self::$uploaded = array();
		try {
			$wpdb->reconnect_retries = 0;
			$row = self::receipt( $key );
			if ( $row ) {
				self::check( hash_equals( $row->request_hash, $hash ), 'IDEMPOTENCY_CONFLICT', 409 );
				return json_decode( $row->result_json, true, 8, JSON_THROW_ON_ERROR );
			}
			self::sql( 'SET SESSION autocommit = 0' );
			self::sql( 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED' );
			self::sql( 'START TRANSACTION' );
			$result = self::apply_command( $route, $data, $files );
			$json = json_encode( $result, JSON_THROW_ON_ERROR );
			self::sql( $wpdb->prepare( "INSERT INTO $table (operation_id,request_hash,result_json,created_at) VALUES (%s,%s,%s,UTC_TIMESTAMP())", $key, $hash, $json ) );
			self::sql( 'COMMIT' );
			$committed = true;
			foreach ( array_unique( $files ) as $file ) {
				wp_delete_file_from_directory( $file, wp_get_upload_dir()['basedir'] );
			}
			return $result;
		} finally {
			if ( $committed || false !== $wpdb->query( 'ROLLBACK' ) ) {
				$wpdb->query( 'SET SESSION autocommit = 1' );
				if ( ! $committed ) {
					foreach ( self::$uploaded as $file ) {
						wp_delete_file( $file );
					}
				}
			}
			$wpdb->query( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock ) );
			$wpdb->reconnect_retries = $retries;
			foreach ( self::$touched as $id ) {
				clean_post_cache( $id );
				wc_delete_product_transients( $id );
				WC_Cache_Helper::invalidate_cache_group( 'product_' . $id );
			}
		}
	}
}

register_activation_hook( __FILE__, array( CodzHub_Woo_Plus::class, 'install' ) );
add_action( 'plugins_loaded', array( CodzHub_Woo_Plus::class, 'boot' ) );
add_action( 'init', array( CodzHub_Woo_Plus::class, 'directories' ), 50 );
add_action( 'rest_api_init', array( CodzHub_Woo_Plus::class, 'routes' ) );
add_filter( 'rest_post_dispatch', array( CodzHub_Woo_Plus::class, 'no_cache' ), 10, 3 );
add_action( 'admin_menu', array( CodzHub_Plus_Pairing::class, 'menu' ), 99 );
add_filter( 'plugin_action_links_' . plugin_basename( __FILE__ ), array( CodzHub_Plus_Pairing::class, 'links' ) );
