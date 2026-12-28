<?php
/**
 * Isolated Paymob protocol contract test, with no WordPress, provider or network access.
 * Run from the repository root with php tests/paymob-offline.php.
 */
if ( 'cli' !== PHP_SAPI ) {
	exit;
}
define( 'ABSPATH', __DIR__ . '/' );
define( 'WOO_OPS_PAYMOB_INTEGRATIONS', '2, 77' );
define( 'WOO_OPS_PAYMOB_API_KEY', 'fixture' );
define( 'WOO_OPS_PAYMOB_HMAC_SECRET', 'fixture' );
function check( $value, $label ) {
	if ( ! $value ) {
		throw new RuntimeException( $label );
	}
}
function add_action() {}
function WC() {
	return new class() {
		public function payment_gateways() {
			return new class() {
				public function payment_gateways() {
					return $GLOBALS['gateways'];
				}
			};
		}
	};
}
function wp_json_encode( $value ) {
	return json_encode( $value );
}
class WP_REST_Request {
	public function get_json_params() {
		return array( 'transactionId' => '42' );
	}
}
class WP_Error {
	public function __construct( public string $code ) {}
}
function is_wp_error( $value ) {
	return $value instanceof WP_Error;
}
function wp_remote_retrieve_response_code() {
	return 200;
}
function wp_remote_retrieve_body( $value ) {
	return json_encode( $value );
}
function wp_safe_remote_request( $url, $args ) {
	global $payment, $requests;
	$requests[] = $url;
	check( 0 === $args['redirection'], 'redirects disabled' );
	if ( 'https://accept.paymob.com/api/auth/tokens' === $url ) {
		check( 'POST' === $args['method'] && '{"api_key":"fixture"}' === $args['body'], 'auth request' );
		return array( 'token' => 'temporary' );
	}
	check( 'https://accept.paymob.com/api/acceptance/transactions/42' === $url, 'only inquiry' );
	check( 'GET' === $args['method'] && 'Bearer temporary' === $args['headers']['Authorization'], 'inquiry auth' );
	return $payment;
}
require dirname( __DIR__ ) . '/integrations/wordpress/codzhubwooplus/paymob.php';

$gateways = array( (object) array( 'id' => 'cod' ) );
check( ! CodzHub_Paymob::is_available(), 'do not report other gateways as Paymob' );
$gateways[] = (object) array( 'id' => 'paymob-card' );
check( CodzHub_Paymob::is_available(), 'detect registered gateway' );
$payment = array(
	'amount_cents' => 1999, 'created_at' => '2026-01-01T12:00:00+02:00', 'currency' => 'EGP',
	'error_occured' => false, 'has_parent_transaction' => false, 'id' => 42, 'integration_id' => 77,
	'is_3d_secure' => true, 'is_auth' => false, 'is_capture' => false, 'is_refunded' => false,
	'is_standalone_payment' => true, 'is_voided' => false, 'order' => array( 'id' => 45 ),
	'owner' => 3, 'pending' => false, 'source_data' => array( 'pan' => 'masked', 'sub_type' => 'Visa', 'type' => 'card' ),
	'success' => true, 'refunded_amount_cents' => 99, 'billing' => array( 'name' => 'private' ),
);
$payment += array( 'is_live' => true, 'is_settled' => true, 'settlement_amount_cents_int' => 1800 );
$requests = array();
$sign = new ReflectionMethod( CodzHub_Paymob::class, 'valid_signature' );
$observe = new ReflectionMethod( CodzHub_Paymob::class, 'observation' );
$signature = hash_hmac( 'sha512', '19992026-01-01T12:00:00+02:00EGPfalsefalse4277truefalsefalsefalsetruefalse453falsemaskedVisacardtrue', 'fixture' );
check( $sign->invoke( null, $payment, $signature ), 'expected HMAC' );
check( ! $sign->invoke( null, array_merge( $payment, array( 'amount_cents' => 10 ) ), $signature ), 'reject modified amount' );
$callback = $observe->invoke( null, $payment, false );
check( 'paid' === $callback['status'] && null === $callback['refundMinor'], 'ignore unsigned refund amount' );
check( '2026-01-01T10:00:00Z' === $callback['createdAt'], 'UTC conversion' );
check( ! preg_match( '/private|masked|fixture|billing|Visa/', json_encode( $callback ) ), 'minimal callback fields' );
foreach ( array(
	array( array( 'pending' => true ), 'pending' ),
	array( array( 'success' => false ), 'failed' ),
	array( array( 'is_voided' => true ), 'voided' ),
	array( array( 'is_refunded' => true ), 'refunded' ),
	array( array( 'is_auth' => true ), 'pending' ),
	array( array( 'has_parent_transaction' => true ), 'unknown' ),
) as list( $changes, $status ) ) {
	check( $status === $observe->invoke( null, array_merge( $payment, $changes ), false )['status'], $status );
}
$direct = CodzHub_Paymob::inquire( new WP_REST_Request() );
check( count( $requests ) === 2 && 'refunded' === $direct['status'] && '99' === $direct['refundMinor'], 'partial refund' );
check( ! isset( $callback['mode'] ) && ! isset( $callback['settlement'] ) && ! isset( $callback['settlementMinor'] ), 'ignore unsigned live and settlement flags' );
check( 'live' === $direct['mode'] && 'settled' === $direct['settlement'] && '1800' === $direct['settlementMinor'], 'live inquiry settlement' );
$payment['is_settled'] = false;
$unsettled = $observe->invoke( null, $payment, true );
check( 'unsettled' === $unsettled['settlement'] && ! isset( $unsettled['settlementMinor'] ), 'unsettled' );
$payment['is_live'] = false;
$test = $observe->invoke( null, $payment, true );
check( 'test' === $test['mode'] && ! isset( $test['settlement'] ), 'test charge' );
$payment['is_refund'] = true;
check( 'unknown' === $observe->invoke( null, $payment, true )['status'], 'child refund cannot count as payment' );
$payment['integration_id'] = 99;
check( null === $observe->invoke( null, $payment, false ), 'ignore unrelated integration' );
check( is_wp_error( CodzHub_Paymob::inquire( new WP_REST_Request() ) ), 'reject unrelated inquiry' );
echo "Offline Paymob contract passed.\n";
