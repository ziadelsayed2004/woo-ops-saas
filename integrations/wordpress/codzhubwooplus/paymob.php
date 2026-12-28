<?php
/**
 * Read-only Paymob diagnostics. Never initiate a payment or change a WooCommerce order.
 * The regular Paymob plugin remains the sole owner of checkout and callback responses.
 */
defined( 'ABSPATH' ) || exit;

final class CodzHub_Paymob {
	private const API = 'codzhubwooplus/v1';

	private static function table(): string {
		global $wpdb;
		return $wpdb->prefix . 'codzhub_paymob_events';
	}

	public static function install(): void {
		global $wpdb;
		require_once ABSPATH . 'wp-admin/includes/upgrade.php';
		$table = self::table();
		$collate = $wpdb->get_charset_collate();
		dbDelta(
			"CREATE TABLE $table (
				seq bigint unsigned NOT NULL AUTO_INCREMENT,
				fingerprint char(64) NOT NULL,
				observation text NOT NULL,
				received_at datetime NOT NULL,
				PRIMARY KEY  (seq),
				UNIQUE KEY fingerprint (fingerprint)
			) ENGINE=InnoDB $collate;"
		);
	}

	public static function routes(): void {
		foreach ( array( 'status', 'events', 'inquire' ) as $action ) {
			register_rest_route( self::API, '/paymob/' . $action, array(
				'methods' => 'status' === $action ? WP_REST_Server::READABLE : WP_REST_Server::CREATABLE,
				'permission_callback' => array( CodzHub_Woo_Plus::class, 'authorize' ),
				'callback' => array( self::class, $action ),
			) );
		}
	}

	private static function integrations(): array {
		if ( ! defined( 'WOO_OPS_PAYMOB_INTEGRATIONS' ) || ! is_string( WOO_OPS_PAYMOB_INTEGRATIONS ) ) {
			return array();
		}
		return array_filter( array_map( 'trim', explode( ',', WOO_OPS_PAYMOB_INTEGRATIONS ) ), static function ( $id ) {
			return preg_match( '/^[1-9]\d*$/D', $id );
		} );
	}

	private static function inquiry_enabled(): bool {
		return defined( 'WOO_OPS_PAYMOB_API_KEY' ) && is_string( WOO_OPS_PAYMOB_API_KEY )
			&& '' !== trim( WOO_OPS_PAYMOB_API_KEY ) && self::integrations();
	}

	private static function callbacks_enabled(): bool {
		return defined( 'WOO_OPS_PAYMOB_HMAC_SECRET' ) && is_string( WOO_OPS_PAYMOB_HMAC_SECRET )
			&& '' !== trim( WOO_OPS_PAYMOB_HMAC_SECRET ) && self::integrations();
	}

	private static function has_woo(): bool {
		return function_exists( 'WC' ) && WC() && WC()->payment_gateways();
	}

	private static function paymob_gateways(): array {
		return array_filter( WC()->payment_gateways()->payment_gateways(), static function ( $gateway ) {
			return false !== stripos( $gateway->id . ' ' . get_class( $gateway ), 'paymob' );
		} );
	}

	public static function is_available(): bool {
		return self::has_woo() && ! empty( self::paymob_gateways() );
	}

	private static function mode( $gateway ): string {
		foreach ( array( 'mode', 'environment', 'testmode', 'test_mode', 'is_live' ) as $key ) {
			$value = $gateway->get_option( $key, '' );
			if ( ! is_scalar( $value ) || '' === $value ) {
				continue;
			}
			$value = strtolower( (string) $value );
			if ( in_array( $value, array( 'test', 'sandbox' ), true ) ) {
				return 'test';
			}
			if ( in_array( $value, array( 'live', 'production' ), true ) ) {
				return 'live';
			}
			if ( in_array( $key, array( 'testmode', 'test_mode', 'is_live' ), true )
				&& in_array( $value, array( 'yes', 'no', 'true', 'false', '1', '0' ), true ) ) {
				$yes = in_array( $value, array( 'yes', 'true', '1' ), true );
				return ( 'is_live' === $key ) === $yes ? 'live' : 'test';
			}
		}
		return 'unknown';
	}

	public static function status() {
		global $wpdb;
		if ( ! self::has_woo() ) {
			return new WP_Error( 'PAYMOB_WOO_UNAVAILABLE', 'WooCommerce unavailable.', array( 'status' => 503 ) );
		}
		require_once ABSPATH . 'wp-admin/includes/plugin.php';
		$installed = false;
		$active = false;
		foreach ( get_plugins() as $path => $plugin ) {
			if ( false !== stripos( $plugin['Name'], 'paymob' ) || false !== stripos( $path, 'paymob' ) ) {
				$installed = true;
				$active = $active || is_plugin_active( $path );
			}
		}
		$gateways = array();
		$modes = array();
		foreach ( self::paymob_gateways() as $gateway ) {
			$installed = $active = true;
			$mode = self::mode( $gateway );
			if ( 'unknown' !== $mode ) {
				$modes[] = $mode;
			}
			$gateways[] = array(
				'id' => (string) $gateway->id,
				'title' => sanitize_text_field( $gateway->get_title() ?: $gateway->id ),
				'enabled' => 'yes' === $gateway->enabled,
			);
		}
		$last = $wpdb->get_var( 'SELECT received_at FROM ' . self::table() . ' ORDER BY seq DESC LIMIT 1' );
		return array(
			'installed' => $installed,
			'active' => $active,
			'gateways' => $gateways,
			'mode' => 1 === count( array_unique( $modes ) ) ? $modes[0] : 'unknown',
			'inquiryAvailable' => self::inquiry_enabled(),
			'callbackAvailable' => self::callbacks_enabled() && ! $wpdb->last_error,
			'lastCallbackAt' => $last ? str_replace( ' ', 'T', $last ) . 'Z' : null,
		);
	}

	/** Compare the documented signed fields, including booleans as lowercase literals. */
	private static function valid_signature( array $obj, string $signature ): bool {
		$keys = array(
			'amount_cents', 'created_at', 'currency', 'error_occured', 'has_parent_transaction',
			'id', 'integration_id', 'is_3d_secure', 'is_auth', 'is_capture', 'is_refunded',
			'is_standalone_payment', 'is_voided', 'order.id', 'owner', 'pending',
			'source_data.pan', 'source_data.sub_type', 'source_data.type', 'success',
		);
		$text = '';
		foreach ( $keys as $key ) {
			$value = $obj;
			foreach ( explode( '.', $key ) as $part ) {
				if ( ! is_array( $value ) || ! array_key_exists( $part, $value ) ) {
					return false;
				}
				$value = $value[ $part ];
			}
			if ( ! is_scalar( $value ) && null !== $value ) {
				return false;
			}
			$text .= is_bool( $value ) ? ( $value ? 'true' : 'false' ) : (string) $value;
		}
		return hash_equals( hash_hmac( 'sha512', $text, WOO_OPS_PAYMOB_HMAC_SECRET ), strtolower( $signature ) );
	}

	/** Never persist PAN, customer details, merchant data, raw payload or unsigned order references. */
	private static function observation( array $obj, bool $direct ): ?array {
		foreach ( array( 'pending', 'success', 'is_voided', 'is_refunded', 'is_auth', 'is_capture', 'has_parent_transaction', 'is_standalone_payment' ) as $key ) {
			if ( ! isset( $obj[ $key ] ) || ! is_bool( $obj[ $key ] ) ) {
				return null;
			}
		}
		if ( ! is_int( $obj['id'] ?? null ) || $obj['id'] < 1 || ! is_int( $obj['amount_cents'] ?? null )
			|| $obj['amount_cents'] < 0 || ! is_int( $obj['integration_id'] ?? null )
			|| ! in_array( (string) $obj['integration_id'], self::integrations(), true )
			|| ! is_string( $obj['currency'] ?? null ) || ! preg_match( '/^[A-Z]{3}$/D', $obj['currency'] )
			|| ! is_string( $obj['created_at'] ?? null ) || ! preg_match( '/^\d{4}-\d{2}-\d{2}T[\d:.+-]+Z?$/D', $obj['created_at'] ) ) {
			return null;
		}
		// A child operation can be a refund/void. Only count standalone payments or captures as paid.
		$status = 'unknown';
		$refund = null;
		if ( $direct && isset( $obj['refunded_amount_cents'] ) && is_int( $obj['refunded_amount_cents'] )
			&& $obj['refunded_amount_cents'] >= 0 && $obj['refunded_amount_cents'] <= $obj['amount_cents'] ) {
			$refund = (string) $obj['refunded_amount_cents'];
		}
		if ( $direct && ( ! empty( $obj['is_refund'] ) || ! empty( $obj['is_void'] ) ) ) {
			// Child operations are not the original charge.
			$status = 'unknown';
		} elseif ( $obj['is_voided'] ) {
			$status = 'voided';
		} elseif ( $obj['is_refunded'] || (int) $refund > 0 ) {
			if ( $obj['success'] && ! $obj['pending'] && ( $obj['is_capture'] || ( $obj['is_standalone_payment'] && ! $obj['is_auth'] && ! $obj['has_parent_transaction'] ) ) ) {
				$status = 'refunded';
				$refund = '0' === $refund ? null : $refund;
			}
		} elseif ( $obj['pending'] || ( $obj['is_auth'] && ! $obj['is_capture'] && $obj['success'] ) ) {
			$status = 'pending';
		} elseif ( ! $obj['success'] ) {
			$status = 'failed';
		} elseif ( $obj['is_capture'] || ( $obj['is_standalone_payment'] && ! $obj['has_parent_transaction'] ) ) {
			$status = 'paid';
		}
		try {
			$created = new DateTimeImmutable( $obj['created_at'], new DateTimeZone( 'UTC' ) );
		} catch ( Throwable $error ) {
			return null;
		}
		$type = $obj['source_data']['type'] ?? '';
		$fact = array(
			'transactionId' => (string) $obj['id'],
			'currency' => $obj['currency'],
			'amountMinor' => (string) $obj['amount_cents'],
			'refundMinor' => $refund,
			'status' => $status,
			'method' => is_string( $type ) && preg_match( '/^[a-zA-Z0-9 _-]{1,40}$/D', $type ) ? $type : 'Paymob',
			'createdAt' => gmdate( 'Y-m-d\TH:i:s\Z', $created->getTimestamp() ),
			'verifiedAt' => gmdate( 'Y-m-d\TH:i:s\Z' ),
		);
		// These fields are not covered by the processed callback signature.
		if ( $direct && is_bool( $obj['is_live'] ?? null ) ) {
			$fact['mode'] = $obj['is_live'] ? 'live' : 'test';
			if ( $obj['is_live'] && in_array( $status, array( 'paid', 'refunded' ), true ) && is_bool( $obj['is_settled'] ?? null ) ) {
				$fact['settlement'] = $obj['is_settled'] ? 'settled' : 'unsettled';
				$amount = $obj['settlement_amount_cents_int'] ?? null;
				if ( $obj['is_settled'] && is_int( $amount ) && $amount >= 0 && $amount <= $obj['amount_cents'] ) {
					$fact['settlementMinor'] = (string) $amount;
				}
			}
		}
		return $fact;
	}

	/** Observe the existing WordPress endpoint, without taking ownership of its request or response. */
	public static function observe(): void {
		global $wpdb;
		if ( ! self::callbacks_enabled() || 'POST' !== ( $_SERVER['REQUEST_METHOD'] ?? '' )
			|| ! is_string( $_GET['hmac'] ?? null ) || ! preg_match( '/^[a-f0-9]{128}$/iD', $_GET['hmac'] )
			|| (int) ( $_SERVER['CONTENT_LENGTH'] ?? 0 ) > 262144 ) {
			return;
		}
		try {
			$raw = file_get_contents( 'php://input', false, null, 0, 262145 );
			if ( ! $raw || strlen( $raw ) > 262144 ) {
				return;
			}
			$event = json_decode( $raw, true, 32 );
			if ( 'TRANSACTION' !== ( $event['type'] ?? '' ) || ! is_array( $event['obj'] ?? null )
				|| ! self::valid_signature( $event['obj'], $_GET['hmac'] ) ) {
				return;
			}
			$fact = self::observation( $event['obj'], false );
			if ( ! $fact ) {
				return;
			}
			$errors = $wpdb->suppress_errors( true );
			try {
				$wpdb->query( $wpdb->prepare(
					'INSERT IGNORE INTO ' . self::table() . ' (fingerprint, observation, received_at) VALUES (%s, %s, UTC_TIMESTAMP())',
					hash( 'sha256', strtolower( $_GET['hmac'] ) ),
					wp_json_encode( $fact )
				) );
			} finally {
				$wpdb->suppress_errors( $errors );
			}
		} catch ( Throwable $ignored ) {
			// Monitoring failures must never interfere with the original plugin.
		}
	}

	public static function events( WP_REST_Request $request ) {
		global $wpdb;
		$since = $request->get_json_params()['since'] ?? null;
		if ( ! is_int( $since ) || $since < 0 ) {
			return new WP_Error( 'PAYMOB_INPUT', 'Invalid event cursor.', array( 'status' => 422 ) );
		}
		$rows = $wpdb->get_results( $wpdb->prepare(
			'SELECT seq, observation FROM ' . self::table() . ' WHERE seq > %d ORDER BY seq ASC LIMIT 101', $since
		) );
		if ( $wpdb->last_error ) {
			return new WP_Error( 'PAYMOB_STORAGE', 'Events unavailable.', array( 'status' => 503 ) );
		}
		$items = array();
		foreach ( array_slice( $rows, 0, 100 ) as $row ) {
			$items[] = array( 'seq' => (int) $row->seq, 'fact' => json_decode( $row->observation, true ) );
		}
		return array( 'items' => $items, 'more' => count( $rows ) > 100 );
	}

	private static function provider( string $path, array $options ): ?array {
		$response = wp_safe_remote_request( 'https://accept.paymob.com/api/' . $path, array(
			'timeout' => 5, 'redirection' => 0, 'limit_response_size' => 262144,
		) + $options );
		if ( is_wp_error( $response ) || 200 !== wp_remote_retrieve_response_code( $response ) ) {
			return null;
		}
		$data = json_decode( wp_remote_retrieve_body( $response ), true, 32 );
		return is_array( $data ) ? $data : null;
	}

	public static function inquire( WP_REST_Request $request ) {
		$id = $request->get_json_params()['transactionId'] ?? null;
		if ( ! is_string( $id ) || ! preg_match( '/^[1-9]\d{0,18}$/D', $id ) ) {
			return new WP_Error( 'PAYMOB_INPUT', 'Invalid transaction.', array( 'status' => 422 ) );
		}
		if ( ! self::inquiry_enabled() ) {
			return new WP_Error( 'PAYMOB_NOT_CONFIGURED', 'Inquiry unavailable.', array( 'status' => 503 ) );
		}
		$auth = self::provider( 'auth/tokens', array(
			'method' => 'POST', 'headers' => array( 'Content-Type' => 'application/json' ),
			'body' => wp_json_encode( array( 'api_key' => WOO_OPS_PAYMOB_API_KEY ) ),
		) );
		$token = $auth['token'] ?? null;
		if ( is_string( $token ) && preg_match( '/^\S+$/D', $token ) ) {
			$transaction = self::provider( 'acceptance/transactions/' . $id, array(
				'method' => 'GET', 'headers' => array( 'Authorization' => 'Bearer ' . $token ),
			) );
			$fact = self::observation( $transaction ?? array(), true );
			if ( $fact && $fact['transactionId'] === $id ) {
				return $fact;
			}
		}
		return new WP_Error( 'PAYMOB_INQUIRY_FAILED', 'Check Paymob credentials and integration IDs.', array( 'status' => 502 ) );
	}
}

add_action( 'rest_api_init', array( CodzHub_Paymob::class, 'routes' ) );
add_action( 'wp_loaded', array( CodzHub_Paymob::class, 'observe' ), 1 );
